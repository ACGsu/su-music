import { constants, createHash, publicEncrypt, randomBytes, randomUUID } from 'node:crypto'
import type { AccountInfo, Device, KugouPlatform, KugouSession, KugouVipProduct, KugouVipState } from '../../shared/account.ts'
import type { AudioQuality, KugouQualityStep } from '../../shared/audio-quality.ts'
import { checkedPublicUrl } from '../music/http.ts'

const SRCAPPID = 2919
const WEB_SALT = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt'
const DEFAULT_SOURCE_ID = 90139
const STANDARD_PUBLIC_KEY = '-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDIAG7QOELSYoIJvTFJhMpe1s/gbjDJX51HBNnEl5HXqTW6lQ7LC8jr9fWZTwusknp+sVGzwd40MwP6U5yDE27M/X1+UR4tvOGOqp94TJtQ1EPnWGWXngpeIW5GxoQGao1rmYWAu6oi1z9XkChrsUdC6DJE5E221wf/4WLFxwAtRQIDAQAB\n-----END PUBLIC KEY-----'
const CONCEPT_PUBLIC_KEY = '-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDECi0Np2UR87scwrvTr72L6oO01rBbbBPriSDFPxr3Z5syug0O24QyQO8bg27+0+4kBzTBTBOZ/WWU0WryL1JSXRTXLgFVxtzIY41Pe7lPOgsfTCn5kZcvKhYKJesKnnJDNr5/abvTGf+rHG3YRwsCHcQ08/q6ifSioBszvb3QiwIDAQAB\n-----END PUBLIC KEY-----'

export interface KugouProfile {
  platform: KugouPlatform
  appid: number
  clientver: number
  salt: string
  rsaPublicKey: string
}

export const KUGOU_PROFILES: Record<KugouPlatform, KugouProfile> = {
  standard: {
    platform: 'standard',
    appid: 1005,
    clientver: 20489,
    salt: 'OIlwieks28dk2k092lksi2UIkp',
    rsaPublicKey: STANDARD_PUBLIC_KEY
  },
  concept: {
    platform: 'concept',
    appid: 3116,
    clientver: 11440,
    salt: 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA',
    rsaPublicKey: CONCEPT_PUBLIC_KEY
  }
}

export type KugouOperation = 'qr_key' | 'qr_check' | 'identity' | 'directory' | 'tracks' | 'vip_info' | 'youth_day_vip' | 'song_url'
export interface KugouAudioMeta {
  hash: string
  albumId: string
  albumAudioId: string
  catalogDurationMs: number | null
}
export interface KugouSongUrlSuccess {
  ok: true
  url: string
  format: 'MP3' | 'FLAC' | 'WAV'
  qualityCode: AudioQuality
  bitrateKbps: number | null
  durationMs: number | null
  sizeBytes: number | null
  fromFreePart: false
}
export type KugouSongUrlFailureCode =
  | 'SESSION_INVALID'
  | 'RISK_BLOCKED'
  | 'NO_PERMISSION'
  | 'TRIAL_ONLY'
  | 'ENCRYPTED_OR_UNSUPPORTED'
  | 'URL_UNAVAILABLE'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'CANCELLED'
