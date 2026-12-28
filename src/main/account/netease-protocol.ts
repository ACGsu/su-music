import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { NeteaseAccountInfo, NeteaseCollection } from '../../shared/account.ts'
import type { SourceCandidate } from '../../shared/music.ts'
import type { AudioQuality, NeteaseLevel } from '../../shared/audio-quality.ts'
import { checkedPublicUrl } from '../music/http.ts'
import { enrichNeteaseCandidates, parseNeteasePlaylistTracks, parseNeteaseUserlist } from '../music/gd.ts'
import { withoutAudioExtension } from '../../shared/track-name.ts'
import type { NeteasePlaylistSummary } from '../music/gd.ts'

// Independently implemented from the protocol description in the design document.
const EAPI_KEY = Buffer.from('e82ckenh8dichen8', 'utf8')
const SEP = '-36cd479b6b5-'
const ORIGIN = 'https://interface3.music.163.com'
export const NETEASE_ROUTES = {
  qr_key: '/api/login/qrcode/unikey', qr_check: '/api/login/qrcode/client/login',
  identity: '/api/nuser/account/get', vip: '/api/music-vip-membership/front/vip/info',
  song_url: '/api/song/enhance/player/url/v1', directory: '/api/user/playlist',
  playlist: '/api/v6/playlist/detail', songs: '/api/v3/song/detail', search: '/api/cloudsearch/pc'
} as const
export type NeteaseOperation = keyof typeof NETEASE_ROUTES
export type NeteaseFailureCode = 'CANCELLED' | 'TIMEOUT' | 'NETWORK_ERROR' | 'HTTP_ERROR' | 'RATE_LIMITED'
  | 'RESPONSE_INVALID' | 'RESPONSE_TOO_LARGE' | 'SESSION_INVALID' | 'RISK_BLOCKED' | 'NO_PERMISSION'
  | 'TRIAL_ONLY' | 'ENCRYPTED_OR_UNSUPPORTED' | 'URL_UNAVAILABLE' | 'ENDPOINT_DENIED'
