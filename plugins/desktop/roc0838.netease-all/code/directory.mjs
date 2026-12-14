import {PluginError} from './plugin-error.mjs'
import {coverThumbnailUrl} from './data.mjs'

// 歌曲行 -> 内容目录行。已绑定 B 站来源时用 source，否则用 match 让宿主按需匹配。
export function songRow(song) {
  const artists = song.artists.slice(0, 48).map(name => name.slice(0, 200))
  const credit = song.artists.join(' / ')
  const cover = coverThumbnailUrl(song.cover)
  const info = {
    title: song.title,
    artists,
    ...(song.album && {album: song.album}),
    ...(song.durationMs && {durationMs: song.durationMs})
  }
  const partId = String(song.cid ?? '')
  const bound = /^BV[a-zA-Z0-9]{10}$/.test(song.bvid ?? '')
  // 协议只允许 match 带 title/artists/album/durationMs，不接受任何来源标识字段。
  const playback = bound
    ? {
        kind: 'source',
        source: {
          provider: 'bilibili',
          videoId: song.bvid,
          ...(/^[1-9]\d{0,19}$/.test(partId) && {partId})
        }
      }
    : {
        kind: 'match',
        title: song.title,
        artists,
        ...(song.album && {album: song.album}),
        ...(song.durationMs && {durationMs: song.durationMs})
      }
  return {
    ...info,
    sourceEntryId: String(song.id),
    ...(credit && credit.length <= 8192 && {artistCredit: credit}),
    ...(cover && {artworkUrls: [cover]}),
    playback
  }
}

// 歌单行 -> 目录行，directory 指向该歌单详情目录，实现下钻。
export function playlistRow(playlist) {
  const cover = coverThumbnailUrl(playlist.cover)
  const subtitle = [
    playlist.trackCount ? `${playlist.trackCount} 首` : '',
    playlist.playCount ? `${playlist.playCount} 次播放` : ''
  ].filter(Boolean).join(' · ')
  return {
    sourceEntryId: String(playlist.id),
    title: playlist.name,
    ...(subtitle && {subtitle}),
    ...(cover && {artworkUrls: [cover]}),
    directory: 'playlist:' + playlist.id
  }
}

// 三个目录：cloud（云盘）/ daily（每日推荐）/ playlists（歌单列表）/ playlist:<id>（歌单详情）。
export function neteaseBoxDirectory(sdk, {loadDirectory}) {
  sdk.extensions.provide({id: 'songs', contract: 'bilimusic.content.browse', version: 1}, async ({input}) => {
    const {directory, cursor, limit = 200} = input
    if (!directory) throw new PluginError('invalid_argument', '缺少目录键')
    const result = await loadDirectory(directory)
    const rows = result.rows
    const start = Number(cursor ?? 0)
    if (!Number.isSafeInteger(start) || start < 0) throw new PluginError('invalid_argument', '游标无效')
    const end = Math.min(start + limit, rows.length)
    return {
      directory,
      listRevision: result.revision,
      total: rows.length,
      items: rows.slice(start, end),
      reread: false,
      ...(end < rows.length && {next: String(end)})
    }
  })
  return {}
}