export interface KugouSongUrlDiag {
  apiStatus: number | null
  errcode: number | null
  hasUrl: boolean
  freePart: boolean
  durSec: number
  failProcess: 'pkg' | 'buy' | 'pkg_buy' | 'other' | 'none'
}
export interface KugouSongUrlFailure {
  ok: false
  code: KugouSongUrlFailureCode
  fatalForTrack: boolean
  message: string | null
  diag?: KugouSongUrlDiag
}
export type KugouSongUrlResult = KugouSongUrlSuccess | KugouSongUrlFailure
const KUGOU_SONG_URL_KEY_SALT = '57ae12eb6890223e355ccfcb74edf70d'
const HIGH_PRIORITY_OPS = new Set<KugouOperation>(['song_url', 'vip_info', 'youth_day_vip', 'qr_key', 'qr_check', 'identity'])
export type KugouCookieUpdateHandler = (context: KugouSession | Device, changes: { dfid?: string; t1?: string }) => void | Promise<void>
export interface KugouRequest { url: string; method: 'GET' | 'POST'; body?: string; headers: Record<string, string> }
export interface KugouTransport {
  call(operation: KugouOperation, session: KugouSession | Device, params?: Record<string, string | number>, signal?: AbortSignal): Promise<Record<string, unknown>>
  setCookieUpdateHandler?(handler: KugouCookieUpdateHandler | undefined): void
}
export class AccountError extends Error { code: string; constructor(code: string) { super(code); this.code = code } }
export type YouthDayVipOutcome = 'claimed' | 'already_claimed' | 'not_eligible' | 'risk_blocked' | 'session_invalid' | 'ambiguous' | 'error'
export interface YouthDayVipResult { outcome: YouthDayVipOutcome; errorCode: number | null; message: string | null }

const md5 = (value: string) => createHash('md5').update(value).digest('hex')
export function isKugouPlatform(value: unknown): value is KugouPlatform { return value === 'standard' || value === 'concept' }
export function beijingDateString(nowMs = Date.now()): string { return new Date(nowMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 10) }
export function newKugouDevice(): Device { const guid = md5(randomUUID()); return { guid, mid: BigInt('0x' + md5(guid)).toString(), dev: randomBytes(5).toString('hex').toUpperCase(), dfid: '-' } }
export function record(value: unknown): Record<string, unknown> | null { return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null }
export function sessionValid(value: unknown): value is KugouSession {
  const s = record(value), d = record(s?.device)
  return !!s && s.schema === 1 && isKugouPlatform(s.platform) && typeof s.userid === 'string' && /^[1-9]\d{0,15}$/.test(s.userid) && Number.isSafeInteger(Number(s.userid)) && typeof s.token === 'string' && s.token.length > 0 && s.token.length < 512 &&
    !!d && typeof d.guid === 'string' && /^[a-f0-9]{32}$/.test(d.guid) && typeof d.mid === 'string' && /^\d{1,45}$/.test(d.mid) && typeof d.dev === 'string' && /^[A-F0-9]{10}$/.test(d.dev) && typeof d.dfid === 'string'
}

