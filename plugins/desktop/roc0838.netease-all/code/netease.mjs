// 网易云数据访问层：按需分页 + 懒加载队列，任何一次目录读取都只发少量请求。
// 关键约束（宿主 v0.6.1）：
//  - accounts.request 只接受一个参数，连接句柄放在 payload.connection；
//  - 路由参数按 paramParameters 校验，playlist-detail 只接受 id，song-detail 的 c 必须是 [{id: 数字}]；
//  - 字段投影会把数字/布尔转成字符串，统一用 toInt / isTrue 还原；
//  - 选歌播放时宿主会对「非连续、无顺序清单」的目录调用 freeze()，把剩余页全部读完才起播。
//    因此云盘声明 continuous（增量队列，按就绪页起播），歌单提供 order + total（顺序清单只传位置 id，
//    条目按 entries 每次 32 条懒加载），两者都不再在点击时整表预读。
import {PluginError} from './plugin-error.mjs'
import {createLogger, flat, mask, shape} from './log.mjs'
import {sha256Hex} from './sha256.mjs'
import {
  cloudPageCount, isTrue, parseCloud, parseDaily, parsePlaylistDetail, parsePlaylistMeta,
  parsePlaylists, parseSongDetail, parseTrackIds, safeId, toInt
} from './data.mjs'
import {playlistRow, songRow} from './directory.mjs'

// 单页条目数：宿主 pageEntries 上限 200，这里取 100，首屏更快、单次响应更小。
const PAGE = 100
// song-detail 的 c 数组上限 200。
const SONG_BATCH = 200
// 歌单曲目预取窗口：与 playlist-detail 内嵌曲目数（n=200）对齐，一窗最多一次补查。
const WINDOW = 200
// 顺序清单每块 id 上限（宿主 readIds 之外的分块上限同为 200）。
const ORDER_CHUNK = 200
// 每日推荐的短期缓存，避免来回切页时重复请求。
const TTL = 180_000
// 歌单上下文按 LRU 保留：同一页面生命周期内顺序清单的 digest 必须保持不变。
const CONTEXT_LIMIT = 16

