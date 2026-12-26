import type { AccountInfo, AccountState, Device, KugouAccountState, KugouPlatform, KugouSession, KugouVipProduct, KugouVipState, NeteaseAccountInfo, NeteaseAccountState } from '../../shared/account.ts'
import type { MusicDatabase } from '../database.ts'
import type { CredentialVault } from '../vault.ts'
import { AccountError, beijingDateString, isKugouPlatform, newKugouDevice, parseAccountIdentity, parseKugouSongUrl, parseKugouVipInfo, parseYouthDayVipResult, record, sessionValid } from './protocol.ts'
import type { KugouAudioMeta, KugouSongUrlResult, KugouTransport } from './protocol.ts'
import type { KugouQualityStep } from '../../shared/audio-quality.ts'
import { readKugouLibrary } from './library.ts'
import { qrImage } from './qr.ts'
import { GdNeteaseAdapter, type NeteasePlaylistSummary } from '../music/gd.ts'
import { SourceError } from '../music/errors.ts'

const MESSAGES: Record<string, string> = {
  ACCOUNT_TIMEOUT: '酷狗请求超时，已保留本地曲库。',
  ACCOUNT_NETWORK_ERROR: '暂时无法连接酷狗，已保留本地曲库。',
  SESSION_INVALID: '登录状态已失效，请重新扫码。',
  ACCOUNT_IDENTITY_MISMATCH: '返回账号与登录账号不一致，请重新扫码。',
  UNKNOWN_LIST_CLASSIFICATION: '发现待核对的歌单分类，本次未更新曲库。',
  DIRECTORY_CHANGED: '同步期间歌单发生变化，请再次刷新。',
  TRACKS_CHANGED: '同步期间曲目发生变化，请再次刷新。',
  DIRECTORY_DUPLICATE: '歌单目录存在重复项，本次未更新曲库。',
  DIRECTORY_TRACK_COUNT_MISMATCH: '歌单曲目数量不一致，本次未更新曲库。',
  INCOMPLETE_ACCOUNT_LIBRARY: '歌单资料未完整读全，本次未更新曲库。',
  EMPTY_ACCOUNT_LIBRARY: '歌单列表为空或未能读出，已保留本地曲库。',
  ADDITIONAL_VERIFICATION_REQUIRED: '酷狗要求额外验证，请在官方客户端检查账号后重试。',
  CREDENTIAL_PROTECTION_UNAVAILABLE: 'Windows 凭据保护暂不可用，无法保存登录。',
  ACCOUNT_CANCELLED: '操作已取消，已保留本地曲库。',
  ACCOUNT_ALREADY_CONNECTED: '当前账号已处于连接状态。',
  ACCOUNT_REQUIRED: '请先连接账号。',
  VIP_RESPONSE_INVALID: '未能解析 VIP 状态，请稍后重试。',
  INVALID_REQUEST: '请求参数无效。',
  INVALID_UID: '网易云 UID 格式不正确，请输入 1–18 位数字。',
  SOURCE_RATE_LIMITED: '请求频繁，受到服务限制，请稍后刷新继续。',
  SOURCE_TIMEOUT: '音源资源服务请求超时，已保留本地曲库。',
  SOURCE_NETWORK_ERROR: '无法连接音源资源服务，已保留本地曲库。',
  SOURCE_HTTP_ERROR: '音源资源服务暂时未能完成请求，已保留本地曲库。',
  SOURCE_BODY_TOO_LARGE: '音源资源服务返回资料超过上限，已保留本地曲库。',
  SOURCE_RESPONSE_INVALID: '音源资源服务响应未能正确解析，已保留本地曲库。'
}

export function accountMessage(error: unknown): string | null {
  if (error instanceof AccountError) return MESSAGES[error.code] ?? '账号资料未能读全，本次未更新曲库。'
  if (error instanceof SourceError) return MESSAGES[error.code] ?? '音源服务未能读全资料，本次未更新曲库。'
  return null
}

const emptyKugouSync = (): KugouAccountState['sync'] => ({
  phase: 'idle', trigger: null, completedCollections: 0, totalCollections: 0,
  rawDirectoryCount: null, positionCount: null, lastSuccessAt: null, error: null,
  unknownClassifications: 0, added: 0, removed: 0
})

const emptyNeteaseSync = (): NeteaseAccountState['sync'] => ({
  phase: 'idle', trigger: null, completedCollections: 0, totalCollections: 0,
  positionCount: null, lastSuccessAt: null, error: null, added: 0, removed: 0
})

function neteaseDirSignature(playlists: NeteasePlaylistSummary[]): string {
  return JSON.stringify(playlists.map(p => [p.id, p.name, p.trackCount, p.updateTime, p.kind]))
}

const VIP_SETTING_PREFIX = 'kugou-vip-status:'

