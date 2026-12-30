// 插件逻辑入口：内容目录提供者 + 标准页处理函数 + 搜索页入口卡片 + 诊断日志导出。
// 入口形态对齐作者官方插件（音乐榜 / 每日推荐）：explore.cards 卡片 + 标准页 TrackList，
// 列表按游标懒加载，播放交给宿主（catalog.search 匹配 + player.control 播放）。
import {neteaseClient} from './netease.mjs'
import {createLogger, mask} from './log.mjs'
import {PluginError} from './plugin-error.mjs'

const VERSION = '1.1.6'
const PROVIDER = 'songs'
const VIEW = 'library'
const REGISTRATION = 'library'
const COMMAND = 'open'
const SLOT = 'netease'

const TABS = [
  {id: 'cloud', label: '云盘'},
  {id: 'playlists', label: '歌单'},
  {id: 'daily', label: '推荐'}
]
// 标题行：平台名 · 栏目 · 用户名 · 日志（按钮与标题同一行渲染在 ui.mjs）。
const TITLES = {cloud: '网易云音乐 · 云盘', playlists: '网易云音乐 · 歌单', daily: '网易云音乐 · 推荐'}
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
  const log = createLogger()
  const client = neteaseClient(sdk, log)
  let lastState = null

  function tabOf(value) {
    return TAB_IDS.has(value) ? value : 'cloud'
  }

  async function tabState(tab) {
    const base = {tab, tabs: TABS, title: TITLES[tab]}
    try {
      await client.connected()
      return {...base, directory: tab, status: 'ready', subtitle: client.label()}
    } catch (error) {
      log.add('view.state', {
        ok: false, tab, code: error?.code || error?.name || 'unknown',
        message: error?.message || String(error)
      })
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
      log.add('view.state', {
        ok: false, tab: 'playlists', playlist: id,
        code: error?.code || error?.name || 'unknown',
        message: error?.message || String(error)
      })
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

  // 精简报告：用于首次写入失败后的重试与手动复制框，控制在 3000 字符内。
  function compactReport(header) {
    const rows = log.entries.slice(-25).map(item => '#' + item.seq + ' ' + item.at + ' ' + item.stage + ' ' + item.line)
    return [
      '=== BiliMusic 网易云插件 精简诊断日志 ===',
      ...header,
      '--- 最近 ' + rows.length + ' 条 ---',
      ...rows
    ].join('\n').slice(0, 3000)
  }

  function errorDetail(error) {
    const code = typeof error?.code === 'string' && error.code ? error.code : (error?.name || '')
    const message = text(error, '').slice(0, 120)
    const keys = error && typeof error === 'object' ? Object.keys(error).slice(0, 8).join('|') : ''
    return {code, message: message || 'unknown', keys}
  }

  function errorBrief(detail) {
    return (detail.code ? detail.code + ' ' : '') + detail.message + (detail.keys ? ' [keys=' + detail.keys + ']' : '')
  }

  // 一键导出：把内存诊断日志写入剪贴板，用户粘贴即可发送。
  // iOS 宿主剪贴板桥可能返回 internal（0.6.2 实测）；失败后按顺序降级：
  //   1) 用精简报告再试一次 clipboard.write；
  //   2) 仍失败则展示 Input 手动复制框（长按全选复制，不依赖宿主剪贴板 API）
  //      与末尾日志预览（截图反馈）。
  // 同时记录原始错误字段并用 console.info 输出报告，供 0.6.6 实机 USB 调试抓日志。
  // 注意：返回的状态会原样渲染到标准页，所有文本须满足宿主标准页契约。
  async function exportLog() {
    const header = [
      '插件版本: ' + VERSION,
      '导出时间: ' + log.stamp(),
      '账号昵称: ' + mask(client.label()),
      '内存日志: ' + log.size() + ' 条'
    ]
    const report = log.report(header)
    let copied = false
    let notice = ''
    let manual = ''
    let preview = ''
    const errors = []
    const tryCopy = async value => {
      if (!sdk.clipboard || typeof sdk.clipboard.write !== 'function') {
        throw Object.assign(new Error('clipboard.write unavailable'), {code: 'unsupported'})
      }
      await sdk.clipboard.write({type: 'text', value})
    }
    try {
      await tryCopy(report)
      copied = true
      notice = '日志已复制，可直接粘贴发送（' + report.length + ' 字符）'
    } catch (first) {
      const compact = compactReport(header)
      const firstDetail = errorDetail(first)
      errors.push({attempt: 1, ...firstDetail})
      try {
        if (compact === report) throw first
        await tryCopy(compact)
        copied = true
        notice = '精简日志已复制，可直接粘贴发送（' + compact.length + ' 字符）'
      } catch (second) {
        const secondDetail = errorDetail(second)
        errors.push({attempt: 2, ...secondDetail})
        notice = '复制失败：' + errorBrief(firstDetail) + '；精简重试：' + errorBrief(secondDetail)
        manual = compact
        preview = '插件版本 ' + VERSION + ' · 日志 ' + log.size() + ' 条 · ' + notice + '\n' + compact.slice(-700)
      }
    }
    log.add('export', {
      ok: copied, bytes: report.length,
      ...(copied ? {} : {code: notice, message: notice, errors})
    })
    try {
      if (typeof console !== 'undefined' && typeof console.info === 'function') {
        console.info('[roc0838.netease-all] exportLog', notice, '\n' + report)
      }
    } catch {
      // 旧宿主没有 console API 时不影响导出流程。
    }
    const base = lastState || await tabState('cloud')
    return {
      ...base,
      exportStatus: notice.slice(0, 240),
      ...(manual ? {logManual: manual} : {}),
      ...(preview ? {logPreview: preview} : {})
    }
  }

  const handlers = {
    select: payload => {
      log.add('view.action', {ok: true, action: 'select', tab: payload?.tab})
      return tabState(tabOf(payload?.tab))
    },
    playlist: payload => {
      log.add('view.action', {ok: true, action: 'playlist', id: payload?.id})
      return playlistState(payload?.id)
    },
    back: () => {
      log.add('view.action', {ok: true, action: 'back'})
      return tabState('playlists')
    },
    refresh: payload => {
      log.add('view.action', {ok: true, action: 'refresh', tab: payload?.tab, playlist: payload?.playlist})
      return refresh(payload)
    },
    connect: async () => {
      log.add('view.action', {ok: true, action: 'connect'})
      try {
        await client.connect()
      } catch {
        // 登录失败时由后续状态把原因带回去，原始错误已由数据层记录。
      }
      return tabState('cloud')
    },
    exportLog
  }
  const bound = {}
  for (const [name, fn] of Object.entries(handlers)) {
    bound[name] = async payload => {
      const state = await fn(payload)
      lastState = state
      return state
    }
  }

  sdk.extensions.provide({id: PROVIDER, contract: 'bilimusic.content.browse', version: 1}, ({input}) => client.browse(input))
  sdk.views.handle(REGISTRATION, bound)

  sdk.commands.bind(COMMAND, async () => {
    const state = await tabState('cloud')
    lastState = state
    return sdk.views.open(VIEW, state)
  })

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