export function neteaseClient(sdk, log = createLogger(sdk)) {
  const accounts = new Map()
  const dailyCache = new Map()
  const playlistsCache = new Map()
  let connection = ''
  let label = ''

  async function list() {
    const t0 = Date.now()
    try {
      const rows = await sdk.accounts.list('netease')
      accounts.clear()
      for (const row of rows) if (row && typeof row.ref === 'string') accounts.set(row.ref, row)
      const states = rows.map(row => (row.state || '?') + ':' + mask(row.ref) + ':' + mask(row.label)).join(',')
      log.add('accounts.list', {ok: true, ms: Date.now() - t0, count: rows.length, states})
      return rows
    } catch (error) {
      log.add('accounts.list', {
        ok: false, ms: Date.now() - t0,
        code: error?.code || error?.name || 'unknown', message: error?.message || String(error)
      })
      throw error
    }
  }

  // 只在已连接的账号里挑选，绝不在后台请求里弹登录（后台调用没有用户手势）。
  async function connected() {
    const known = connection ? accounts.get(connection) : undefined
    if (known && known.state === 'connected') return connection
    const rows = accounts.size ? [...accounts.values()] : await list()
    const ready = rows.filter(row => row.state === 'connected')
    if (!ready.length) {
      log.add('account.select', {
        ok: false, code: 'auth_required', known: accounts.size,
        states: rows.map(row => (row.state || '?') + ':' + mask(row.ref)).join(',')
      })
      throw new PluginError('auth_required', '请先连接网易云音乐账号。')
    }
    connection = ready[0].ref
    label = typeof ready[0].label === 'string' ? ready[0].label : ''
    log.add('account.select', {ok: true, conn: mask(connection), label: mask(label), cached: Boolean(known)})
    return connection
  }

  // 命令或页面动作里调用：允许触发宿主登录流程。
  async function connect() {
    log.add('account.connect', {ok: true, stage: 'begin'})
    try {
      const rows = await list()
      if (rows.some(row => row.state === 'connected')) return connected()
      await sdk.accounts.connect('netease')
      const refreshed = await list()
      if (!refreshed.some(row => row.state === 'connected')) {
        log.add('account.connect', {ok: false, code: 'auth_required', message: '登录后仍无已连接账号'})
        throw new PluginError('auth_required', '尚未完成网易云音乐登录。')
      }
      return connected()
    } catch (error) {
      log.add('account.connect', {
        ok: false, code: error?.code || error?.name || 'unknown', message: error?.message || String(error)
      })
      throw error
    }
  }

  async function read(route, params) {
    const t0 = Date.now()
    let ref = ''
    try {
      ref = await connected()
      const {data} = await sdk.accounts.request({route, connection: ref, ...(params ? {params} : {})})
      log.add('request', {
        ok: true, ms: Date.now() - t0, conn: mask(ref), route,
        params: flat(params), data: shape(data)
      })
      return data && typeof data === 'object' ? data : {}
    } catch (error) {
      log.add('request', {
        ok: false, ms: Date.now() - t0, conn: mask(ref), route,
        params: flat(params),
        code: error?.code || error?.name || 'unknown',
        message: error?.message || String(error),
        detail: flat(error?.toJSON?.() ?? error?.details)
      })
      throw error
    }
  }

  function size(limit) {
    const value = Number(limit)
    if (!Number.isSafeInteger(value) || value < 1) return PAGE
    return Math.min(value, PAGE)
  }

  function cursorOf(raw) {
    const offset = Number(raw ?? 0)
    if (!Number.isSafeInteger(offset) || offset < 0) throw new PluginError('invalid_argument', '游标无效。')
    return offset
  }

  // 云盘：offset 游标分页，按返回的原始条数推进，绝不整库预读。
  // 目录以 continuous 呈现：选歌时用已加载的条目立即起播，播放接近队尾再由宿主续读下一页。
  async function cloud(offset, pageSize) {
    const data = await read('netease.cloud-songs', {limit: String(pageSize), offset: String(offset)})
    const raw = cloudPageCount(data)
    const count = toInt(data.count)
    const items = parseCloud(data).map(song => songRow(song))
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
    const hit = dailyCache.get('daily')
    let songs
    if (hit && Date.now() - hit.at < TTL) songs = hit.value
    else {
      songs = parseDaily(await read('netease.daily-songs'))
      dailyCache.set('daily', {at: Date.now(), value: songs})
    }
    const slice = songs.slice(offset, offset + pageSize)
    return {
      items: slice.map(song => songRow(song)),
      next: offset + pageSize < songs.length ? String(offset + pageSize) : undefined
    }
  }

  // 歌单详情：trackIds 决定全量顺序，tracks 只内嵌前 200 首。
  // 每个位置发一个稳定 id（p0、p1…）：同一首歌出现两次也各占一位，顺序清单才能去重校验。
  async function playlistContext(id) {
    const hit = playlistsCache.get(id)
    if (hit) {
      playlistsCache.delete(id)
      playlistsCache.set(id, hit)
      return hit
    }
    const data = await read('netease.playlist-detail', {id})
    const embedded = parsePlaylistDetail(data)
    const listed = parseTrackIds(data)
    const byId = new Map(embedded.map(song => [song.id, song]))
    const meta = parsePlaylistMeta(data)
    const order = listed.length ? listed : [...byId.keys()]
    const ids = order.map((_, index) => 'p' + index)
    const value = {
      name: meta.name,
      trackCount: meta.trackCount,
      order,
      ids,
      digest: sha256Hex(JSON.stringify(ids)),
      byId
    }
    playlistsCache.set(id, value)
    if (playlistsCache.size > CONTEXT_LIMIT) playlistsCache.delete(playlistsCache.keys().next().value)
    return value
  }

  // 把窗口内缺失的曲目用 song-detail 补齐；按 WINDOW 对齐，一次最多补一窗。
  async function ensureRows(context, positions) {
    let first = Infinity
    for (const index of positions) if (index < first) first = index
    if (first === Infinity) return
    const start = Math.floor(first / WINDOW) * WINDOW
    const end = Math.min(context.order.length, start + WINDOW)
    const missing = []
    const seen = new Set()
    for (let index = start; index < end; index++) {
      const songId = context.order[index]
      if (context.byId.has(songId) || seen.has(songId)) continue
      seen.add(songId)
      missing.push(songId)
    }
    for (let offset = 0; offset < missing.length; offset += SONG_BATCH) {
      const batch = missing.slice(offset, offset + SONG_BATCH)
        .map(value => Number(value))
        .filter(value => Number.isSafeInteger(value) && value > 0)
        .map(value => ({id: value}))
      if (!batch.length) continue
      const data = await read('netease.song-detail', {c: batch})
      for (const song of parseSongDetail(data)) if (!context.byId.has(song.id)) context.byId.set(song.id, song)
    }
  }

  // 按顺序位置取一行；位置 id 即 sourceEntryId。
  // 歌曲详情未返回的曲目（下架 / 灰歌）降级为不可播放行，避免一首坏歌拖垮整批 entries 请求。
  function rowAt(context, index) {
    const song = context.byId.get(context.order[index])
    if (song) return songRow(song, 'p' + index)
    return {sourceEntryId: 'p' + index, title: '不可用曲目', subtitle: '网易云未返回该曲目'}
  }

  // 按顺序位置取行。
  function rowsAt(context, start, count) {
    const rows = []
    const end = Math.min(context.order.length, start + count)
    for (let index = start; index < end; index++) rows.push(rowAt(context, index))
    return rows
  }

  function positionOf(entryId) {
    const match = /^p(\d{1,9})$/.exec(String(entryId))
    const index = match ? Number(match[1]) : NaN
    return Number.isSafeInteger(index) && index >= 0 ? index : -1
  }

  async function playlistPage(context, offset, pageSize) {
    const count = Math.max(0, Math.min(pageSize, context.order.length - offset))
    const positions = []
    for (let index = offset; index < offset + count; index++) positions.push(index)
    await ensureRows(context, positions)
    return rowsAt(context, offset, pageSize)
  }

  // entries 请求：宿主按 id 重读固定目录（播放队列每 32 条一次）。
  async function playlistEntries(context, entries) {
    const positions = entries.map(entryId => {
      const index = positionOf(entryId)
      if (index < 0 || index >= context.order.length) throw new PluginError('invalid_argument', '曲目编号无效。')
      return index
    })
    await ensureRows(context, positions)
    return positions.map(index => rowAt(context, index))
  }

  // 歌单目录：固定顺序（reread + total + order），条目按需读取。
  async function playlistBrowse(directory, id, input, pageSize) {
    const context = await playlistContext(id)
    const total = context.order.length
    const base = {directory, listRevision: directory, reread: true, total}

    if (Array.isArray(input?.entries)) return {...base, items: await playlistEntries(context, input.entries)}

    if (input?.orderOffset !== undefined) {
      const from = Number(input.orderOffset)
      if (!Number.isSafeInteger(from) || from < 0 || from > total) throw new PluginError('invalid_argument', '顺序位置无效。')
      return {...base, order: {offset: from, digest: context.digest, ids: context.ids.slice(from, from + ORDER_CHUNK)}, items: []}
    }

    const offset = cursorOf(input?.cursor)
    const items = await playlistPage(context, offset, pageSize)
    const end = offset + pageSize
    return {
      ...base,
      ...(offset === 0 && total > 0 && {order: {offset: 0, digest: context.digest, ids: context.ids.slice(0, ORDER_CHUNK)}}),
      items,
      ...(end < total && {next: String(end)})
    }
  }

  // 页面标题用的歌单元信息（与目录共用上下文）。
  async function playlistInfo(id) {
    const context = await playlistContext(id)
    return {
      name: context.name || '网易云歌单',
      subtitle: context.order.length ? `${context.order.length} 首` : ''
    }
  }

  // 目录键：cloud / playlists / daily / playlist:<id>。
  async function browseInner(input) {
    const directory = typeof input?.directory === 'string' ? input.directory : ''
    if (!directory) throw new PluginError('invalid_argument', '缺少目录键。')
    const offset = cursorOf(input?.cursor)
    const pageSize = size(input?.limit)

    if (directory === 'cloud') {
      const page = await cloud(offset, pageSize)
      return {
        directory,
        listRevision: directory,
        reread: false,
        continuous: true,
        items: page.items,
        ...(page.next && {next: page.next})
      }
    }
    if (directory === 'playlists') {
      const page = await playlists(offset, pageSize)
      return {directory, listRevision: directory, reread: false, items: page.items, ...(page.next && {next: page.next})}
    }
    if (directory === 'daily') {
      const page = await daily(offset, pageSize)
      return {directory, listRevision: directory, reread: false, items: page.items, ...(page.next && {next: page.next})}
    }
    if (directory.startsWith('playlist:')) {
      const id = safeId(directory.slice('playlist:'.length))
      if (!id) throw new PluginError('invalid_argument', '歌单编号无效。')
      return playlistBrowse(directory, id, input, pageSize)
    }
    throw new PluginError('not_found', '未知目录。')
  }

  async function browse(input) {
    const t0 = Date.now()
    const dir = typeof input?.directory === 'string' ? input.directory : ''
    try {
      const result = await browseInner(input)
      log.add('browse', {
        ok: true, ms: Date.now() - t0, dir,
        cursor: input?.cursor ?? 0, limit: input?.limit,
        count: Array.isArray(result.items) ? result.items.length : 0,
        next: result.next, total: result.total,
        continuous: result.continuous, reread: result.reread
      })
      return result
    } catch (error) {
      log.add('browse', {
        ok: false, ms: Date.now() - t0, dir,
        cursor: input?.cursor ?? 0, limit: input?.limit,
        code: error?.code || error?.name || 'unknown', message: error?.message || String(error)
      })
      throw error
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