function sanitizeCachedVip(raw: unknown, expectedPlatform: KugouPlatform, today: string): KugouVipState | null {
  const obj = record(raw)
  if (!obj || !isKugouPlatform(obj.platform) || obj.platform !== expectedPlatform) return null
  const lastClaimAttemptDay = typeof obj.lastClaimAttemptDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.lastClaimAttemptDay)
    ? obj.lastClaimAttemptDay
    : null
  const lastCheckedAt = typeof obj.lastCheckedAt === 'string' ? obj.lastCheckedAt.slice(0, 64) : null
  const checkedToday = !!lastCheckedAt && beijingDateString(Date.parse(lastCheckedAt) || 0) === today
  const sameAttemptDay = lastClaimAttemptDay === today
  const claimedToday = checkedToday && typeof obj.claimedToday === 'boolean' ? obj.claimedToday : null
  const claimPhase = sameAttemptDay && (obj.claimPhase === 'claimed' || obj.claimPhase === 'already_claimed' || obj.claimPhase === 'not_eligible' || obj.claimPhase === 'risk_blocked' || obj.claimPhase === 'ambiguous')
    ? obj.claimPhase
    : claimedToday === true
      ? 'already_claimed'
      : 'idle'
  const products: KugouVipProduct[] = []
  if (Array.isArray(obj.products)) {
    for (const item of obj.products.slice(0, 8)) {
      const p = record(item)
      if (!p || typeof p.productType !== 'string') continue
      products.push({
        productType: p.productType.slice(0, 32),
        isPaidVip: p.isPaidVip === true,
        beginTime: typeof p.beginTime === 'string' ? p.beginTime.slice(0, 64) : null,
        endTime: typeof p.endTime === 'string' ? p.endTime.slice(0, 64) : null
      })
    }
  }
  return {
    platform: expectedPlatform,
    status: obj.status === 'loaded' || obj.status === 'unsupported' || obj.status === 'error' ? obj.status : 'idle',
    isVip: obj.isVip === true,
    vipTypeLabel: typeof obj.vipTypeLabel === 'string' ? obj.vipTypeLabel.slice(0, 64) : null,
    expireAt: typeof obj.expireAt === 'string' ? obj.expireAt.slice(0, 64) : null,
    claimedToday,
    claimPhase,
    lastCheckedAt,
    lastClaimAttemptDay: sameAttemptDay ? lastClaimAttemptDay : null,
    message: typeof obj.message === 'string' ? obj.message.slice(0, 200) : null,
    ...(products.length ? { products } : {})
  }
}

function emptyVipState(platform: KugouPlatform): KugouVipState {
  return {
    platform,
    status: 'idle',
    isVip: false,
    vipTypeLabel: null,
    expireAt: null,
    claimedToday: null,
    claimPhase: 'idle',
    lastCheckedAt: null,
    lastClaimAttemptDay: null,
    message: null
  }
}

export class AccountController {
  private db: MusicDatabase
  private vault: CredentialVault
  private transport: KugouTransport
  private notify: () => void
  private adapter: GdNeteaseAdapter | null
  private device: Device
  private session: KugouSession | null = null
  private generation = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private loginAbort: AbortController | null = null
  private syncAbort: AbortController | null = null
  private syncJob: Promise<void> | null = null
  private authJob: Promise<void> | null = null
  private vipJob: Promise<void> | null = null
  private cookieSaveTail: Promise<void> = Promise.resolve()
  private neteaseSyncAbort: AbortController | null = null
  private neteaseSyncJob: Promise<void> | null = null
  private stopped = false
  private options: { pollMs: number; ttlMs: number; firstPollMs: number }
  private state: {
    activeProvider: 'kugou' | 'netease' | 'local'
    kugou: KugouAccountState
    netease: NeteaseAccountState
  }

  constructor(
    db: MusicDatabase,
    vault: CredentialVault,
    transport: KugouTransport,
    notify: () => void,
    options: { pollMs?: number; ttlMs?: number; firstPollMs?: number } = {},
    adapter: GdNeteaseAdapter | null = null
  ) {
    this.db = db; this.vault = vault; this.transport = transport; this.notify = notify; this.adapter = adapter
    this.device = db.getSetting<Device>('kugou-device', newKugouDevice())
    this.db.setSetting('kugou-device', this.device)
    this.transport.setCookieUpdateHandler?.((context, changes) => this.persistCookieUpdate(context, changes))
    const cachedKg = db.getSetting<AccountInfo | null>('cached-kugou-account', null)
    const lastKg = db.getSetting<string | null>('last-sync-at', null)
    const cachedNe = db.getSetting<NeteaseAccountInfo | null>('cached-netease-account', null)
    const neConnected = db.getSetting<boolean>('netease-connected', false)
    const lastNe = cachedNe ? db.getSetting<string | null>('last-sync:ne:' + cachedNe.uid, null) : null
    const provider = db.activeAccountProvider()

    this.state = {
      activeProvider: provider,
      kugou: {
        phase: 'logged_out',
        platform: null,
        pendingPlatform: null,
        account: null,
        cachedAccount: cachedKg,
        hasStoredSession: false,
        qrImage: null,
        qrDeadline: null,
        qrPolling: false,
        qrChecks: 0,
        message: null,
        vip: null,
        sync: { ...emptyKugouSync(), lastSuccessAt: lastKg }
      },
      netease: {
        connected: neConnected,
        account: neConnected ? cachedNe : null,
        cachedAccount: cachedNe,
        sync: { ...emptyNeteaseSync(), lastSuccessAt: lastNe },
        message: null
      }
    }
    this.options = { pollMs: options.pollMs ?? 2500, ttlMs: options.ttlMs ?? 240000, firstPollMs: options.firstPollMs ?? 1000 }
  }

  private loadCachedVip(userid: string, platform: KugouPlatform): KugouVipState {
    const raw = this.db.getSetting<unknown>(VIP_SETTING_PREFIX + userid, null)
    return sanitizeCachedVip(raw, platform, beijingDateString()) ?? emptyVipState(platform)
  }

  private saveVipState(userid: string, vip: KugouVipState): void {
    const summary: KugouVipState = {
      platform: vip.platform,
      status: vip.status,
      isVip: vip.isVip,
      vipTypeLabel: vip.vipTypeLabel,
      expireAt: vip.expireAt,
      claimedToday: vip.claimedToday,
      claimPhase: vip.claimPhase,
      lastCheckedAt: vip.lastCheckedAt,
      lastClaimAttemptDay: vip.lastClaimAttemptDay,
      message: vip.message,
      ...(vip.products ? { products: vip.products.map(p => ({ productType: p.productType, isPaidVip: p.isPaidVip, beginTime: p.beginTime, endTime: p.endTime })) } : {})
    }
    this.db.setSetting(VIP_SETTING_PREFIX + userid, summary)
  }