export function buildKugouRequest(operation: KugouOperation, context: KugouSession | Device, input: Record<string, string | number> = {}, time = Math.floor(Date.now() / 1000)): KugouRequest {
  const session = 'device' in context ? context : null
  const device = session ? session.device : context as Device
  let platform: KugouPlatform
  if (session) {
    if (!isKugouPlatform(session.platform)) throw new AccountError('SESSION_INVALID')
    platform = session.platform
  } else if (input.platform !== undefined) {
    if (!isKugouPlatform(input.platform)) throw new AccountError('INVALID_REQUEST')
    platform = input.platform
  } else {
    platform = 'standard'
  }
  const profile = KUGOU_PROFILES[platform]
  const params: Record<string, string | number> = { dfid: device.dfid || '-', mid: device.mid, uuid: '-', appid: profile.appid, clientver: profile.clientver, clienttime: time }
  if (session) { params.token = session.token; params.userid = session.userid }
  let pathname = '', body = '', host = 'gateway.kugou.com', method: 'GET' | 'POST' = 'POST', router = '', web = false
  switch (operation) {
    case 'qr_key':
      host = 'login-user.kugou.com'; pathname = '/v2/qrcode'; method = 'GET'; web = true
      Object.assign(params, { appid: 1001, type: 1, plat: 4, qrcode_txt: `https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=${profile.appid}&`, srcappid: SRCAPPID })
      break
    case 'qr_check':
      host = 'login-user.kugou.com'; pathname = '/v2/get_userinfo_qrcode'; method = 'GET'; web = true
      if (typeof input.key !== 'string' || !input.key || input.key.length > 512) throw new AccountError('QR_RESPONSE_INVALID')
      Object.assign(params, { plat: 4, appid: profile.appid, srcappid: SRCAPPID, qrcode: input.key, dev: device.dev })
      break
    case 'identity': {
      if (!session) throw new AccountError('ACCOUNT_REQUIRED')
      pathname = '/v3/get_my_info'; params.plat = 1; router = 'usercenter.kugou.com'
      // The pinned client protocol uses raw RSA with JSON bytes right-padded to 128 bytes.
      const data = Buffer.from(JSON.stringify({ token: session.token, clienttime: time }))
      if (data.length > 128) throw new AccountError('CREDENTIAL_FORMAT_INVALID')
      const padded = Buffer.alloc(128); data.copy(padded)
      const p = publicEncrypt({ key: profile.rsaPublicKey, padding: constants.RSA_NO_PADDING }, padded).toString('hex').toUpperCase()
      body = JSON.stringify({ visit_time: time, usertype: 1, p, userid: Number(session.userid) })
      break
    }
    case 'directory':
      if (!session) throw new AccountError('ACCOUNT_REQUIRED')
      pathname = '/v7/get_all_list'; router = 'cloudlist.service.kugou.com'
      Object.assign(params, { plat: 1, userid: Number(session.userid), token: session.token })
      body = JSON.stringify({ userid: session.userid, token: session.token, total_ver: 979, type: 2, page: input.page ?? 1, pagesize: input.pagesize ?? 100 })
      break
    case 'tracks':
      if (!session) throw new AccountError('ACCOUNT_REQUIRED')
      pathname = '/v4/get_list_all_file_v3'; router = 'cloudlist.service.kugou.com'
      if (!['string', 'number'].includes(typeof input.listid)) throw new AccountError('INVALID_REQUEST')
      body = JSON.stringify({ listid: input.listid, userid: session.userid, type: Number(input.type ?? 0), page: Number(input.page ?? 1), pagesize: Number(input.pagesize ?? 100), area_code: 1, allplatform: 1, show_cover: 1, token: session.token })
      break
    case 'vip_info':
      if (!session) throw new AccountError('ACCOUNT_REQUIRED')
      host = 'kugouvip.kugou.com'; pathname = '/v1/get_union_vip'; method = 'GET'
      params.busi_type = 'concept'
      break
    case 'youth_day_vip': {
      if (!session) throw new AccountError('ACCOUNT_REQUIRED')
      pathname = '/youth/v1/recharge/receive_vip_listen_song'; method = 'POST'; params.plat = 1
      const sourceId = Number(input.source_id ?? DEFAULT_SOURCE_ID)
      if (!Number.isInteger(sourceId) || sourceId <= 0) throw new AccountError('INVALID_REQUEST')
      const receiveDay = typeof input.receive_day === 'string' ? input.receive_day : beijingDateString(time * 1000)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(receiveDay)) throw new AccountError('INVALID_REQUEST')
      params.source_id = sourceId
      params.receive_day = receiveDay
      body = JSON.stringify({ source_id: sourceId, receive_day: receiveDay })
      break
    }
    case 'song_url': {
      if (!session) throw new AccountError('ACCOUNT_REQUIRED')
      const rawHash = typeof input.hash === 'string' ? input.hash.trim().toLowerCase() : ''
      if (!/^[a-f0-9]{32}$/.test(rawHash)) throw new AccountError('INVALID_REQUEST')
      const quality = typeof input.quality === 'string' ? input.quality : ''
      if (quality !== '128' && quality !== '320' && quality !== 'flac') throw new AccountError('INVALID_REQUEST')
      const albumId = input.album_id !== undefined ? String(input.album_id).trim() : ''
      const albumAudioId = input.album_audio_id !== undefined ? String(input.album_audio_id).trim() : ''
      if (albumId && !/^\d{1,24}$/.test(albumId)) throw new AccountError('INVALID_REQUEST')
      if (albumAudioId && !/^\d{1,24}$/.test(albumAudioId)) throw new AccountError('INVALID_REQUEST')
      pathname = '/v5/url'; method = 'GET'; router = 'trackercdn.kugou.com'
      const key = md5(rawHash + KUGOU_SONG_URL_KEY_SALT + profile.appid + device.mid + session.userid)
      Object.assign(params, {
        hash: rawHash,
        quality,
        pid: 2,
        pidversion: 3001,
        cmd: 26,
        behavior: 'play',
        area_code: 1,
        free_part: 0,
        need_hash_offset: 1,
        vipType: 0,
        key
      })
      if (albumId) params.album_id = albumId
      if (albumAudioId) params.album_audio_id = albumAudioId
      break
    }
    default:
      throw new AccountError('ACCOUNT_ENDPOINT_DENIED')
  }
  const salt = web ? WEB_SALT : profile.salt
  const sorted = web ? Object.keys(params).map(key => `${key}=${params[key]}`).sort().join('') : Object.keys(params).sort().map(key => `${key}=${params[key]}`).join('')
  params.signature = md5(salt + sorted + body + salt)
  const query = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]))
  const headers: Record<string, string> = { 'User-Agent': 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi', dfid: device.dfid || '-', mid: device.mid, clienttime: String(time), 'kg-rc': '1', 'kg-thash': '5d816a0', 'kg-rec': '1', 'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F' }
  if (router) headers['x-router'] = router
  if (method === 'POST') headers['Content-Type'] = 'application/json'
  return { url: `https://${host}${pathname}?${query}`, method, ...(body ? { body } : {}), headers }
}

