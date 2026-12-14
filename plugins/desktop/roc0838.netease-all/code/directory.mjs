// 内容目录行构造：把网易云数据转成宿主 bilimusic.content.browse 的 ContentEntry。
import {coverThumbnailUrl} from './data.mjs'

// 歌曲行：已绑定 B 站来源时用 source，否则用 match 让宿主按需匹配（需 catalog.search 授权）。
// key 为目录内的出现位置标识；缺省用歌曲 id。歌单按位置发号，同一首歌出现多次也各占一位。
export function songRow(song, key) {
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
    sourceEntryId: key === undefined ? String(song.id) : String(key),
    ...(credit && credit.length <= 8192 && {artistCredit: credit}),
    ...(cover && {artworkUrls: [cover]}),
    playback
  }
}

// 歌单行：directory 指向该歌单详情目录，宿主据此在标准页里下钻。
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