  private persistCookieUpdate(context: KugouSession | Device, changes: { dfid?: string; t1?: string }): Promise<void> {
    if (this.stopped) return Promise.resolve()
    const capturedSession = this.session
    const task = this.cookieSaveTail.then(async () => {
      if (this.stopped) return
      if (context === this.device) {
        this.db.setSetting('kugou-device', { ...this.device })
        return
      }
      if (capturedSession && context === capturedSession && this.session === capturedSession) {
        if (changes.dfid !== undefined) {
          this.device = { ...this.device, dfid: changes.dfid }
          this.db.setSetting('kugou-device', { ...this.device })
        }
        if (this.vault.available()) {
          try { await this.vault.save(capturedSession) } catch {}
        }
      }
    })
    this.cookieSaveTail = task.then(() => {}, () => {})
    return task
  }

  setAdapter(adapter: GdNeteaseAdapter): void {
    this.adapter = adapter
  }

  hasKugouSession(): boolean {
    return Boolean(this.session && this.state.kugou.phase === 'authenticated')
  }

  kugouPlatform(): KugouPlatform | null {
    return this.session && this.state.kugou.phase === 'authenticated' ? this.session.platform : null
  }

  async resolveKugouAudio(meta: KugouAudioMeta, kugouParam: '128' | '320' | 'flac', signal?: AbortSignal): Promise<KugouSongUrlResult> {
    const captured = this.session
    if (!captured || this.state.kugou.phase !== 'authenticated') {
      return { ok: false, code: 'SESSION_INVALID', fatalForTrack: true, message: accountMessage(new AccountError('ACCOUNT_REQUIRED')) }
    }
    const step: KugouQualityStep = kugouParam === 'flac'
      ? { quality: 740, kugouParam: 'flac', cacheQuality: 740 }
      : kugouParam === '320'
        ? { quality: 320, kugouParam: '320', cacheQuality: 320 }
        : { quality: 128, kugouParam: '128', cacheQuality: 128 }
    try {
      const body = await this.transport.call('song_url', captured, {
        hash: meta.hash,
        quality: kugouParam,
        ...(meta.albumId ? { album_id: meta.albumId } : {}),
        ...(meta.albumAudioId ? { album_audio_id: meta.albumAudioId } : {})
      }, signal)
      const result = parseKugouSongUrl(body, meta, step)
      if (!result.ok && result.code === 'SESSION_INVALID' && this.session === captured && !this.stopped) {
        this.state.kugou.phase = 'session_invalid'
        this.state.kugou.account = null
        this.state.kugou.message = accountMessage(new AccountError('SESSION_INVALID'))
        this.changed()
      }
      return result
    } catch (error) {
      const code = error instanceof AccountError ? error.code : 'ACCOUNT_NETWORK_ERROR'
      if (code === 'ADDITIONAL_VERIFICATION_REQUIRED') {
        return { ok: false, code: 'RISK_BLOCKED', fatalForTrack: true, message: accountMessage(error) }
      }
      if (code === 'ACCOUNT_CANCELLED') {
        return { ok: false, code: 'CANCELLED', fatalForTrack: true, message: accountMessage(error) }
      }
      if (code === 'ACCOUNT_TIMEOUT') {
        return { ok: false, code: 'TIMEOUT', fatalForTrack: false, message: accountMessage(error) }
      }
      return { ok: false, code: 'NETWORK_ERROR', fatalForTrack: false, message: accountMessage(error) }
    }
  }

  snapshot(): AccountState {
    const kugouSnapshot = structuredClone(this.state.kugou)
    const neteaseSnapshot = structuredClone(this.state.netease)
    return {
      activeProvider: this.state.activeProvider,
      kugou: kugouSnapshot,
      netease: neteaseSnapshot,
      ...kugouSnapshot
    }
  }

  private changed(): void {
    if (!this.stopped) this.notify()
  }

  private stopQr(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.state.kugou.qrImage = null
    this.state.kugou.qrDeadline = null
    this.state.kugou.qrPolling = false
  }

  async restore(): Promise<void> {
    const generation = ++this.generation
    try {
      const loaded = await this.vault.read<unknown>()
      if (generation !== this.generation || this.stopped) return
      if (!loaded) {
        this.state.kugou.phase = 'logged_out'
        this.changed()
        if (this.state.activeProvider === 'netease' && this.state.netease.connected) {
          void this.syncNetease('startup').catch(() => {})
        }
      } else if (!sessionValid(loaded)) {
        throw new AccountError('SESSION_INVALID')
      } else {
        this.session = loaded
        this.device = loaded.device
        this.state.kugou.platform = loaded.platform
        this.state.kugou.pendingPlatform = null
        this.state.kugou.vip = this.loadCachedVip(loaded.userid, loaded.platform)
        this.state.kugou.hasStoredSession = true
        this.state.kugou.phase = 'stored_session'
        this.changed()
        const controller = new AbortController()
        this.loginAbort = controller
        const account = parseAccountIdentity(await this.transport.call('identity', loaded, {}, controller.signal), loaded.userid)
        if (generation !== this.generation || this.stopped) return
        this.state.kugou.account = account
        this.state.kugou.cachedAccount = account
        this.state.kugou.phase = 'authenticated'
        this.state.kugou.message = null
        if (this.state.activeProvider === 'kugou') {
          this.db.selectAccount(account)
          this.changed()
          void this.sync('startup').catch(() => {})
        } else {
          this.db.setSetting('cached-kugou-account', account)
          this.changed()
        }
        void this.refreshKugouVip().catch(() => {})
        if (this.state.activeProvider === 'netease' && this.state.netease.connected) {
          void this.syncNetease('startup').catch(() => {})
        }
      }
    } catch (error) {
      if (generation !== this.generation || this.stopped) return
      this.state.kugou.phase = error instanceof AccountError && error.code === 'SESSION_INVALID' ? 'session_invalid' : 'error'
      this.state.kugou.message = accountMessage(error) ?? '本机登录资料暂时无法读取，请重试。'
      this.changed()
      if (this.state.activeProvider === 'netease' && this.state.netease.connected) {
        void this.syncNetease('startup').catch(() => {})
      }
    }
  }

