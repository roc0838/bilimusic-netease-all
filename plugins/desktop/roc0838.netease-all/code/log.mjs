// 插件内诊断日志：内存环形缓冲，记录请求链路、响应结构与原始错误码，
// 供用户在标准页一键复制到剪贴板导出。不落盘、不上传、不含账号凭据。
const LIMIT = 150
const REPORT_LIMIT = 900_000
const TIME_OFFSET = 8 * 3600 * 1000

// 连接句柄与账号昵称只保留首尾少量字符，避免导出内容泄露账号信息。
export function mask(value) {
  const text = String(value ?? '')
  if (!text) return '-'
  if (text.length <= 8) return text.slice(0, 2) + '***'
  return text.slice(0, 4) + '***' + text.slice(-3)
}

// 把任意字段压成单行短文本，去掉换行与多余空白。
export function flat(value) {
  if (value === null || value === undefined) return '-'
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'string') return value.replace(/[\r\n\t]+/g, ' ').slice(0, 200)
  try {
    return JSON.stringify(value).replace(/[\r\n\t]+/g, ' ').slice(0, 400)
  } catch {
    return '[object]'
  }
}

// 记录响应结构：云盘读不到数据时，顶层键名与数组长度能直接暴露路由变化。
export function shape(data) {
  if (!data || typeof data !== 'object') return 'type=' + typeof data
  const out = ['keys=' + Object.keys(data).slice(0, 20).join('|')]
  for (const key of ['code', 'count', 'hasMore', 'more', 'total', 'msg', 'message']) {
    if (data[key] !== undefined && data[key] !== null) out.push(key + '=' + flat(data[key]))
  }
  for (const key of ['data', 'cloudSongs', 'playlist', 'songs', 'order', 'tracks']) {
    const value = data[key]
    if (Array.isArray(value)) {
      out.push(key + '[]=' + value.length)
      if (value.length && value[0] && typeof value[0] === 'object') {
        out.push(key + '[0].keys=' + Object.keys(value[0]).slice(0, 12).join('|'))
      }
    }
  }
  return out.join(' ')
}

export function createLogger(sdk) {
  const entries = []
  let seq = 0

  function stamp() {
    return new Date(Date.now() + TIME_OFFSET).toISOString().slice(0, 23).replace('T', ' ')
  }

  function add(stage, fields) {
    seq++
    const parts = []
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined || value === null) continue
      parts.push(key + '=' + flat(value))
    }
    entries.push({seq, at: stamp(), stage, line: parts.join(' ')})
    if (entries.length > LIMIT) entries.splice(0, entries.length - LIMIT)
    // 同步镜像到宿主诊断通道（owned，无需权限）；宿主只接受白名单字段。
    try {
      if (typeof sdk?.diagnostics?.log === 'function') {
        const failed = fields.ok === false || fields.ok === 0
        const code = typeof fields.code === 'string' && /^[\w.-]{1,64}$/.test(fields.code) ? fields.code : undefined
        sdk.diagnostics.log(failed ? 'error' : 'info', stage, {
          ...(code ? {code} : {}),
          ...(typeof fields.ms === 'number' ? {elapsedMs: Math.round(fields.ms)} : {}),
          ...(typeof fields.count === 'number' ? {count: fields.count} : {}),
          result: failed ? 'failed' : 'ok'
        })
      }
    } catch {}
  }

  function report(header = []) {
    const failed = entries.filter(item => /\bok=(?:0|false)\b/.test(item.line))
    const lines = [
      '=== BiliMusic 网易云插件 诊断日志（北京时间）===',
      ...header,
      '记录条数: ' + entries.length + '，其中失败: ' + failed.length,
      '--- 时间线 ---',
      ...entries.map(item => '#' + item.seq + ' ' + item.at + ' ' + item.stage + ' ' + item.line)
    ]
    if (failed.length) {
      lines.push('--- 失败条目汇总 ---')
      for (const item of failed) lines.push('#' + item.seq + ' ' + item.at + ' ' + item.stage + ' ' + item.line)
    }
    return lines.join('\n').slice(0, REPORT_LIMIT)
  }

  return {add, report, stamp, shape, size: () => entries.length, entries}
}
