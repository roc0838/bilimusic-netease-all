// 标准页 UI 入口（renderer: standard）。宿主把这段代码加载到独立运行时，
// 只负责把逻辑层给出的状态渲染成原生组件树，所有数据与动作都交给 code/main.js。
//
// 重要约束（宿主 standardTree / contract.mjs）：
// - Text.value 必须 ≤ 4096 字符且不含 NUL；
// - Text.lines 必须是 1..8 的整数；
// 任何一项越界都会让宿主整次更新校验失败（resync → failed），页面显示
// 「页面更新失败」并锁死所有交互（Tab / 按钮都点不了），且宿主保留该页面
// 实例，退出重进仍不可用。因此这里所有传给组件的文本都先经 clean() 清洗，
// 并夹紧长度与 lines，保证任何日志/错误内容都不会毒化页面。
import {defineView, element} from '@bilimusic/plugin-ui'

const MAX_TEXT = 4096
const MAX_LABEL = 512
const MAX_LINES = 8
const PREVIEW_CHARS = 1200
const PREVIEW_LINES = 6
const PREVIEW_BLOCKS = 12

// 清洗任意文本：去掉 NUL 与控制字符、不配对代理项，并按上限安全截断。
function clean(value, max = MAX_TEXT) {
  const source = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
  const flat = source.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
  let safe = ''
  for (let i = 0; i < flat.length; i++) {
    const code = flat.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = flat.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        safe += flat[i] + flat[i + 1]
        i++
      }
      continue
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue
    safe += flat[i]
  }
  if (safe.length > max) {
    safe = safe.slice(0, max)
    const tail = safe.charCodeAt(safe.length - 1)
    if (tail >= 0xd800 && tail <= 0xdbff) safe = safe.slice(0, -1)
  }
  return safe
}

function safeLines(value, fallback = 2) {
  const number = Math.floor(Number(value))
  if (!Number.isFinite(number) || number < 1) return Math.min(MAX_LINES, Math.max(1, fallback))
  return Math.min(MAX_LINES, Math.max(1, number))
}

function textNode(value, lines = 2, tone = 'secondary') {
  return element('Text', {value: clean(value, MAX_TEXT), tone, lines: safeLines(lines)})
}

function buttonNode(label, extra = {}) {
  const value = clean(label, MAX_LABEL) || '按钮'
  return element('Button', {label: value, ...extra})
}

// 日志预览按「行 × 字符」切块，每块单独一个 Text（lines ≤ 8），
// 避免单块超长被截断，也避免超出 Text 契约上限。
function previewBlocks(preview) {
  const content = clean(preview, 8192)
  if (!content) return []
  const lines = content.split('\n')
  const blocks = []
  let buffer = []
  let size = 0
  const flush = () => {
    if (!buffer.length) return
    blocks.push(buffer.join('\n'))
    buffer = []
    size = 0
  }
  for (const raw of lines) {
    const line = raw.length > PREVIEW_CHARS ? raw.slice(0, PREVIEW_CHARS) : raw
    if (buffer.length >= PREVIEW_LINES || size + line.length + 1 > PREVIEW_CHARS) flush()
    buffer.push(line)
    size += line.length + 1
  }
  flush()
  return blocks.slice(0, PREVIEW_BLOCKS)
}

function build(data) {
  const tabs = Array.isArray(data.tabs)
    ? data.tabs.filter(item => item && typeof item.id === 'string').map(item => ({
      id: item.id,
      label: clean(item.label ?? item.id, MAX_LABEL) || item.id
    }))
    : []
  const tab = typeof data.tab === 'string' ? data.tab : 'cloud'
  const playlist = typeof data.playlist === 'string' ? data.playlist : ''
  const title = typeof data.title === 'string' && data.title ? clean(data.title, 160) : '网易云音乐'
  const subtitle = typeof data.subtitle === 'string' ? clean(data.subtitle, 160) : ''
  const status = typeof data.status === 'string' ? data.status : ''
  const children = []

  if (playlist) {
    children.push(element('Stack', {direction: 'row', gap: 'small'},
      buttonNode('‹ 返回歌单', {tone: 'secondary', onPress: () => ({action: 'back'})})))
  } else if (tabs.length) {
    children.push(element('Tabs', {
      items: tabs,
      selected: tab,
      onChange: id => ({action: 'select', payload: {tab: id}})
    }))
  }

  const heading = subtitle ? title + ' · ' + subtitle : title
  children.push(element('Stack', {direction: 'row', gap: 'small'},
    textNode(heading, 2),
    buttonNode('日志', {tone: 'secondary', onPress: () => ({action: 'exportLog'})})))
  if (typeof data.exportStatus === 'string' && data.exportStatus) {
    children.push(textNode(data.exportStatus, 3))
  }
  // 剪贴板写入失败时的手动复制入口：Input.value ≤ 4096，长按即可全选复制，
  // 不依赖宿主 clipboard.write 能力；与日志预览同时展示，便于截图反馈。
  if (typeof data.logManual === 'string' && data.logManual) {
    children.push(element('Input', {
      label: '手动复制日志（长按全选）',
      value: clean(data.logManual, 3900)
    }))
  }
  if (typeof data.logPreview === 'string' && data.logPreview) {
    for (const block of previewBlocks(data.logPreview)) {
      children.push(textNode(block, PREVIEW_LINES))
    }
  }

  if (status === 'connect') {
    children.push(buttonNode('连接网易云音乐', {tone: 'primary', onPress: () => ({action: 'connect'})}))
    children.push(textNode('请在应用账号页连接网易云音乐后回到此页。', 3))
  } else if (status === 'error') {
    const message = typeof data.message === 'string' && data.message ? data.message : '读取失败，请重试。'
    children.push(element('Text', {value: clean(message, 512), tone: 'danger', lines: 3}))
    children.push(buttonNode('重试', {
      onPress: () => ({action: 'refresh', payload: playlist ? {playlist} : {tab}})
    }))
  } else if (typeof data.directory === 'string' && data.directory) {
    const directory = clean(data.directory, MAX_TEXT)
    if (directory) {
      const list = {snapshot: directory}
      // 歌单列表：行内带 directory，按下即下钻到 playlist:<id>。
      if (!playlist && tab === 'playlists') {
        list.ranked = true
        list.onPress = id => ({action: 'playlist', payload: {id}})
      }
      children.push(element('TrackList', list))
    }
  }

  return element('Stack', {direction: 'column', gap: 'medium', padding: 'small'}, ...children)
}

export default defineView((root, initial) => {
  const update = state => {
    const data = state && typeof state === 'object' ? state : {}
    const fallback = {tab: typeof data.tab === 'string' ? data.tab : 'cloud'}
    if (typeof data.playlist === 'string' && data.playlist) fallback.playlist = data.playlist
    try {
      root.replaceChildren(build(data))
    } catch (error) {
      // 兜底：渲染异常时只输出契约内必定合法的极简树，避免页面被宿主判定失败后锁死。
      const message = error && error.message ? clean(error.message, 200) : 'unknown'
      try {
        root.replaceChildren(element('Stack', {direction: 'column', gap: 'medium', padding: 'small'},
          textNode('页面渲染异常：' + message, 3),
          buttonNode('重试', {onPress: () => ({action: 'refresh', payload: fallback})})))
      } catch {
        // 极端情况下保持上一帧，不再抛出。
      }
    }
  }
  update(initial)
  return {update}
})