  async startLogin(targetPlatform: KugouPlatform = 'standard'): Promise<void> {
    if (!isKugouPlatform(targetPlatform)) throw new AccountError('INVALID_REQUEST')
    const isAuthenticated = this.state.kugou.phase === 'authenticated'
    if (this.state.kugou.phase === 'verifying') throw new AccountError('ACCOUNT_ALREADY_CONNECTED')
    if (isAuthenticated && this.session?.platform === targetPlatform) throw new AccountError('ACCOUNT_ALREADY_CONNECTED')
    const switching = isAuthenticated && this.session !== null && this.session.platform !== targetPlatform
    if (switching && this.state.kugou.qrPolling && this.state.kugou.pendingPlatform === targetPlatform) return
    if (!switching && (this.state.kugou.phase === 'creating_qr' || this.state.kugou.qrPolling)) return

    const generation = ++this.generation
    this.stopQr()
    this.loginAbort?.abort()
    const controller = new AbortController()
    this.loginAbort = controller
    const loginDevice: Device = switching ? { ...this.device } : this.device
    this.state.kugou.pendingPlatform = targetPlatform
    this.state.kugou.qrChecks = 0
    if (!switching) {
      this.state.kugou.phase = 'creating_qr'
      this.state.kugou.message = null
    } else {
      this.state.kugou.message = targetPlatform === 'concept' ? '正在生成酷狗概念版切换二维码。' : '正在生成酷狗标准版切换二维码。'
    }
    this.changed()
    try {
      if (!this.vault.available()) throw new AccountError('CREDENTIAL_PROTECTION_UNAVAILABLE')
      const response = await this.transport.call('qr_key', loginDevice, { platform: targetPlatform }, controller.signal)
      const data = record(response.data), key = data?.qrcode
      if (typeof key !== 'string' || !key || key.length > 512 || response.status !== 1) throw new AccountError('QR_RESPONSE_INVALID')
      if (generation !== this.generation || this.stopped) return
      this.state.kugou.qrImage = qrImage(key)
      this.state.kugou.qrDeadline = Date.now() + this.options.ttlMs
      this.state.kugou.qrPolling = true
      if (!switching) this.state.kugou.phase = 'waiting_scan'
      this.changed()
      this.timer = setTimeout(() => { void this.poll(key, generation, 0, targetPlatform, loginDevice, switching) }, this.options.firstPollMs)
    } catch (error) {
      if (generation !== this.generation || this.stopped) return
      this.stopQr()
      this.state.kugou.pendingPlatform = null
      if (!switching) this.state.kugou.phase = 'error'
      this.state.kugou.message = accountMessage(error) ?? '二维码暂时无法生成，请重试。'
      this.changed()
    }
  }

  private async poll(key: string, generation: number, errors: number, targetPlatform: KugouPlatform, loginDevice: Device, switching: boolean): Promise<void> {
    if (generation !== this.generation || !this.state.kugou.qrPolling || this.stopped) return
    if (Date.now() >= (this.state.kugou.qrDeadline ?? 0)) {
      this.stopQr()
      this.state.kugou.pendingPlatform = null
      if (switching) {
        this.state.kugou.message = '切换二维码已过期，已保留当前账号连接。'
      } else {
        this.state.kugou.phase = 'local_deadline'
        this.state.kugou.message = '等待时间已到，请重新生成二维码。'
      }
      this.changed()
      return
    }
    let verifyingCandidate = false
    try {
      this.state.kugou.qrChecks++
      const response = await this.transport.call('qr_check', loginDevice, { key, platform: targetPlatform }, this.loginAbort?.signal)
      const data = record(response.data), status = Number(data?.status)
      if (generation !== this.generation || !this.state.kugou.qrPolling || this.stopped) return
      if (status === 0) {
        this.stopQr()
        this.state.kugou.pendingPlatform = null
        if (switching) {
          this.state.kugou.message = '切换二维码已失效，已保留当前账号连接。'
        } else {
          this.state.kugou.phase = 'invalidated'
          this.state.kugou.message = '二维码已失效：可能过期或手机已取消确认，请重新生成。'
        }
        this.changed()
        return
      }
      if (status === 1 || status === 2) {
        if (switching) {
          this.state.kugou.message = status === 1 ? '请使用手机酷狗扫码以切换版本。' : '请在手机上确认切换登录。'
        } else {
          this.state.kugou.phase = status === 1 ? 'waiting_scan' : 'waiting_confirm'
          this.state.kugou.message = null
        }
        errors = 0
        this.changed()
      } else if (status === 4) {
        const token = data?.token, userid = String(data?.userid ?? '')
        if (typeof token !== 'string' || !token || !Number.isSafeInteger(Number(userid)) || !/^[1-9]\d{0,15}$/.test(userid)) throw new AccountError('QR_RESPONSE_INVALID')
        this.stopQr()
        verifyingCandidate = true
        if (!switching) this.state.kugou.phase = 'verifying'
        else this.state.kugou.message = '正在验证新版本登录状态…'
        this.changed()
        const candidateSession: KugouSession = { schema: 1, platform: targetPlatform, savedAt: new Date().toISOString(), device: loginDevice, userid, token }
        this.authJob = (async () => {
          const account = parseAccountIdentity(await this.transport.call('identity', candidateSession, {}, this.loginAbort?.signal), userid)
          if (generation !== this.generation || this.stopped) return
          if (switching) this.cancelSync()
          await this.vault.save(candidateSession)
          if (generation !== this.generation || this.stopped) return
          this.session = candidateSession
          this.device = loginDevice
          this.db.setSetting('kugou-device', { ...this.device })
          this.state.kugou.pendingPlatform = null
          this.state.kugou.platform = targetPlatform
          this.state.kugou.hasStoredSession = true
          this.state.kugou.phase = 'authenticated'
          this.state.kugou.account = account
          this.state.kugou.cachedAccount = account
          this.state.kugou.message = null
          this.state.kugou.vip = this.loadCachedVip(account.id, targetPlatform)
          this.state.activeProvider = 'kugou'
          this.db.selectAccount(account)
          this.changed()
          void this.refreshKugouVip().catch(() => {})
          void this.sync('login')
        })()
        await this.authJob
        this.authJob = null
        return
      } else {
        throw new AccountError('QR_RESPONSE_INVALID')
      }
    } catch (error) {
      if (generation !== this.generation || this.stopped) return
      errors++
      if (errors >= 3 || error instanceof AccountError && error.code === 'ADDITIONAL_VERIFICATION_REQUIRED' || verifyingCandidate || (!switching && this.state.kugou.phase === 'verifying')) {
        this.stopQr()
        this.state.kugou.pendingPlatform = null
        if (switching) {
          this.state.kugou.message = accountMessage(error) ?? '切换登录失败，已保留当前账号连接。'
        } else {
          this.state.kugou.phase = 'error'
          this.state.kugou.message = accountMessage(error) ?? '二维码状态未能确认，请重新生成。'
        }
        this.changed()
        return
      }
    } finally {
      if (verifyingCandidate) this.authJob = null
    }
    if (generation === this.generation && this.state.kugou.qrPolling) {
      this.timer = setTimeout(() => { void this.poll(key, generation, errors, targetPlatform, loginDevice, switching) }, this.options.pollMs)
    }
  }

