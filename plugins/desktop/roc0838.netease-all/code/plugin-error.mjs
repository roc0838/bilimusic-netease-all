// 本地 PluginError，行为与 @bilimusic/plugin-sdk 的导出一致。
// 使用相对导入是为了兼容宿主沙箱：沙箱只允许相对模块，裸模块导入会被判为禁止能力。
const ERROR_CODES = [
  'invalid_argument',
  'not_found',
  'permission_denied',
  'user_cancelled',
  'cancelled',
  'stale_context',
  'conflict',
  'read_only',
  'auth_required',
  'verification_required',
  'offline',
  'upstream_error',
  'rate_limited',
  'busy',
  'limit_exceeded',
  'timeout',
  'internal'
]

export class PluginError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'PluginError'
    this.code = ERROR_CODES.includes(code) ? code : 'internal'
    if (typeof details.field === 'string') this.field = details.field
    const retryAtMs = details.retryAtMs
    if (typeof retryAtMs === 'number' && Number.isSafeInteger(retryAtMs) && retryAtMs >= 0) this.retryAtMs = retryAtMs
  }

  toJSON() {
    const {code, message, field, retryAtMs} = this
    return {code, message, field, retryAtMs}
  }
}