interface KugouQueueTask {
  operation: KugouOperation
  session: KugouSession | Device
  params: Record<string, string | number>
  signal: AbortSignal | undefined
  resolve: (value: Record<string, unknown>) => void
  reject: (reason: unknown) => void
}

export class KugouHttpTransport implements KugouTransport {
  private fetcher: typeof fetch
  private onCookieUpdate: KugouCookieUpdateHandler | undefined
  private highQueue: KugouQueueTask[] = []
  private normalQueue: KugouQueueTask[] = []
  private pumping = false
  private lastAt = 0
  readonly requests: { at: string; operation: KugouOperation }[] = []

  constructor(fetcher: typeof fetch = fetch, onCookieUpdate?: KugouCookieUpdateHandler) {
    this.fetcher = fetcher
    this.onCookieUpdate = onCookieUpdate
  }

  setCookieUpdateHandler(handler: KugouCookieUpdateHandler | undefined): void {
    this.onCookieUpdate = handler
  }

  call(operation: KugouOperation, session: KugouSession | Device, params: Record<string, string | number> = {}, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const task: KugouQueueTask = { operation, session, params, signal, resolve, reject }
      if (HIGH_PRIORITY_OPS.has(operation)) this.highQueue.push(task)
      else this.normalQueue.push(task)
      void this.pump()
    })
  }

  private async pump(): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    try {
      while (this.highQueue.length > 0 || this.normalQueue.length > 0) {
        const task = this.highQueue.shift() ?? this.normalQueue.shift()!
        try {
          task.resolve(await this.executeTask(task))
        } catch (error) {
          task.reject(error)
        }
      }
    } finally {
      this.pumping = false
      if (this.highQueue.length > 0 || this.normalQueue.length > 0) void this.pump()
    }
  }

  private async executeTask(task: KugouQueueTask): Promise<Record<string, unknown>> {
    const { operation, session, params, signal } = task
    if (signal?.aborted) throw new AccountError('ACCOUNT_CANCELLED')
    const wait = Math.max(0, 650 - (Date.now() - this.lastAt))
    if (wait) await new Promise<void>(resolve => setTimeout(resolve, wait))
    if (signal?.aborted) throw new AccountError('ACCOUNT_CANCELLED')
    const timer = AbortSignal.timeout(15000), combined = signal ? AbortSignal.any([signal, timer]) : timer, request = buildKugouRequest(operation, session, params)
    this.lastAt = Date.now(); this.requests.push({ at: new Date().toISOString(), operation }); if (this.requests.length > 1000) this.requests.splice(0, 500)
    try {
      const response = await this.fetcher(request.url, { method: request.method, body: request.body, headers: request.headers, signal: combined, credentials: 'omit', redirect: 'manual' })
      if (response.headers.get('ssa-code')) { await response.body?.cancel(); throw new AccountError('ADDITIONAL_VERIFICATION_REQUIRED') }
      if (!response.ok) { await response.body?.cancel(); throw new AccountError('ACCOUNT_NETWORK_ERROR') }
      const cookies = response.headers.getSetCookie?.() ?? []
      const device = 'device' in session ? session.device : session
      const changes: { dfid?: string; t1?: string } = {}
      for (const cookie of cookies) {
        const first = cookie.split(';')[0] ?? '', index = first.indexOf('=')
        if (index < 1) continue
        const key = first.slice(0, index).trim(), value = first.slice(index + 1)
        if (key === 'dfid' && value && value.length <= 256 && device.dfid !== value) {
          device.dfid = value
          changes.dfid = value
        }
        if (key === 't1' && 'device' in session && value && value.length <= 512 && session.t1 !== value) {
          session.t1 = value
          changes.t1 = value
        }
      }
      if (this.onCookieUpdate && (changes.dfid !== undefined || changes.t1 !== undefined)) {
        try { await this.onCookieUpdate(session, changes) } catch {}
      }
      const chunks: Uint8Array[] = []; let size = 0
      if (response.body) for await (const chunk of response.body) { size += chunk.byteLength; if (size > 32 * 1024 * 1024) throw new AccountError('ACCOUNT_RESPONSE_TOO_LARGE'); chunks.push(chunk) }
      let data: Record<string, unknown> | null = null
      try { data = record(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch {}
      if (!data) throw new AccountError('ACCOUNT_RESPONSE_INVALID')
      return data
    } catch (error) {
      if (error instanceof AccountError) throw error
      throw new AccountError(signal?.aborted ? 'ACCOUNT_CANCELLED' : timer.aborted ? 'ACCOUNT_TIMEOUT' : 'ACCOUNT_NETWORK_ERROR')
    }
  }
}

function numericErrorCode(body: Record<string, unknown>): number | null {
  const raw = body.error_code ?? body.errcode ?? body.code
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && /^\d+$/.test(raw)) return Number(raw)
  return null
}