  cancelLogin(): void {
    if (this.state.kugou.phase === 'verifying') return
    if (this.state.kugou.phase === 'authenticated') {
      if (!this.state.kugou.pendingPlatform && !this.state.kugou.qrPolling) return
      this.generation++
      this.loginAbort?.abort()
      this.stopQr()
      this.state.kugou.pendingPlatform = null
      this.state.kugou.message = '已取消切换登录，已保留当前账号连接。'
      this.changed()
      return
    }
    this.generation++
    this.loginAbort?.abort()
    this.stopQr()
    this.state.kugou.pendingPlatform = null
    this.state.kugou.phase = 'cancelled'
    this.state.kugou.message = '本机扫码已取消。'
    this.changed()
  }

  private mergeVipAfterRefresh(previous: KugouVipState | null, next: KugouVipState, today: string): KugouVipState {
    if (!previous || previous.platform !== next.platform) return next
    const sameAttemptDay = previous.lastClaimAttemptDay === today
    let claimPhase = next.claimPhase
    let message = next.message
    if (next.claimedToday === true && sameAttemptDay && previous.claimPhase === 'claimed') {
      claimPhase = 'claimed'
      message = previous.message
    } else if (sameAttemptDay && previous.claimPhase === 'risk_blocked') {
      claimPhase = 'risk_blocked'
      message = previous.message
    } else if (next.claimedToday !== true && sameAttemptDay && previous.claimPhase === 'ambiguous') {
      claimPhase = 'ambiguous'
      message = previous.message
    }
    return {
      ...next,
      claimPhase,
      lastClaimAttemptDay: sameAttemptDay ? previous.lastClaimAttemptDay : null,
      message
    }
  }

  refreshKugouVip(): Promise<void> {
    if (this.vipJob) return this.vipJob
    if (!this.session || this.state.kugou.phase !== 'authenticated') return Promise.reject(new AccountError('ACCOUNT_REQUIRED'))
    const captured = this.session
    const today = beijingDateString()
    const previous = this.state.kugou.vip?.platform === captured.platform ? this.state.kugou.vip : this.loadCachedVip(captured.userid, captured.platform)
    this.state.kugou.vip = { ...previous, platform: captured.platform, status: 'loading' }
    this.changed()

    this.vipJob = (async () => {
      try {
        const body = await this.transport.call('vip_info', captured, {})
        if (this.session !== captured || this.stopped) return
        const parsed = parseKugouVipInfo(body, captured.platform)
        const merged = this.mergeVipAfterRefresh(previous, parsed, today)
        this.state.kugou.vip = merged
        this.saveVipState(captured.userid, merged)
        this.changed()
      } catch (error) {
        if (this.session !== captured || this.stopped) return
        const code = error instanceof AccountError ? error.code : 'VIP_RESPONSE_INVALID'
        if (code === 'SESSION_INVALID') {
          this.state.kugou.phase = 'session_invalid'
          this.state.kugou.account = null
          this.state.kugou.message = accountMessage(error)
          const failed: KugouVipState = { ...previous, platform: captured.platform, status: 'error', message: accountMessage(error) }
          this.state.kugou.vip = failed
          this.saveVipState(captured.userid, failed)
        } else if (code === 'ADDITIONAL_VERIFICATION_REQUIRED') {
          const blocked: KugouVipState = {
            ...previous,
            platform: captured.platform,
            status: 'error',
            claimPhase: 'risk_blocked',
            lastClaimAttemptDay: today,
            message: accountMessage(error)
          }
          this.state.kugou.vip = blocked
          this.saveVipState(captured.userid, blocked)
        } else {
          const failed: KugouVipState = {
            ...previous,
            platform: captured.platform,
            status: 'error',
            message: accountMessage(error) ?? '未能查询 VIP 状态，请稍后重试。'
          }
          this.state.kugou.vip = failed
          this.saveVipState(captured.userid, failed)
        }
        this.changed()
      } finally {
        this.vipJob = null
      }
    })()
    return this.vipJob
  }

