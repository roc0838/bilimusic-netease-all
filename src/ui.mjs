// 标准页 UI 入口（renderer: standard）。宿主把这段代码加载到独立运行时，
// 只负责把逻辑层给出的状态渲染成原生组件树，所有数据与动作都交给 code/main.js。
import {defineView, element} from '@bilimusic/plugin-ui'

export default defineView((root, initial) => {
  const update = state => {
    const data = state && typeof state === 'object' ? state : {}
    const tabs = Array.isArray(data.tabs) ? data.tabs.filter(item => item && typeof item.id === 'string') : []
    const tab = typeof data.tab === 'string' ? data.tab : 'cloud'
    const playlist = typeof data.playlist === 'string' ? data.playlist : ''
    const title = typeof data.title === 'string' && data.title ? data.title : '网易云音乐'
    const subtitle = typeof data.subtitle === 'string' ? data.subtitle : ''
    const children = []

    if (playlist) {
      children.push(element('Stack', {direction: 'row', gap: 'small'},
        element('Button', {label: '‹ 返回歌单', tone: 'secondary', onPress: () => ({action: 'back'})})))
    } else if (tabs.length) {
      children.push(element('Tabs', {
        items: tabs.map(item => ({id: item.id, label: String(item.label ?? item.id)})),
        selected: tab,
        onChange: id => ({action: 'select', payload: {tab: id}})
      }))
    }

    const heading = subtitle ? title + ' · ' + subtitle : title
    children.push(element('Stack', {direction: 'row', gap: 'small'},
      element('Text', {value: heading, tone: 'secondary', lines: 2}),
      element('Button', {label: '日志', tone: 'secondary', onPress: () => ({action: 'exportLog'})})))
    if (typeof data.exportStatus === 'string' && data.exportStatus) {
      children.push(element('Text', {value: data.exportStatus, tone: 'secondary', lines: 3}))
    }
    if (typeof data.logPreview === 'string' && data.logPreview) {
      children.push(element('Text', {value: data.logPreview, tone: 'secondary', lines: 12}))
    }

    if (data.status === 'connect') {
      children.push(element('Button', {label: '连接网易云音乐', tone: 'primary', onPress: () => ({action: 'connect'})}))
      children.push(element('Text', {value: '请在应用账号页连接网易云音乐后回到此页。', tone: 'secondary', lines: 3}))
    } else if (data.status === 'error') {
      children.push(element('Text', {
        value: typeof data.message === 'string' && data.message ? data.message : '读取失败，请重试。',
        tone: 'danger',
        lines: 3
      }))
      children.push(element('Button', {
        label: '重试',
        onPress: () => ({action: 'refresh', payload: playlist ? {playlist} : {tab}})
      }))
    } else if (typeof data.directory === 'string' && data.directory) {
      const list = {snapshot: data.directory}
      // 歌单列表：行内带 directory，按下即下钻到 playlist:<id>。
      if (!playlist && tab === 'playlists') {
        list.ranked = true
        list.onPress = id => ({action: 'playlist', payload: {id}})
      }
      children.push(element('TrackList', list))
    }

    root.replaceChildren(element('Stack', {direction: 'column', gap: 'medium', padding: 'small'}, ...children))
  }
  update(initial)
  return {update}
})
