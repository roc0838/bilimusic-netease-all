// 插件逻辑入口：内容目录提供者 + 标准页处理函数 + 搜索页入口卡片。
// 入口形态对齐作者官方插件（音乐榜 / 每日推荐）：explore.cards 卡片 + 标准页 TrackList，
// 列表按游标懒加载，播放交给宿主（catalog.search 匹配 + player.control 播放）。
import {neteaseClient} from './netease.mjs'
import {PluginError} from './plugin-error.mjs'

const PROVIDER = 'songs'
const VIEW = 'library'
const REGISTRATION = 'library'
const COMMAND = 'open'
const SLOT = 'netease'

const TABS = [
  {id: 'cloud', label: '云盘'},
  {id: 'playlists', label: '歌单'},
  {id: 'daily', label: '每日推荐'}
]
const TITLES = {cloud: '音乐云盘', playlists: '我的歌单', daily: '每日推荐'}
const TAB_IDS = new Set(TABS.map(tab => tab.id))

// 搜索页卡片：点击后打开标准页。
// 宿主卡片副标题是单行不换行、也没有省略号（explore.css: white-space: nowrap），
// 文案必须控制在卡片文案列宽内（iPhone 上约 8 个汉字），否则会溢出卡片。
const CARD = {
  title: '网易云音乐',
  description: '云盘 · 歌单 · 推荐',
  action: {command: COMMAND}
}

function text(error, fallback) {
  const value = typeof error?.message === 'string' ? error.message.trim() : ''
  return value ? value.slice(0, 160) : fallback
}

export function activate(sdk) {
  const client = neteaseClient(sdk)

  function tabOf(value) {
    return TAB_IDS.has(value) ? value : 'cloud'
  }

  async function tabState(tab) {
    const base = {tab, tabs: TABS, title: TITLES[tab]}
    try {
      await client.connected()
      return {...base, directory: tab, status: 'ready', subtitle: client.label()}
    } catch (error) {
      const code = error?.code
      return {
        ...base,
        ...(code === 'auth_required' || code === 'permission_denied' ? {status: 'connect'} : {status: 'error'}),
        message: text(error, '读取失败，请重试。')
      }
    }
  }

  async function playlistState(raw) {
    const id = String(raw ?? '')
    if (!/^\d{1,20}$/.test(id)) throw new PluginError('invalid_argument', '歌单编号无效。')
    const base = {tab: 'playlists', tabs: TABS, playlist: id, directory: 'playlist:' + id}
    try {
      await client.connected()
      const info = await client.playlistInfo(id)
      return {...base, title: info.name, subtitle: info.subtitle, status: 'ready'}
    } catch (error) {
      const code = error?.code
      return {
        ...base,
        title: '网易云歌单',
        ...(code === 'auth_required' || code === 'permission_denied' ? {status: 'connect'} : {status: 'error'}),
        message: text(error, '读取失败，请重试。')
      }
    }
  }

  async function refresh(payload) {
    if (payload && typeof payload.playlist === 'string' && payload.playlist) return playlistState(payload.playlist)
    return tabState(tabOf(payload?.tab))
  }

  sdk.extensions.provide({id: PROVIDER, contract: 'bilimusic.content.browse', version: 1}, ({input}) => client.browse(input))

  sdk.views.handle(REGISTRATION, {
    select: payload => tabState(tabOf(payload?.tab)),
    playlist: payload => playlistState(payload?.id),
    back: () => tabState('playlists'),
    refresh,
    connect: async () => {
      try {
        await client.connect()
      } catch {
        // 登录失败时由后续状态把原因带回去。
      }
      return tabState('cloud')
    }
  })

  sdk.commands.bind(COMMAND, async () => sdk.views.open(VIEW, await tabState('cloud')))

  // 搜索页卡片：插槽首次可见时宿主投递 slotVisibilityChanged（订阅需 views.contribute）。
  // 部分运行环境（投稿 CI 的冒烟 SDK）不提供 views.on，这里做能力判断。
  if (typeof sdk.views.on === 'function') {
    sdk.views.on('slotVisibilityChanged', ({value} = {}) => {
      if (!value || value.id !== SLOT || !value.visible) return undefined
      return sdk.views.publishSlot(SLOT, CARD)
    })
  }
  // 冷启动时机不确定，激活时先写一次；宿主尚未渲染插槽时会忽略。
  Promise.resolve()
    .then(() => sdk.views.publishSlot(SLOT, CARD))
    .catch(() => undefined)

  return {activate: true}
}