  claimDailyVip(): Promise<void> {
    if (this.vipJob) return this.vipJob
    if (!this.session || this.state.kugou.phase !== 'authenticated') return Promise.reject(new AccountError('ACCOUNT_REQUIRED'))
    const captured = this.session
    const today = beijingDateString()
    const base = this.state.kugou.vip?.platform === captured.platform ? this.state.kugou.vip : this.loadCachedVip(captured.userid, captured.platform)
    if (base.claimPhase === 'risk_blocked' && base.lastClaimAttemptDay === today) {
      return Promise.resolve()
    }
    this.state.kugou.vip = { ...base, platform: captured.platform, claimPhase: 'claiming', message: null }
    this.changed()

    this.vipJob = (async () => {
      try {
        let current = base
        try {
          const beforeBody = await this.transport.call('vip_info', captured, {})
          if (this.session !== captured || this.stopped) return
          const parsedBefore = parseKugouVipInfo(beforeBody, captured.platform)
          current = this.mergeVipAfterRefresh(base, parsedBefore, today)
          if (current.claimedToday === true) {
            const already: KugouVipState = { ...current, claimPhase: 'already_claimed', lastClaimAttemptDay: today, message: '今日概念版 VIP 已在生效中。' }
            this.state.kugou.vip = already
            this.saveVipState(captured.userid, already)
            this.changed()
            return
          }
        } catch (error) {
          if (this.session !== captured || this.stopped) return
          const code = error instanceof AccountError ? error.code : 'VIP_RESPONSE_INVALID'
          if (code === 'SESSION_INVALID') {
            this.state.kugou.phase = 'session_invalid'
            this.state.kugou.account = null
            this.state.kugou.message = accountMessage(error)
            const failed: KugouVipState = { ...base, status: 'error', claimPhase: 'error', lastClaimAttemptDay: today, message: accountMessage(error) }
            this.state.kugou.vip = failed
            this.saveVipState(captured.userid, failed)
          } else if (code === 'ADDITIONAL_VERIFICATION_REQUIRED') {
            const blocked: KugouVipState = { ...base, status: 'error', claimPhase: 'risk_blocked', lastClaimAttemptDay: today, message: accountMessage(error) }
            this.state.kugou.vip = blocked
            this.saveVipState(captured.userid, blocked)
          } else {
            const failed: KugouVipState = { ...base, status: 'error', claimPhase: 'error', lastClaimAttemptDay: today, message: accountMessage(error) ?? '未能确认当前 VIP 状态，未发起领取请求。' }
            this.state.kugou.vip = failed
            this.saveVipState(captured.userid, failed)
          }
          this.changed()
          return
        }

        // Single POST only — never retry automatically.
        let claimBody: Record<string, unknown>
        try {
          claimBody = await this.transport.call('youth_day_vip', captured, { receive_day: today })
        } catch (error) {
          if (this.session !== captured || this.stopped) return
          const code = error instanceof AccountError ? error.code : 'ACCOUNT_NETWORK_ERROR'
          const riskBlocked = code === 'ADDITIONAL_VERIFICATION_REQUIRED'
          const next: KugouVipState = {
            ...current,
            claimPhase: riskBlocked ? 'risk_blocked' : 'error',
            lastClaimAttemptDay: today,
            message: accountMessage(error) ?? '领取请求未成功，请稍后再试。'
          }
          this.state.kugou.vip = next
          this.saveVipState(captured.userid, next)
          this.changed()
          return
        }
        if (this.session !== captured || this.stopped) return

        const result = parseYouthDayVipResult(claimBody)
        if (result.outcome === 'session_invalid') {
          const msg = accountMessage(new AccountError('SESSION_INVALID'))
          this.state.kugou.phase = 'session_invalid'
          this.state.kugou.account = null
          this.state.kugou.message = msg
          const next: KugouVipState = { ...current, status: 'error', claimPhase: 'error', lastClaimAttemptDay: today, message: msg }
          this.state.kugou.vip = next
          this.saveVipState(captured.userid, next)
          this.changed()
          return
        }
        if (result.outcome === 'risk_blocked') {
          const next: KugouVipState = {
            ...current,
            claimPhase: 'risk_blocked',
            lastClaimAttemptDay: today,
            message: result.message ? `酷狗要求额外验证（20028）：${result.message}` : '酷狗要求额外验证（20028），今日已停止领取。'
          }
          this.state.kugou.vip = next
          this.saveVipState(captured.userid, next)
          this.changed()
          return
        }

        // Re-query vip_info read-only to confirm actual status (required for 131001 and helpful for success).
        let after = current
        try {
          const afterBody = await this.transport.call('vip_info', captured, {})
          if (this.session !== captured || this.stopped) return
          after = parseKugouVipInfo(afterBody, captured.platform)
        } catch {}

        let finalState: KugouVipState
        if (result.outcome === 'claimed') {
          finalState = { ...after, claimedToday: true, claimPhase: 'claimed', lastClaimAttemptDay: today, message: '已领取今日概念版 VIP。' }
        } else if (result.outcome === 'already_claimed' || (result.errorCode === 131001 && after.claimedToday === true)) {
          finalState = { ...after, claimedToday: true, claimPhase: 'already_claimed', lastClaimAttemptDay: today, message: result.message ? `今日已领取：${result.message}` : '今日概念版 VIP 已领取。' }
        } else if (result.outcome === 'not_eligible') {
          finalState = { ...after, claimPhase: 'not_eligible', lastClaimAttemptDay: today, message: result.message ? `暂不符合领取条件：${result.message}` : '当前账号暂不符合领取条件。' }
        } else if (result.outcome === 'ambiguous') {
          finalState = {
            ...after,
            claimPhase: 'ambiguous',
            lastClaimAttemptDay: today,
            message: result.message ? `领取结果待确认（131001）：${result.message}` : '领取结果待确认（131001），已重新核对 VIP 状态。'
          }
        } else {
          finalState = {
            ...after,
            claimPhase: 'error',
            lastClaimAttemptDay: today,
            message: result.message ? `领取未成功：${result.message}` : '领取未成功，请稍后再试。'
          }
        }
        this.state.kugou.vip = finalState
        this.saveVipState(captured.userid, finalState)
        this.changed()
      } finally {
        this.vipJob = null
      }
    })()
    return this.vipJob
  }

