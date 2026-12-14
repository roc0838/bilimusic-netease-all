import {PluginError} from '@bilimusic/plugin-sdk'
import {neteaseBoxDirectory, songRow, playlistRow} from './directory.mjs'
import {
  mergeBindings,
  parseCloud, parseDaily, parsePlaylists, parsePlaylistDetail, parseSongDetail
} from './data.mjs'

const PAGE_SIZE = 200
const MAX_PAGES = 40
const BINDING_KEY = 'bindings'
const PREFERENCE_KEY = 'source-selection-v1'
const DETAIL_CACHE = 'detail-cache-v1'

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

  // 云盘分批读取，规避宿主 2MiB 单次响应上限（limit<=200）。
  async function fetchCloud(connection, signal) {
    const songs = []
    let offset = 0
    for (let page = 0; page < MAX_PAGES; page++) {
      signal?.throwIfAborted()
      const {data} = await sdk.accounts.request({
        route: 'netease.cloud-songs',
        connection,
        params: {limit: String(PAGE_SIZE), offset: String(offset)}
      }, {signal})
      const rows = parseCloud(data)
      songs.push(...rows)
      offset += PAGE_SIZE
      const hasMore = data?.hasMore === true || data?.data?.hasMore === true
      if (!hasMore || rows.length < PAGE_SIZE) break
    }
    return songs
  }

  async function fetchPlaylists(connection, signal) {
    const {data} = await sdk.accounts.request({route: 'netease.user-playlists', connection}, {signal})
    return parsePlaylists(data)
  }

  async function fetchPlaylistSongs(connection, playlistId, signal) {
    const {data} = await sdk.accounts.request({
      route: 'netease.playlist-detail',
      connection,
      params: {id: String(playlistId)}
    }, {signal})
    let songs = parsePlaylistDetail(data)
    if (!songs.length) {
      const ids = (data?.playlist?.trackIds ?? []).map(item => String(item?.id ?? '')).filter(id => /^\d{1,20}$/.test(id))
      for (let i = 0; i < ids.length && songs.length < 800; i += 200) {
        signal?.throwIfAborted()
        const batch = ids.slice(i, i + 200).map(id => ({id: Number(id)}))
        const detail = await sdk.accounts.request({
          route: 'netease.song-detail',
          connection,
          params: {c: JSON.stringify(batch)}
        }, {signal})
        songs.push(...parseSongDetail(detail))
      }
    }
    return songs
  }

  // 目录数据缓存：按「账号:目录」存原始歌曲/歌单，避免翻页与关页后续播时重复请求。
  const listCache = new Map()
  const CACHE_TTL = 120_000

  // 拉取指定目录的原始数据（不含绑定），命中缓存直接复用。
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

  // 强制刷新：清缓存并重新拉取当前目录。
  async function refresh(directory) {
    const connection = currentConnection || await pickConnection()
    listCache.delete(connection + '|' + directory)
    return loadDirectory(directory)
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

  // 刷新当前分区：清缓存后重新打开目录（上传新歌后手动触发）。
  async function refreshCloud() {
    await pickConnection()
    if (currentConnection) listCache.delete(currentConnection + '|cloud')
    return sdk.views.open('songs', {directory: 'cloud'})
  }

  sdk.commands.bind('open-cloud', openCloud)
  sdk.commands.bind('open-playlists', openPlaylists)
  sdk.commands.bind('open-daily', openDaily)
  sdk.commands.bind('refresh-cloud', refreshCloud)

  return {activate: true}
}