function isFlagOn(value: unknown): boolean {
  return value === 1 || value === true || value === '1'
}

function cleanText(value: unknown, limit = 64): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, limit) : null
}

function sanitizeRemoteMessage(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\b(token|t1|dfid|mid|guid|dev|cookie|signature|authorization|qrcode|secu_params)=[^&\s]+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  return cleaned || null
}

export function parseAccountIdentity(body: Record<string, unknown>, userid: string): AccountInfo {
  const data = record(body.data)
  if (body.status !== 1 || !data) throw new AccountError('SESSION_INVALID')
  const id = data.userid ?? data.user_id
  if (id !== undefined && String(id) !== userid) throw new AccountError('ACCOUNT_IDENTITY_MISMATCH')
  const name = data.nickname ?? data.nick_name ?? data.username
  return { id: userid, nickname: typeof name === 'string' ? name.slice(0, 200) : null }
}

export function parseKugouVipInfo(body: Record<string, unknown>, platform: KugouPlatform, nowMs = Date.now()): KugouVipState {
  const code = numericErrorCode(body)
  if (code === 20018) throw new AccountError('SESSION_INVALID')
  if (code === 20028) throw new AccountError('ADDITIONAL_VERIFICATION_REQUIRED')
  const data = record(body.data)
  if (body.status !== 1 || !data) throw new AccountError('VIP_RESPONSE_INVALID')

  const busiVip = Array.isArray(data.busi_vip) ? data.busi_vip : []
  const products: KugouVipProduct[] = []
  for (const item of busiVip) {
    const entry = record(item)
    if (!entry || entry.busi_type !== 'concept') continue
    if (!isFlagOn(entry.is_vip)) continue
    const rawProduct = cleanText(entry.product_type, 32)
    products.push({
      productType: rawProduct ?? 'vip',
      isPaidVip: isFlagOn(entry.is_paid_vip),
      beginTime: cleanText(entry.vip_begin_time, 64),
      endTime: cleanText(entry.vip_end_time, 64)
    })
  }

  const isVip = products.length > 0 || isFlagOn(data.is_vip)
  const today = beijingDateString(nowMs)
  const claimedToday = products.some(product => product.beginTime !== null && product.beginTime.startsWith(today))

  let vipTypeLabel: string | null = null
  if (products.length > 0) {
    const rank = (type: string) => type === 'svip' ? 0 : type === 'tvip' ? 1 : 2
    const labels = [...new Set(products.map(product => product.productType.toLowerCase()))]
      .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
      .map(type => type.toUpperCase())
    vipTypeLabel = labels.join(' / ')
  } else if (isVip) {
    vipTypeLabel = 'VIP'
  }

  let expireAt: string | null = null
  if (isVip) {
    for (const product of products) {
      if (product.endTime && (!expireAt || product.endTime > expireAt)) {
        expireAt = product.endTime
      }
    }
    if (!expireAt) expireAt = cleanText(data.vip_end_time, 64)
  }

  return {
    platform,
    status: 'loaded',
    isVip,
    vipTypeLabel,
    expireAt,
    claimedToday,
    claimPhase: claimedToday ? 'already_claimed' : 'idle',
    lastCheckedAt: new Date(nowMs).toISOString(),
    lastClaimAttemptDay: null,
    message: null,
    products
  }
}