  sync(trigger = 'manual'): Promise<void> {
    if (this.syncJob) return this.syncJob
    if (!this.session || this.state.kugou.phase !== 'authenticated') return Promise.reject(new AccountError('ACCOUNT_REQUIRED'))
    const captured = this.session, controller = new AbortController()
    this.syncAbort = controller
    this.state.kugou.sync = { ...this.state.kugou.sync, phase: 'reading_directory', trigger, completedCollections: 0, totalCollections: 0, error: null, unknownClassifications: 0, added: 0, removed: 0 }
    this.changed()
    const timer = setTimeout(() => controller.abort(), 10 * 60 * 1000)
    this.syncJob = (async () => {
      try {
        const account = parseAccountIdentity(await this.transport.call('identity', captured, {}, controller.signal), captured.userid)
        const library = await readKugouLibrary(this.transport, captured, account, controller.signal, value => {
          Object.assign(this.state.kugou.sync, value)
          this.changed()
        })
        if (controller.signal.aborted || this.session !== captured || this.stopped) throw new AccountError('ACCOUNT_CANCELLED')
        const result = this.db.replaceAccountLibrary(library)
        this.state.kugou.cachedAccount = account
        this.state.kugou.sync = { ...this.state.kugou.sync, phase: 'completed', positionCount: result.positionCount, lastSuccessAt: library.at, error: null, added: result.added, removed: result.removed }
        this.changed()
      } catch (error) {
        const code = error instanceof AccountError ? error.code : 'ACCOUNT_SYNC_FAILED'
        this.state.kugou.sync.phase = code === 'ACCOUNT_CANCELLED' ? 'cancelled' : 'failed'
        this.state.kugou.sync.error = accountMessage(error) ?? '同步未能完成，已保留上次成功的曲库。'
        if (code === 'SESSION_INVALID') {
          this.state.kugou.phase = 'session_invalid'
          this.state.kugou.account = null
          this.state.kugou.message = accountMessage(error)
        }
        this.changed()
      } finally {
        clearTimeout(timer)
        this.syncAbort = null
        this.syncJob = null
      }
    })()
    return this.syncJob
  }

  cancelSync(): void {
    this.syncAbort?.abort()
  }

  async logout(): Promise<void> {
    this.generation++
    this.loginAbort?.abort()
    this.stopQr()
    this.syncAbort?.abort()
    await this.authJob?.catch(() => {})
    await this.syncJob
    await this.vipJob?.catch(() => {})
    await this.cookieSaveTail.catch(() => {})
    await this.vault.clear()
    this.session = null
    this.state.kugou.hasStoredSession = false
    this.state.kugou.platform = null
    this.state.kugou.pendingPlatform = null
    this.state.kugou.vip = null
    this.state.kugou.phase = 'logged_out'
    this.state.kugou.account = null
    this.state.kugou.message = '已退出登录，本地曲库仍可查看。'
    this.changed()
  }

  async connectNetease(uid: string): Promise<void> {
    const trimmed = typeof uid === 'string' ? uid.trim() : ''
    if (!/^[1-9]\d{0,17}$/.test(trimmed)) throw new AccountError('INVALID_UID')
    this.db.setSetting('netease-connected', true)
    const accountInfo: NeteaseAccountInfo = { uid: trimmed, nickname: null }
    this.db.setSetting('cached-netease-account', accountInfo)
    this.db.selectNeteaseAccount(accountInfo)
    this.state.activeProvider = 'netease'
    this.state.netease.connected = true
    this.state.netease.account = accountInfo
    this.state.netease.cachedAccount = accountInfo
    this.state.netease.message = null
    this.changed()
    void this.syncNetease('connect')
  }

  refreshNetease(): Promise<void> {
    return this.syncNetease('manual')
  }

  cancelNeteaseSync(): void {
    this.neteaseSyncAbort?.abort()
  }

  async logoutNetease(): Promise<void> {
    this.neteaseSyncAbort?.abort()
    await this.neteaseSyncJob
    this.db.setSetting('netease-connected', false)
    this.state.netease.connected = false
    this.state.netease.account = null
    this.state.netease.message = '已退出网易云，本地曲库仍可查看。'
    if (this.state.activeProvider === 'netease') {
      if (this.state.kugou.phase === 'authenticated' && this.state.kugou.account) {
        this.db.switchAccount('kugou')
        this.state.activeProvider = 'kugou'
      } else {
        this.db.switchAccount('kugou')
        this.state.activeProvider = this.db.activeAccountProvider()
      }
    }
    this.changed()
  }

  switchAccount(provider: 'kugou' | 'netease'): void {
    if (provider !== 'kugou' && provider !== 'netease') return
    this.db.switchAccount(provider)
    this.state.activeProvider = this.db.activeAccountProvider()
    this.changed()
  }

