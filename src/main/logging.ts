import fs from 'node:fs'
import path from 'node:path'
type EventName = 'startup' | 'preferences_saved' | 'ipc_rejected' | 'error' | 'source_fallback' | 'shutdown'
const CODES = new Set([
  'INTERNAL_ERROR', 'IPC_SENDER_DENIED', 'INVALID_PREFERENCES', 'INVALID_REQUEST', 'INVALID_PLATFORM', 'SCHEMA_TOO_NEW',
  'EACCES', 'EPERM', 'ENOSPC', 'ERR_SQLITE_ERROR',
  'ACCOUNT_TIMEOUT', 'ACCOUNT_NETWORK_ERROR', 'ACCOUNT_ALREADY_CONNECTED', 'ACCOUNT_REQUIRED', 'SESSION_INVALID',
  'CANCELLED', 'TIMEOUT', 'NETWORK_ERROR', 'HTTP_ERROR', 'RATE_LIMITED', 'RESPONSE_INVALID', 'RESPONSE_TOO_LARGE',
  'RISK_BLOCKED', 'NO_PERMISSION', 'TRIAL_ONLY', 'ENCRYPTED_OR_UNSUPPORTED', 'URL_UNAVAILABLE', 'ENDPOINT_DENIED',
  'DIRECTORY_CHANGED', 'TRACKS_CHANGED', 'ACCOUNT_CANCELLED', 'ADDITIONAL_VERIFICATION_REQUIRED',
  'UNKNOWN_LIST_CLASSIFICATION', 'ACCOUNT_IDENTITY_MISMATCH', 'CREDENTIAL_PROTECTION_UNAVAILABLE', 'VIP_RESPONSE_INVALID', 'INVALID_UID',
  'SOURCE_TIMEOUT', 'SOURCE_NETWORK_ERROR', 'SOURCE_HTTP_ERROR', 'SOURCE_RESPONSE_INVALID', 'SOURCE_RATE_LIMITED', 'SOURCE_BODY_TOO_LARGE',
  'SOURCE_CANCELLED',
  'CANDIDATE_NOT_FOUND', 'RESOURCE_URL_INVALID', 'RESOURCE_UNAVAILABLE', 'RESOURCE_NOT_AUDIO', 'RESOURCE_RANGE_INVALID',
  'TRACK_CHANGED', 'TRACK_NOT_FOUND', 'NEEDS_VERSION', 'NO_ORIGINAL', 'LOCAL_FILE_MISSING', 'LOCAL_AUDIO_INVALID',
  'MEDIA_ADDRESS_EXPIRED', 'MEDIA_NETWORK_ERROR', 'MEDIA_UNAVAILABLE', 'MEDIA_NOT_AUDIO', 'MEDIA_RANGE_INVALID',
  'LOCAL_FILE_CHANGED', 'MEDIA_DECODE_ERROR', 'MEDIA_PLAY_BLOCKED', 'MEDIA_STALLED', 'MEDIA_DURATION_MISMATCH',
  'CACHE_DIRECTORY_INVALID', 'CACHE_DIRECTORY_UNWRITABLE', 'INVALID_CACHE_LIMIT', 'CACHE_LIMIT_SAVE_FAILED',
  'INVALID_AUDIO_QUALITY', 'LOCAL_QUALITY_FIXED', 'DOWNLOAD_BUSY', 'DOWNLOAD_NOT_READY', 'DOWNLOAD_CONFIRMATION_REQUIRED',
  'DOWNLOAD_TOO_LARGE', 'DOWNLOAD_INCOMPLETE', 'DOWNLOAD_FORMAT_CHANGED', 'DOWNLOAD_WRITE_FAILED', 'DOWNLOAD_EXTENSION_INVALID',
  'TRAY_UNAVAILABLE', 'UPDATE_CHECK_FAILED', 'UPDATE_DOWNLOAD_FAILED'
])
export class LocalLog {
  readonly filename: string
  constructor(directory: string) { this.filename = path.join(path.resolve(directory), 'events.jsonl') }
  event(event: EventName, input: Record<string, unknown> = {}): void {
    const data: Record<string, string | number | boolean> = {}
    if (typeof input.code === 'string') data.code = CODES.has(input.code) ? input.code : 'INTERNAL_ERROR'
    if (typeof input.channel === 'string' && /^su:[a-z0-9-]+$/.test(input.channel)) data.channel = input.channel
    if (typeof input.source === 'string' && ['kugou', 'netease', 'gd'].includes(input.source)) data.source = input.source
    if (typeof input.stage === 'string' && ['song_url', 'cross_match', 'restore', 'session_missing'].includes(input.stage)) data.stage = input.stage
    if (typeof input.platform === 'string' && ['standard', 'concept'].includes(input.platform)) data.platform = input.platform
    if (typeof input.fatal === 'boolean') data.fatal = input.fatal
    if (typeof input.hasUrl === 'boolean') data.hasUrl = input.hasUrl
    if (typeof input.freePart === 'boolean') data.freePart = input.freePart
    if (typeof input.failProcess === 'string' && ['pkg', 'buy', 'pkg_buy', 'other', 'none'].includes(input.failProcess)) data.failProcess = input.failProcess
    if (typeof input.apiStatus === 'number' && Number.isInteger(input.apiStatus) && input.apiStatus >= -10 && input.apiStatus <= 100) data.apiStatus = input.apiStatus
    if (typeof input.errcode === 'number' && Number.isInteger(input.errcode) && input.errcode >= 0 && input.errcode <= 9999999) data.errcode = input.errcode
    if (typeof input.durSec === 'number' && Number.isInteger(input.durSec) && input.durSec >= 0 && input.durSec <= 86400) data.durSec = input.durSec
    if (typeof input.quality === 'number' && [128, 192, 320, 740, 999].includes(input.quality)) data.quality = input.quality
    if (typeof input.theme === 'string' && ['system', 'day', 'night'].includes(input.theme)) data.theme = input.theme
    for (const key of ['schemaVersion', 'collectionCount', 'positionCount']) if (typeof input[key] === 'number' && Number.isInteger(input[key]) && input[key] >= 0) data[key] = input[key]
    if (typeof input.protectionAvailable === 'boolean') data.protectionAvailable = input.protectionAvailable
    try {
      fs.mkdirSync(path.dirname(this.filename), { recursive: true })
      if (fs.existsSync(this.filename) && fs.statSync(this.filename).size > 1024 * 1024) fs.renameSync(this.filename, this.filename + '.previous')
      fs.appendFileSync(this.filename, JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n')
    } catch { /* Diagnostic failure must not undo a successful data operation. */ }
  }
}
