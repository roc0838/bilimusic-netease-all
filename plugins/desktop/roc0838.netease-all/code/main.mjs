import {PluginError} from './plugin-error.mjs'
import {neteaseBoxDirectory, songRow, playlistRow} from './directory.mjs'
import {
  mergeBindings,
  parseCloud, parseDaily, parsePlaylists, parsePlaylistDetail, parseSongDetail, parseTrackIds,
  cloudPageCount, isTrue, toInt
} from './data.mjs'

// 宿主内置路由的 limit 上限是 200；云盘单次响应还受 2 MiB 限制，故固定 200 分批。
const PAGE_SIZE = 200
// 仅作死循环保护：200 × 100 = 20000 首。
const MAX_PAGES = 100
const MAX_PLAYLIST_PAGES = 20
const MAX_DETAIL_PAGES = 100
const BINDING_KEY = 'bindings'
const PREFERENCE_KEY = 'source-selection-v1'

export function activate(sdk) {
  neteaseBoxDirectory(sdk, {loadDirectory})
  const connections = new Map()
  let currentConnection = ''

  function opts(connection) { return {partition: {connection}} }

  async function loadConnections() {
    const rows = await sdk.accounts.list('netease')
    connections.clear()
    for (const row of rows) connections.set(row.ref, row)
    return rows
  }

  async function pickConnection() {
    const rows = await loadConnections()
    const connected = rows.filter(row => row.state === 'connected')
    if (!connected.length) {
      await sdk.accounts.connect('netease')
      const refreshed = await loadConnections()
      const ready = refreshed.filter(row => row.state === 'connected')
      if (!ready.length) throw new PluginError('auth_required', '请先连接网易云音乐账号。')
      currentConnection = ready[0].ref
    } else {
      const stored = (await sdk.storage.get([PREFERENCE_KEY], opts(connected[0].ref)))[0]?.value
      const preferred = connected.find(row => row.ref === stored?.connection) ?? connected[0]
      currentConnection = preferred.ref
    }
    return currentConnection
  }

  async function readBindings(connection) {
    const base = (await sdk.storage.get([BINDING_KEY], opts(connection)))[0]
    return base?.value ?? {}
  }

  async function persistBindings(connection, map) {
    const partition = opts(connection)
    const base = (await sdk.storage.get([BINDING_KEY], partition))[0]
    const sorted = Object.entries(map).sort(([, a], [, b]) => b.at - a.at).slice(0, 800)
    await sdk.storage.commit({
      ...partition,
      set: {[BINDING_KEY]: Object.fromEntries(sorted)},
      expected: {[BINDING_KEY]: base?.revision ?? null}
    }).catch(() => undefined)
  }

  // 云盘分批读取：路由 limit 上限 200，且单次响应受 2 MiB 限制。
  // 以响应里的 count（总数）为准推进；缺失时退化为 hasMore + 满页判断。
  async function fetchCloud(connection) {
    const byId = new Map()
    let offset = 0
    for (let page = 0; page < MAX_PAGES; page++) {
      const {data} = await sdk.accounts.request({
        route: 'netease.cloud-songs',
        connection,
        params: {limit: String(PAGE_SIZE), offset: String(offset)}
      })
      const raw = cloudPageCount(data)
      for (const song of parseCloud(data)) if (!byId.has(song.id)) byId.set(song.id, song)
      if (!raw) break
      offset += PAGE_SIZE
      // 宿主投影把 count/hasMore 转成字符串，需按字符串解析。
      const count = toInt(data?.count)
      if (count !== undefined) {
        if (offset >= count) break
      } else if (!isTrue(data?.hasMore) && raw < PAGE_SIZE) {
        break
      }
    }
    return [...byId.values()]
  }

  // 歌单列表：路由带 more / limit / offset，个人歌单可能超过一页 200 个。
  async function fetchPlaylists(connection) {
    const byId = new Map()
    let offset = 0
    for (let page = 0; page < MAX_PLAYLIST_PAGES; page++) {
      const {data} = await sdk.accounts.request({
        route: 'netease.user-playlists',
        connection,
        params: {limit: String(PAGE_SIZE), offset: String(offset)}
      })
      const raw = Array.isArray(data?.playlist) ? data.playlist.length : 0
      for (const row of parsePlaylists(data)) if (!byId.has(row.id)) byId.set(row.id, row)
      if (!raw || raw < PAGE_SIZE || !isTrue(data?.more)) break
      offset += PAGE_SIZE
    }
    return [...byId.values()]
  }

  // 歌单详情：v6 只允许传 id（n/s 是静态 200），所以超过 200 首的歌单
  // 必须用 trackIds 顺序 + song-detail 分批补齐缺失曲目，不能只看 tracks 是否为空。
  async function fetchPlaylistSongs(connection, playlistId) {
    const {data} = await sdk.accounts.request({
      route: 'netease.playlist-detail',
      connection,
      params: {id: String(playlistId)}
    })
    const embedded = parsePlaylistDetail(data)
    const order = parseTrackIds(data)
    const byId = new Map(embedded.map(song => [song.id, song]))
    if (!order.length) return embedded

    const missing = order.filter(id => !byId.has(id))
    for (let i = 0; i < missing.length && i < MAX_DETAIL_PAGES * PAGE_SIZE; i += PAGE_SIZE) {
      const batch = missing.slice(i, i + PAGE_SIZE).map(id => ({id: Number(id)}))
      const detail = await sdk.accounts.request({
        route: 'netease.song-detail',
        connection,
        params: {c: batch}
      })
      for (const song of parseSongDetail(detail)) if (!byId.has(song.id)) byId.set(song.id, song)
    }

    const ordered = order.map(id => byId.get(id)).filter(Boolean)
    const seen = new Set(ordered.map(song => song.id))
    // trackIds 之外的残留曲目追加在末尾，避免极端响应下丢歌。
    for (const song of embedded) if (!seen.has(song.id)) ordered.push(song)
    return ordered
  }

  // 目录数据缓存：按「账号:目录」存原始歌曲/歌单，避免翻页与关页后续播时重复请求。
  const listCache = new Map()
  const CACHE_TTL = 120_000

  async function fetchDirectory(connection, directory) {
    const key = connection + '|' + directory
    const cached = listCache.get(key)
    if (cached && Date.now() - cached.at < CACHE_TTL) return cached.items
    let items
    if (directory === 'cloud') {
      items = await fetchCloud(connection)
    } else if (directory === 'daily') {
      const {data} = await sdk.accounts.request({route: 'netease.daily-songs', connection})
      items = parseDaily(data)
    } else if (directory === 'playlists') {
      items = await fetchPlaylists(connection)
    } else if (directory.startsWith('playlist:')) {
      const id = directory.slice('playlist:'.length)
      if (!/^\d{1,20}$/.test(id)) throw new PluginError('invalid_argument', '歌单编号无效。')
      items = await fetchPlaylistSongs(connection, id)
    } else {
      throw new PluginError('invalid_argument', '未知目录。')
    }
    listCache.set(key, {at: Date.now(), items})
    return items
  }

  // 目录加载入口：由 content provider 在宿主渲染/翻页/下钻时调用。
  async function loadDirectory(directory) {
    const connection = currentConnection || await pickConnection()
    if (!connections.has(connection)) await loadConnections()
    const items = await fetchDirectory(connection, directory)
    const binding = await readBindings(connection).catch(() => ({}))
    const isSongs = directory !== 'playlists'
    const rows = isSongs
      ? mergeBindings(items, binding).map(songRow)
      : items.map(playlistRow)
    return {rows, revision: directory}
  }

  async function openCloud() {
    await pickConnection()
    return sdk.views.open('songs', {directory: 'cloud'})
  }
  async function openPlaylists() {
    await pickConnection()
    return sdk.views.open('songs', {directory: 'playlists'})
  }
  async function openDaily() {
    await pickConnection()
    return sdk.views.open('songs', {directory: 'daily'})
  }

  sdk.commands.bind('open-cloud', openCloud)
  sdk.commands.bind('open-playlists', openPlaylists)
  sdk.commands.bind('open-daily', openDaily)

  return {activate: true}
}
