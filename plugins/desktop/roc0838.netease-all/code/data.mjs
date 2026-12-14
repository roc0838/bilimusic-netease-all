// 网易云只读路由响应解析：云盘 / 歌单列表 / 歌单详情 / 每日推荐。
// 上游 0.6.2 宿主已在账号代理层过滤字段，这里只做规范化与去重。

function label(value) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 512) : undefined
}

function safeId(value) {
  const id = String(value ?? '')
  return /^\d{1,20}$/.test(id) ? id : undefined
}

// 宿主的字段投影把数字与布尔都转成字符串（count/hasMore/dt 皆是），这里统一还原。
export function toInt(value) {
  const number = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^\d{1,16}$/.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(number) ? number : undefined
}

export function isTrue(value) {
  return value === true || value === 'true'
}

export function coverThumbnailUrl(cover) {
  const text = String(cover ?? '')
  const marker = text.search(/[?#]/)
  const base = marker === -1 ? text : text.slice(0, marker)
  if (marker !== -1 && /\s/.test(text.slice(marker + 1))) return undefined
  let path = base
  if (/^https?:\/\//i.test(path)) path = path.slice(path.indexOf('//') + 2)
  else if (path.startsWith('//')) path = path.slice(2)
  else return undefined
  const host = /^p[1-4]\.music\.126\.net\//i.exec(path)
  if (!host) return undefined
  const tail = path.slice(host[0].length)
  const separator = tail.lastIndexOf('.')
  if (separator <= 0) return undefined
  const extension = tail.slice(separator + 1).toLowerCase()
  if (!/^[\w/=.-]+$/.test(tail.slice(0, separator)) || !['jpg', 'jpeg', 'png', 'webp'].includes(extension)) return undefined
  return `https://${path}?param=160y160`
}

// 把一条后端歌曲对象规范化为插件内部的 song 行。
function normalizeSong(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const id = safeId(raw.id ?? raw.songId ?? raw.simpleSong?.id)
  const title = label(raw.name ?? raw.songName ?? raw.simpleSong?.name)
  if (!id || !title) return undefined
  const simple = raw.simpleSong ?? raw
  const artistsRaw = simple.ar ?? simple.artists ?? raw.artist
  const artists = Array.isArray(artistsRaw)
    ? artistsRaw.map(item => label(typeof item === 'string' ? item : item?.name)).filter(Boolean).slice(0, 48)
    : label(artistsRaw) ? [label(artistsRaw)] : []
  const albumRaw = simple.al ?? simple.album ?? raw.album
  const album = label(typeof albumRaw === 'string' ? albumRaw : albumRaw?.name)
  const duration = toInt(simple.dt ?? simple.duration ?? raw.dt ?? raw.duration)
  const coverRaw = label(simple.al?.picUrl ?? simple.album?.picUrl)
  return Object.fromEntries(Object.entries({
    id,
    title,
    artists,
    ...(album && {album}),
    ...(duration && duration > 0 && {durationMs: duration}),
    ...(coverRaw && {cover: coverRaw})
  }).filter(([, value]) => value !== undefined))
}

function uniqueSongs(values, limit = 20000) {
  const ids = new Set()
  const result = []
  for (const raw of values ?? []) {
    const song = normalizeSong(raw)
    if (!song || ids.has(song.id)) continue
    ids.add(song.id)
    result.push(song)
    if (result.length >= limit) break
  }
  return result
}

// 云盘：data[] 中每项含 simpleSong 或 songId/songName/artist/album。
export function parseCloud(response) {
  const data = response?.data
  const rows = Array.isArray(data) ? data : Array.isArray(response?.cloudSongs) ? response.cloudSongs : []
  return uniqueSongs(rows)
}

// 云盘单页原始条数（用于判断分页是否推进，不能使用去重后的长度）。
export function cloudPageCount(response) {
  const data = response?.data
  if (Array.isArray(data)) return data.length
  if (Array.isArray(response?.cloudSongs)) return response.cloudSongs.length
  return 0
}

// 每日推荐：data.dailySongs / data.recommend / recommend / dailySongs。
export function parseDaily(response) {
  const values = response?.data?.dailySongs ?? response?.data?.recommend ?? response?.recommend ?? response?.dailySongs
  return uniqueSongs(Array.isArray(values) ? values : [])
}

// 歌单列表：playlist[]，每项 id/name/coverImgUrl/picUrl/trackCount/playCount。
export function parsePlaylists(response) {
  const values = response?.data?.playlist ?? response?.playlist
  const ids = new Set()
  const result = []
  for (const raw of Array.isArray(values) ? values : []) {
    const id = safeId(raw?.id)
    const name = label(raw?.name)
    if (!id || !name || ids.has(id)) continue
    ids.add(id)
    const trackCount = toInt(raw.trackCount)
    const playCount = toInt(raw.playCount)
    result.push(Object.fromEntries(Object.entries({
      id,
      name,
      ...(label(raw.coverImgUrl ?? raw.picUrl) && {cover: label(raw.coverImgUrl ?? raw.picUrl)}),
      ...(trackCount !== undefined && {trackCount}),
      ...(playCount !== undefined && {playCount})
    }).filter(([, value]) => value !== undefined)))
    if (result.length >= 500) break
  }
  return result
}

// 歌单详情：playlist.tracks[]。
export function parsePlaylistDetail(response) {
  const playlist = response?.data?.playlist ?? response?.playlist
  const tracks = playlist?.tracks
  return uniqueSongs(Array.isArray(tracks) ? tracks : [])
}

// 未被详情内嵌的 trackId，交给 song-detail 分批补全。
export function parseTrackIds(response) {
  const playlist = response?.data?.playlist ?? response?.playlist
  const ids = playlist?.trackIds
  return Array.isArray(ids)
    ? ids.map(item => safeId(item?.id)).filter(Boolean)
    : []
}

// song-detail 返回 songs[]。
export function parseSongDetail(response) {
  const values = response?.data?.songs ?? response?.songs
  return uniqueSongs(Array.isArray(values) ? values : [])
}

export function identity(song) {
  const {title, artists, album, durationMs} = song
  return {title, artists, ...(album ? {album} : {}), ...(durationMs ? {durationMs} : {})}
}

export function mergeBindings(songs, binding) {
  return songs.map(song => {
    const choice = binding[song.id]
    return choice?.bvid ? {...song, ...choice} : song
  })
}