export function parseYouthDayVipResult(body: Record<string, unknown>): YouthDayVipResult {
  const errorCode = numericErrorCode(body)
  const message = sanitizeRemoteMessage(body.error_msg ?? body.errmsg ?? body.message)
  if (errorCode === 20018) return { outcome: 'session_invalid', errorCode: 20018, message }
  if (errorCode === 20028) return { outcome: 'risk_blocked', errorCode: 20028, message }
  if ((body.status === 1 && (errorCode === null || errorCode === 0)) || (body.status === undefined && errorCode === 0)) {
    return { outcome: 'claimed', errorCode: 0, message }
  }
  if (errorCode === 131001) {
    if (message && /已领取|今日已|重复领取|already/i.test(message)) {
      return { outcome: 'already_claimed', errorCode: 131001, message }
    }
    if (message && /不符合|未满足|无资格|活动未开始|已结束|eligib|not\s+qualified/i.test(message)) {
      return { outcome: 'not_eligible', errorCode: 131001, message }
    }
    return { outcome: 'ambiguous', errorCode: 131001, message }
  }
  return { outcome: 'error', errorCode, message }
}

export function parseKugouSongUrl(body: Record<string, unknown>, meta: KugouAudioMeta, step: KugouQualityStep): KugouSongUrlResult {
  const errorCode = numericErrorCode(body)
  const payload = body.url !== undefined ? body : (record(body.data) ?? body)
  const rawFail = [body.fail_process, payload.fail_process]
    .flatMap(v => Array.isArray(v) ? v : [v])
    .map(v => typeof v === 'string' ? v.toLowerCase() : '')
    .join(' ')
  const hasPkg = rawFail.includes('pkg')
  const hasBuy = rawFail.includes('buy')
  const failProcess: KugouSongUrlDiag['failProcess'] = hasPkg && hasBuy ? 'pkg_buy' : hasPkg ? 'pkg' : hasBuy ? 'buy' : rawFail.trim() ? 'other' : 'none'
  const rawUrls = Array.isArray(payload.url)
    ? payload.url
    : typeof payload.url === 'string' && payload.url.trim()
      ? [payload.url]
      : []
  const freePart = isFlagOn(payload.free_part) || isFlagOn(body.free_part)
  const rawDur = Number(payload.timeLength ?? payload.timelength ?? 0)
  const durSec = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : 0
  const apiStatus = typeof body.status === 'number' && Number.isFinite(body.status) ? body.status : null
  const diag: KugouSongUrlDiag = {
    apiStatus,
    errcode: errorCode,
    hasUrl: rawUrls.some(item => typeof item === 'string' && item.trim().length > 0),
    freePart,
    durSec,
    failProcess
  }
  if (errorCode === 20018) return { ok: false, code: 'SESSION_INVALID', fatalForTrack: true, message: '登录状态已失效，请重新扫码。', diag }
  if (errorCode === 20028) return { ok: false, code: 'RISK_BLOCKED', fatalForTrack: true, message: '酷狗要求额外验证，请在官方客户端确认。', diag }

  let validUrl: URL | null = null
  for (const candidate of rawUrls) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue
    try {
      validUrl = checkedPublicUrl(candidate.trim(), 'audio')
      break
    } catch {
      continue
    }
  }
  if (!validUrl) {
    if (hasPkg || hasBuy) {
      // Higher tiers (flac/320) often return status=2 pkg/buy for Concept TVIP accounts
      // while 128 returns a full playable MP3 stream; allow fallback down to 128.
      return { ok: false, code: 'NO_PERMISSION', fatalForTrack: step.kugouParam === '128', message: '当前账号无权播放该歌曲或音质。', diag }
    }
    return { ok: false, code: 'URL_UNAVAILABLE', fatalForTrack: false, message: rawUrls.length ? '返回地址不在允许的官方音频域名内。' : '酷狗未返回可播放地址。', diag }
  }

  let ext = String(payload.extName ?? payload.ext_name ?? '').trim().toLowerCase()
  if (!ext) {
    const match = /\.([a-z0-9]{2,5})$/i.exec(validUrl.pathname)
    ext = match?.[1]?.toLowerCase() ?? ''
  }
  if (ext !== 'mp3' && ext !== 'flac' && ext !== 'wav') {
    if (hasPkg || hasBuy) {
      return { ok: false, code: 'NO_PERMISSION', fatalForTrack: true, message: '当前账号无权播放该歌曲或音质。', diag }
    }
    return { ok: false, code: 'ENCRYPTED_OR_UNSUPPORTED', fatalForTrack: true, message: '暂不支持加密或未知音频格式。', diag }
  }

  if (freePart || (durSec > 0 && durSec <= 65 && meta.catalogDurationMs != null && meta.catalogDurationMs > 90_000)) {
    return { ok: false, code: 'TRIAL_ONLY', fatalForTrack: true, message: '仅返回试听片段，当前账号暂无法完整播放。', diag }
  }

  const format = ext.toUpperCase() as 'MP3' | 'FLAC' | 'WAV'
  const qualityCode: AudioQuality = format === 'FLAC' ? 740 : step.cacheQuality
  const rawBitrate = Number(payload.bitRate ?? payload.bitrate ?? 0)
  const bitrateKbps = Number.isFinite(rawBitrate) && rawBitrate > 0
    ? (rawBitrate > 10_000 ? Math.round(rawBitrate / 1000) : Math.round(rawBitrate))
    : null
  const rawSize = Number(payload.fileSize ?? payload.filesize ?? 0)
  const sizeBytes = Number.isFinite(rawSize) && rawSize > 0 ? Math.round(rawSize) : null
  const durationMs = durSec > 0 ? Math.round(durSec * 1000) : null

  return {
    ok: true,
    url: validUrl.href,
    format,
    qualityCode,
    bitrateKbps,
    durationMs,
    sizeBytes,
    fromFreePart: false
  }
}