export class NeteaseError extends Error {
  readonly code: NeteaseFailureCode
  readonly retryAt: number | null
  constructor(code: NeteaseFailureCode, retryAt: number | null = null) { super(code); this.code = code; this.retryAt = retryAt }
}
export interface NeteaseSession {
  schema: 1; uid: string; nickname: string | null; savedAt: string
  cookies: Record<string, string>; device: { os: string; appver: string; deviceId: string }
}
export interface NeteaseResponse { body: Record<string, unknown>; cookies: Record<string, string> }
export interface NeteaseTransport {
  call(operation: NeteaseOperation, session: NeteaseSession | null, params?: Record<string, unknown>, signal?: AbortSignal): Promise<NeteaseResponse>
}
export interface NeteaseSongMeta { songId: string; catalogDurationMs: number | null }
export interface NeteaseSongFailure { ok: false; code: NeteaseFailureCode; fatalForTrack: boolean; message: string }
export interface NeteaseSongSuccess {
  ok: true; url: string; format: 'MP3' | 'FLAC' | 'WAV'; bitrateKbps: number | null
  qualityCode: AudioQuality | null; durationMs: number | null; level: NeteaseLevel
}
export type NeteaseSongResult = NeteaseSongFailure | NeteaseSongSuccess
export interface NeteaseVipSummary {
  status: 'idle' | 'loading' | 'loaded' | 'error'; isVip: boolean; label: string | null
  expireAt: string | null; lastCheckedAt: string | null; message: string | null
}
export const emptyNeteaseVip = (): NeteaseVipSummary => ({ status: 'idle', isVip: false, label: null, expireAt: null, lastCheckedAt: null, message: null })
export const neteaseRecord = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim().slice(0, 2000) : null
export function neteaseId(value: unknown): string | null {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' ? value : ''
  return /^[1-9]\d{0,17}$/.test(id) ? id : null
}
const cookieNames = new Set(['MUSIC_U', 'MUSIC_A', '__csrf', 'NMTID', 'os', 'appver', 'deviceId', 'channel', 'versioncode'])
export function parseNeteaseCookies(headers: string[]): Record<string, string> {
  const result: Record<string, string> = {}
  for (const header of headers) {
    const first = header.split(';')[0] ?? '', index = first.indexOf('=')
    if (index < 1) continue
    const name = first.slice(0, index).trim(), value = first.slice(index + 1)
    if (cookieNames.has(name) && value.length <= 8192 && !/[\r\n;]/.test(value)) result[name] = value
  }
  return result
}
export function validNeteaseSession(input: unknown): input is NeteaseSession {
  const value = neteaseRecord(input), cookies = neteaseRecord(value?.cookies), device = neteaseRecord(value?.device)
  return Boolean(value?.schema === 1 && neteaseId(value.uid) && typeof value.uid === 'string'
    && (value.nickname === null || typeof value.nickname === 'string') && typeof value.savedAt === 'string'
    && cookies && typeof cookies.MUSIC_U === 'string' && cookies.MUSIC_U.length > 0 && cookies.MUSIC_U.length <= 8192
    && Object.entries(cookies).every(([key, val]) => cookieNames.has(key) && typeof val === 'string' && val.length <= 8192 && !/[\r\n;]/.test(val))
    && device && ['os', 'appver', 'deviceId'].every(key => typeof device[key] === 'string' && String(device[key]).length <= 128))
}
export function encryptNeteaseEapi(path: string, payload: Record<string, unknown>): string {
  if (!Object.values(NETEASE_ROUTES).includes(path as typeof NETEASE_ROUTES[NeteaseOperation])) throw new NeteaseError('ENDPOINT_DENIED')
  const json = JSON.stringify(payload), digest = createHash('md5').update('nobody' + path + 'use' + json + 'md5forencrypt').digest('hex')
  const cipher = createCipheriv('aes-128-ecb', EAPI_KEY, null)
  return Buffer.concat([cipher.update(path + SEP + json + SEP + digest, 'utf8'), cipher.final()]).toString('hex').toUpperCase()
}
export function decodeNeteaseResponse(bytes: Buffer): Record<string, unknown> {
  let body: Record<string, unknown> | null = null
  try { body = neteaseRecord(JSON.parse(bytes.toString('utf8'))) } catch {}
  if (!body) try {
    const decipher = createDecipheriv('aes-128-ecb', EAPI_KEY, null)
    body = neteaseRecord(JSON.parse(Buffer.concat([decipher.update(bytes), decipher.final()]).toString('utf8')))
  } catch {}
  if (!body) throw new NeteaseError('RESPONSE_INVALID')
  return body
}
export function newNeteaseDevice(): NeteaseSession['device'] { return { os: 'pc', appver: '3.0.18.203152', deviceId: randomBytes(16).toString('hex') } }
export function buildNeteaseRequest(operation: NeteaseOperation, session: NeteaseSession | null, params: Record<string, unknown> = {}, device = newNeteaseDevice()) {
  if (!Object.hasOwn(NETEASE_ROUTES, operation)) throw new NeteaseError('ENDPOINT_DENIED')
  const route = NETEASE_ROUTES[operation], currentDevice = session?.device ?? device
  const cookies = { ...currentDevice, ...(session?.cookies ?? {}) }
  const header = { ...cookies, requestId: `${Date.now()}_${randomBytes(3).toString('hex')}` }
  const payload = { ...params, header }
  const cookie = Object.entries(cookies).filter(([name, value]) => cookieNames.has(name) && typeof value === 'string' && !/[\r\n;]/.test(value)).map(([name, value]) => `${name}=${value}`).join('; ')
  return {
    url: ORIGIN + route.replace(/^\/api\//, '/eapi/'), method: 'POST' as const,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Mozilla/5.0 NeteaseMusic/3.0.18.203152', Cookie: cookie, Referer: 'https://music.163.com/' },
    body: new URLSearchParams({ params: encryptNeteaseEapi(route, payload) }).toString()
  }
}
interface Task {
  operation: NeteaseOperation; session: NeteaseSession | null; params: Record<string, unknown>; signal: AbortSignal
  external?: AbortSignal; settled: boolean; resolve: (response: NeteaseResponse) => void; reject: (error: unknown) => void; cleanup: () => void
}
const highPriority = new Set<NeteaseOperation>(['qr_key', 'qr_check', 'identity', 'vip', 'song_url', 'search'])
export class NeteaseHttpTransport implements NeteaseTransport {
  private highQueue: Task[] = []; private normalQueue: Task[] = []; private pumping = false; private lastAt = 0
  private readonly device = newNeteaseDevice()
  private readonly fetcher: typeof fetch
  private readonly intervalMs: number
  private readonly timeoutMs: number
  constructor(fetcher: typeof fetch = fetch, intervalMs = 650, timeoutMs = 12_000) { this.fetcher = fetcher; this.intervalMs = intervalMs; this.timeoutMs = timeoutMs }
  call(operation: NeteaseOperation, session: NeteaseSession | null, params: Record<string, unknown> = {}, external?: AbortSignal): Promise<NeteaseResponse> {
    if (!Object.hasOwn(NETEASE_ROUTES, operation)) return Promise.reject(new NeteaseError('ENDPOINT_DENIED'))
    const timeout = AbortSignal.timeout(this.timeoutMs), signal = external ? AbortSignal.any([external, timeout]) : timeout
    return new Promise((resolve, reject) => {
      const task: Task = { operation, session, params, signal, external, settled: false, resolve, reject, cleanup: () => signal.removeEventListener('abort', aborted) }
      const aborted = () => { if (!task.settled) { task.settled = true; task.cleanup(); reject(new NeteaseError(external?.aborted ? 'CANCELLED' : 'TIMEOUT')) } }
      if (signal.aborted) { aborted(); return }
      signal.addEventListener('abort', aborted, { once: true })
      ;(highPriority.has(operation) ? this.highQueue : this.normalQueue).push(task)
      void this.pump()
    })
  }
  private async pump(): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    try {
      while (this.highQueue.length || this.normalQueue.length) {
        const task = this.highQueue.shift() ?? this.normalQueue.shift()!
        if (task.settled) continue
        try {
          const wait = Math.max(0, this.intervalMs - (Date.now() - this.lastAt))
          if (wait) await delay(wait, undefined, { signal: task.signal })
          if (task.settled || task.signal.aborted) continue
          this.lastAt = Date.now()
          const response = await this.execute(task)
          if (!task.settled) { task.settled = true; task.cleanup(); task.resolve(response) }
        } catch (error) {
          if (!task.settled) { task.settled = true; task.cleanup(); task.reject(error instanceof NeteaseError ? error : new NeteaseError(task.external?.aborted ? 'CANCELLED' : task.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR')) }
        }
      }
    } finally { this.pumping = false }
  }
  private async execute(task: Task): Promise<NeteaseResponse> {
    const req = buildNeteaseRequest(task.operation, task.session, task.params, this.device)
    // Credential-bearing calls never follow redirects or accept renderer supplied hosts.
    const url = checkedPublicUrl(req.url, 'netease')
    if (url.origin !== ORIGIN) throw new NeteaseError('ENDPOINT_DENIED')
    const response = await this.fetcher(url, { ...req, signal: task.signal, credentials: 'omit', redirect: 'manual' })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 429) throw new NeteaseError('RATE_LIMITED', Date.now() + Math.max(1, Number(response.headers.get('retry-after')) || 60) * 1000)
      if (response.status === 401) throw new NeteaseError('SESSION_INVALID')
      throw new NeteaseError('HTTP_ERROR')
    }
    const chunks: Uint8Array[] = []; let size = 0
    if (response.body) for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > 32 * 1024 * 1024) { await response.body.cancel().catch(() => {}); throw new NeteaseError('RESPONSE_TOO_LARGE') }
      chunks.push(chunk)
    }
    const body = decodeNeteaseResponse(Buffer.concat(chunks))
    return { body, cookies: parseNeteaseCookies(response.headers.getSetCookie?.() ?? []) }
  }
}
export function assertNeteaseSuccess(body: Record<string, unknown>): void {
  if (Number(body.code) === 301) throw new NeteaseError('SESSION_INVALID')
  if ([405, 406, 460, 461, 503].includes(Number(body.code))) throw new NeteaseError('RISK_BLOCKED')
  if (Number(body.code) !== 200) throw new NeteaseError('RESPONSE_INVALID')
}
export function parseNeteaseIdentity(body: Record<string, unknown>, expectedUid?: string): NeteaseAccountInfo {
  assertNeteaseSuccess(body)
  const uid = neteaseId(neteaseRecord(body.account)?.id)
  if (!uid || expectedUid && expectedUid !== uid) throw new NeteaseError('SESSION_INVALID')
  return { uid, nickname: text(neteaseRecord(body.profile)?.nickname) }
}
export function parseNeteaseQrKey(body: Record<string, unknown>): string {
  assertNeteaseSuccess(body)
  const key = text(neteaseRecord(body.data)?.unikey ?? body.unikey)
  if (!key || key.length > 512 || /[\u0000-\u0020]/.test(key)) throw new NeteaseError('RESPONSE_INVALID')
  return key
}
export function parseNeteaseQrStatus(body: Record<string, unknown>): 800 | 801 | 802 | 803 {
  const code = Number(body.code)
  if (![800, 801, 802, 803].includes(code)) throw new NeteaseError('RESPONSE_INVALID')
  return code as 800 | 801 | 802 | 803
}
export function parseNeteaseVip(body: Record<string, unknown>, now = Date.now()): NeteaseVipSummary {
  assertNeteaseSuccess(body)
  const data = neteaseRecord(body.data)
  if (!data) throw new NeteaseError('RESPONSE_INVALID')
  const products = ['musicPackage', 'associator', 'redplus', 'redVipAnnualCount'].map(name => neteaseRecord(data[name])).filter((row): row is Record<string, unknown> => Boolean(row))
  const active = products.filter(row => Number(row.expireTime ?? 0) > now && Number(row.vipCode ?? row.vipLevel ?? 1) > 0)
  const expiry = Math.max(0, ...active.map(row => Number(row.expireTime) || 0))
  return { status: 'loaded', isVip: active.length > 0, label: active.length ? '黑胶 VIP' : null, expireAt: expiry > 0 ? new Date(expiry).toISOString() : null, lastCheckedAt: new Date(now).toISOString(), message: null }
}
export function parseNeteaseSongUrl(input: unknown, meta: NeteaseSongMeta, level: NeteaseLevel): NeteaseSongResult {
  const body = neteaseRecord(input), fail = (code: NeteaseFailureCode, fatalForTrack = true): NeteaseSongFailure => ({ ok: false, code, fatalForTrack, message: code })
  if (!body) return fail('RESPONSE_INVALID', false)
  if (Number(body.code) === 301) return fail('SESSION_INVALID')
  if ([405, 406, 460, 461, 503].includes(Number(body.code))) return fail('RISK_BLOCKED')
  if (Number(body.code) !== 200 || !Array.isArray(body.data)) return fail('RESPONSE_INVALID', false)
  const row = body.data.map(neteaseRecord).find(item => item && neteaseId(item.id) === meta.songId)
  if (!row) return fail('RESPONSE_INVALID', false)
  if (Number(row.code) === 301) return fail('SESSION_INVALID')
  if (row.url === null || Number(row.code) < 0) return fail('NO_PERMISSION')
  if (!text(row.url)) return fail('URL_UNAVAILABLE', false)
  const durationMs = typeof row.time === 'number' && Number.isFinite(row.time) && row.time > 0 ? row.time : null
  if (row.freeTrialInfo != null || durationMs !== null && durationMs <= 65_000 && meta.catalogDurationMs !== null && meta.catalogDurationMs > 90_000) return fail('TRIAL_ONLY')
  const format = String(row.type ?? '').toUpperCase()
  if (!['MP3', 'FLAC', 'WAV'].includes(format)) return fail('ENCRYPTED_OR_UNSUPPORTED')
  let url: string
  try { url = checkedPublicUrl(String(row.url), 'audio').href } catch { return fail('URL_UNAVAILABLE', false) }
  const bitrateKbps = typeof row.br === 'number' && row.br > 0 ? row.br / 1000 : null
  const actualLevel: NeteaseLevel = ['standard', 'higher', 'exhigh', 'lossless', 'hires'].includes(String(row.level)) ? row.level as NeteaseLevel : level
  const qualityCode: AudioQuality | null = format === 'FLAC' ? row.level === 'hires' ? 999 : 740 : bitrateKbps ? bitrateKbps >= 320 ? 320 : bitrateKbps >= 192 ? 192 : bitrateKbps >= 128 ? 128 : null : null
  return { ok: true, url, format: format as NeteaseSongSuccess['format'], bitrateKbps, qualityCode, durationMs, level: actualLevel }
}
export function parseNeteaseSearch(body: Record<string, unknown>): { candidates: SourceCandidate[]; total: number } {
  assertNeteaseSuccess(body)
  const result = neteaseRecord(body.result)
  if (!result) throw new NeteaseError('RESPONSE_INVALID')
  const songs = Array.isArray(result.songs) ? result.songs : Number(result.songCount) === 0 ? [] : null
  if (!songs) throw new NeteaseError('RESPONSE_INVALID')
  const seeds: SourceCandidate[] = songs.flatMap(raw => {
    const song = neteaseRecord(raw), id = neteaseId(song?.id), title = text(song?.name)
    const artists = Array.isArray(song?.ar ?? song?.artists) ? (song!.ar ?? song!.artists) as unknown[] : []
    const artistNames = artists.map(item => text(neteaseRecord(item)?.name)).filter((name): name is string => Boolean(name))
    return id && title ? [{ providerId: 'gd' as const, sourceId: 'netease' as const, trackId: id, title: withoutAudioExtension(title), artists: artistNames, album: null, aliases: [], durationMs: null, metadataComplete: false }] : []
  })
  return { candidates: enrichNeteaseCandidates(seeds, { code: 200, songs }), total: Math.max(seeds.length, Number(result.songCount) || 0) }
}
export async function readNeteaseDirectory(transport: NeteaseTransport, session: NeteaseSession, signal?: AbortSignal): Promise<{ owner: NeteaseAccountInfo; playlists: NeteasePlaylistSummary[] }> {
  const playlists: NeteasePlaylistSummary[] = [], seen = new Set<string>()
  for (let offset = 0; offset <= 100_000; offset += 1000) {
    const { body } = await transport.call('directory', session, { uid: session.uid, limit: 1000, offset, includeVideo: false }, signal)
    assertNeteaseSuccess(body)
    const page = parseNeteaseUserlist(body, session.uid)
    if(body.more!==undefined&&![true,false,0,1].includes(body.more as boolean|number))throw new NeteaseError('RESPONSE_INVALID')
    if(body.more===undefined&&page.playlists.length>=1000)throw new NeteaseError('RESPONSE_INVALID')
    for (const playlist of page.playlists) { if (seen.has(playlist.id)) throw new NeteaseError('RESPONSE_INVALID'); seen.add(playlist.id); playlists.push(playlist) }
    if (body.more !== true && body.more !== 1) return { owner: { uid: session.uid, nickname: session.nickname }, playlists }
    if (!page.playlists.length) throw new NeteaseError('RESPONSE_INVALID')
  }
  throw new NeteaseError('RESPONSE_TOO_LARGE')
}
export async function readNeteasePlaylist(transport: NeteaseTransport, session: NeteaseSession, id: string, signal?: AbortSignal): Promise<NeteaseCollection['tracks']> {
  if (!neteaseId(id)) throw new NeteaseError('RESPONSE_INVALID')
  const { body } = await transport.call('playlist', session, { id, n: 100000, s: 0 }, signal)
  assertNeteaseSuccess(body)
  const playlist = neteaseRecord(body.playlist)
  if (!playlist || !Array.isArray(playlist.trackIds)) throw new NeteaseError('RESPONSE_INVALID')
  const ids = playlist.trackIds.map(item => neteaseId(neteaseRecord(item)?.id))
  if (ids.some(id => !id)) throw new NeteaseError('RESPONSE_INVALID')
  const found = new Map(parseNeteasePlaylistTracks(body).map(track => [track.songId, track]))
  const missing = [...new Set(ids.filter((id): id is string => Boolean(id && !found.has(id))))]
  for (let offset = 0; offset < missing.length; offset += 200) {
    const chunk = missing.slice(offset, offset + 200)
    const response = await transport.call('songs', session, { c: '['+chunk.map(id=>'{"id":'+id+'}').join(',')+']', ids: '['+chunk.join(',')+']' }, signal)
    assertNeteaseSuccess(response.body)
    for (const track of parseNeteasePlaylistTracks(response.body)) found.set(track.songId, track)
  }
  // Preserve playlist ordering and repeated song positions; removed songs may be omitted.
  return ids.flatMap(id => { const track = id ? found.get(id) : null; return track ? [{ ...track }] : [] }).map((track, index) => ({ ...track, position: index + 1 }))
}