  private syncNetease(trigger = 'manual'): Promise<void> {
    if (this.neteaseSyncJob) return this.neteaseSyncJob
    if (!this.state.netease.connected || !this.state.netease.account?.uid) {
      return Promise.reject(new AccountError('ACCOUNT_REQUIRED'))
    }
    if (!this.adapter) {
      return Promise.reject(new AccountError('ACCOUNT_NETWORK_ERROR'))
    }
    const uid = this.state.netease.account.uid
    const controller = new AbortController()
    this.neteaseSyncAbort = controller
    this.state.netease.sync = {
      ...this.state.netease.sync,
      phase: 'reading_directory',
      trigger,
      completedCollections: 0,
      totalCollections: 0,
      error: null,
      added: 0,
      removed: 0
    }
    this.changed()
    const timer = setTimeout(() => controller.abort(), 10 * 60 * 1000)

    this.neteaseSyncJob = (async () => {
      try {
        const initial = await this.adapter!.fetchUserPlaylists(uid, controller.signal)
        if (controller.signal.aborted || this.stopped) throw new AccountError('ACCOUNT_CANCELLED')
        if (!initial.playlists.length) throw new AccountError('EMPTY_ACCOUNT_LIBRARY')

        const idSet = new Set(initial.playlists.map(p => p.id))
        if (idSet.size !== initial.playlists.length) throw new AccountError('DIRECTORY_DUPLICATE')

        if (initial.owner.nickname) {
          this.state.netease.account = { uid, nickname: initial.owner.nickname }
          this.state.netease.cachedAccount = { uid, nickname: initial.owner.nickname }
          this.db.setSetting('cached-netease-account', this.state.netease.account)
        }

        this.state.netease.sync.totalCollections = initial.playlists.length
        this.state.netease.sync.phase = 'reading_tracks'
        this.changed()

        const collections: Array<{
          sourceKey: string
          name: string
          kind: 'default' | 'created' | 'favorite'
          subtype: 'album' | null
          order: number
          reportedCount: number
          coverUrl: string | null
          updateTime: number | null
          raw: unknown
          tracks: ReturnType<GdNeteaseAdapter['fetchPlaylistTracks']> extends Promise<infer T> ? T : never
        }> = []

        const warnings: string[] = []

        for (const [order, p] of initial.playlists.entries()) {
          if (controller.signal.aborted || this.stopped) throw new AccountError('ACCOUNT_CANCELLED')

          let tracks = this.db.getNeteasePlaylistCache(p.id, p.updateTime, p.trackCount)
          if (!tracks) {
            try {
              tracks = await this.adapter!.fetchPlaylistTracks(p.id, controller.signal)
              if (controller.signal.aborted || this.stopped) throw new AccountError('ACCOUNT_CANCELLED')
              this.db.setNeteasePlaylistCache(p.id, p.updateTime, p.trackCount, tracks)
            } catch {
              if (controller.signal.aborted || this.stopped) throw new AccountError('ACCOUNT_CANCELLED')
              tracks = this.db.getNeteasePlaylistCache(p.id, p.updateTime, p.trackCount) ?? []
              warnings.push(`歌单「${p.name}」获取失败，已保留现有数据`)
            }
          }

          if (tracks.length !== p.trackCount) {
            warnings.push(`歌单「${p.name}」标记 ${p.trackCount} 首，实际同步 ${tracks.length} 首`)
          }

          const normalizedTracks = tracks.map((track, idx) =>
            track.position === idx + 1 ? track : { ...track, position: idx + 1 }
          )

          collections.push({
            sourceKey: p.id,
            name: p.name,
            kind: p.kind,
            subtype: null,
            order,
            reportedCount: normalizedTracks.length,
            coverUrl: p.coverUrl,
            updateTime: p.updateTime,
            raw: p.raw,
            tracks: normalizedTracks
          })

          this.state.netease.sync.completedCollections = collections.length
          this.changed()
        }

        this.state.netease.sync.phase = 'checking_directory'
        this.changed()

        const last = await this.adapter!.fetchUserPlaylists(uid, controller.signal)
        if (controller.signal.aborted || this.stopped) throw new AccountError('ACCOUNT_CANCELLED')
        if (neteaseDirSignature(initial.playlists) !== neteaseDirSignature(last.playlists)) {
          throw new AccountError('DIRECTORY_CHANGED')
        }

        const library = {
          owner: this.state.netease.account!,
          at: new Date().toISOString(),
          collections,
          rawDirectoryCount: initial.playlists.length,
          directoryVerified: true
        }

        const result = this.db.replaceNeteaseLibrary(library)
        this.state.netease.sync = {
          ...this.state.netease.sync,
          phase: 'completed',
          positionCount: result.positionCount,
          lastSuccessAt: library.at,
          error: warnings.length ? warnings.slice(0, 3).join('；') + (warnings.length > 3 ? ` 等共 ${warnings.length} 项差异。` : '。') : null,
          added: result.added,
          removed: result.removed
        }
        this.changed()
      } catch (error) {
        const code = error instanceof AccountError ? error.code : error instanceof SourceError ? error.code : 'ACCOUNT_SYNC_FAILED'
        this.state.netease.sync.phase = code === 'ACCOUNT_CANCELLED' ? 'cancelled' : 'failed'
        this.state.netease.sync.error = accountMessage(error) ?? '网易云同步未能完成，已保留上次成功的曲库。'
        this.changed()
      } finally {
        clearTimeout(timer)
        this.neteaseSyncAbort = null
        this.neteaseSyncJob = null
      }
    })()
    return this.neteaseSyncJob
  }

  close(): void {
    this.stopped = true
    this.generation++
    this.loginAbort?.abort()
    this.syncAbort?.abort()
    this.neteaseSyncAbort?.abort()
    this.stopQr()
  }
}
