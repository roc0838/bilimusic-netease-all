// 网易云数据访问层：按需分页，任何一次目录读取都只发少量请求（懒加载）。
// 关键约束（宿主 v0.6.1）：
//  - accounts.request 只接受一个参数，连接句柄放在 payload.connection；
//  - 路由参数按 paramParameters 校验，playlist-detail 只接受 id，song-detail 的 c 必须是 [{id: 数字}]；
//  - 字段投影会把数字/布尔转成字符串，统一用 toInt / isTrue 还原。
import {PluginError} from './plugin-error.mjs'
import {
  cloudPageCount, isTrue, parseCloud, parseDaily, parsePlaylistDetail, parsePlaylistMeta,
  parsePlaylists, parseSongDetail, parseTrackIds, safeId, toInt
} from './data.mjs'
import {playlistRow, songRow} from './directory.mjs'

// 单页条目数：宿主 pageEntries 上限 200，这里取 100，首屏更快、单次响应更小。
const PAGE = 100
// song-detail 的 c 数组上限 200，取 100 留余量。
const SONG_BATCH = 100
// 歌单详情与每日推荐的短期缓存，避免下钻时重复请求。
const TTL = 180_000

export function neteaseClient(sdk) {
  const accounts = new Map()
  const cache = new Map()
  let connection = ''
  let label = ''

  async function list() {
    const rows = await sdk.accounts.list('netease')
    accounts.clear()
    for (const row of rows) if (row && typeof row.ref === 'string') accounts.set(row.ref, row)
    return rows
  }

  // 只在已连接的账号里挑选，绝不在后台请求里弹登录（后台调用没有用户手势）。
  async function connected() {
    const known = connection ? accounts.get(connection) : undefined
    if (known && known.state === 'connected') return connection
    const rows = accounts.size ? [...accounts.values()] : await list()
    const ready = rows.filter(row => row.state === 'connected')
    if (!ready.length) throw new PluginError('auth_required', '请先连接网易云音乐账号。')
    connection = ready[0].ref
    label = typeof ready[0].label === 'string' ? ready[0].label : ''
    return connection
  }

  // 命令或页面动作里调用：允许触发宿主登录流程。
  async function connect() {
    const rows = await list()
    if (rows.some(row => row.state === 'connected')) return connected()
    await sdk.accounts.connect('netease')
    const refreshed = await list()
    if (!refreshed.some(row => row.state === 'connected')) throw new PluginError('auth_required', '尚未完成网易云音乐登录。')
    return connected()
  }

  async function read(route, params) {
    const ref = await connected()
    const {data} = await sdk.accounts.request({route, connection: ref, ...(params ? {params} : {})})
    return data && typeof data === 'object' ? data : {}
  }

  function size(limit) {
    const value = Number(limit)
    if (!Number.isSafeInteger(value) || value < 1) return PAGE
    return Math.min(value, PAGE)
  }

  // 云盘：offset 游标分页，按返回的原始条数推进，绝不整库预读。
  async function cloud(offset, pageSize) {
    const data = await read('netease.cloud-songs', {limit: String(pageSize), offset: String(offset)})
    const raw = cloudPageCount(data)
    const count = toInt(data.count)
    const items = parseCloud(data).map(songRow)
    let next
    if (raw > 0) {
      const advanced = offset + raw
      if (count !== undefined ? advanced < count : isTrue(data.hasMore) && raw >= pageSize) next = String(advanced)
    }
    return {items, next}
  }

  // 个人歌单列表：分页读取，避免超过一页时丢歌单。
  async function playlists(offset, pageSize) {
    const data = await read('netease.user-playlists', {limit: String(pageSize), offset: String(offset)})
    const raw = Array.isArray(data.playlist) ? data.playlist.length : 0
    const items = parsePlaylists(data).map(playlistRow)
    const next = raw > 0 && isTrue(data.more) ? String(offset + raw) : undefined
    return {items, next}
  }

  // 每日推荐：单次请求，按游标切片（推荐曲目通常 30 首上下）。
  async function daily(offset, pageSize) {
    const key = 'daily'
    const hit = cache.get(key)
    let songs
    if (hit && Date.now() - hit.at < TTL) songs = hit.value
    else {
      songs = parseDaily(await read('netease.daily-songs'))
      cache.set(key, {at: Date.now(), value: songs})
    }
    const slice = songs.slice(offset, offset + pageSize)
    return {
      items: slice.map(songRow),
      next: offset + pageSize < songs.length ? String(offset + pageSize) : undefined
    }
  }

  // 歌单详情：trackIds 决定全量顺序，tracks 只内嵌前 200 首。
  async function playlistContext(id) {
    const key = 'playlist:' + id
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < TTL) return hit.value
    const data = await read('netease.playlist-detail', {id})
    const embedded = parsePlaylistDetail(data)
    const order = parseTrackIds(data)
    const byId = new Map(embedded.map(song => [song.id, song]))
    const meta = parsePlaylistMeta(data)
    const value = {
      name: meta.name,
      trackCount: meta.trackCount,
      order: order.length ? order : [...byId.keys()],
      byId
    }
    cache.set(key, {at: Date.now(), value})
    return value
  }

  // 补齐未被详情内嵌的曲目，按 100 首一批。
  async function fill(context, ids) {
    const missing = ids.filter(id => !context.byId.has(id))
    for (let offset = 0; offset < missing.length; offset += SONG_BATCH) {
      const batch = missing.slice(offset, offset + SONG_BATCH)
        .map(id => Number(id))
        .filter(value => Number.isSafeInteger(value) && value > 0)
        .map(value => ({id: value}))
      if (!batch.length) continue
      const data = await read('netease.song-detail', {c: batch})
      for (const song of parseSongDetail(data)) if (!context.byId.has(song.id)) context.byId.set(song.id, song)
    }
  }

  async function playlistPage(id, offset, pageSize) {
    const context = await playlistContext(id)
    const slice = context.order.slice(offset, offset + pageSize)
    await fill(context, slice)
    const items = slice.map(key => context.byId.get(key)).filter(Boolean).map(songRow)
    const next = offset + pageSize < context.order.length ? String(offset + pageSize) : undefined
    return {items, next}
  }

  // 页面标题用的歌单元信息（与目录共用缓存）。
  async function playlistInfo(id) {
    const context = await playlistContext(id)
    return {
      name: context.name || '网易云歌单',
      subtitle: context.trackCount ? `${context.trackCount} 首` : ''
    }
  }

  // 目录键：cloud / playlists / daily / playlist:<id>。
  async function browse(input) {
    const directory = typeof input?.directory === 'string' ? input.directory : ''
    if (!directory) throw new PluginError('invalid_argument', '缺少目录键。')
    const offset = Number(input?.cursor ?? 0)
    if (!Number.isSafeInteger(offset) || offset < 0) throw new PluginError('invalid_argument', '游标无效。')
    const pageSize = size(input?.limit)

    let page
    if (directory === 'cloud') page = await cloud(offset, pageSize)
    else if (directory === 'playlists') page = await playlists(offset, pageSize)
    else if (directory === 'daily') page = await daily(offset, pageSize)
    else if (directory.startsWith('playlist:')) {
      const id = safeId(directory.slice('playlist:'.length))
      if (!id) throw new PluginError('invalid_argument', '歌单编号无效。')
      page = await playlistPage(id, offset, pageSize)
    } else throw new PluginError('not_found', '未知目录。')

    return {
      directory,
      listRevision: directory,
      reread: false,
      items: page.items,
      ...(page.next && {next: page.next})
    }
  }

  return {
    browse,
    connected,
    connect,
    playlistInfo,
    label: () => label
  }
}
