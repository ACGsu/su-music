import type { CollectionKind, Track } from './contracts.ts'

export type LoginPhase = 'logged_out' | 'stored_session' | 'creating_qr' | 'waiting_scan' | 'waiting_confirm' | 'verifying' | 'authenticated' | 'invalidated' | 'local_deadline' | 'cancelled' | 'session_invalid' | 'error'
export type SyncPhase = 'idle' | 'reading_directory' | 'reading_tracks' | 'checking_directory' | 'completed' | 'failed' | 'cancelled'
export type AccountProvider = 'kugou' | 'netease' | 'local'
export type KugouPlatform = 'standard' | 'concept'
export type KugouVipStatus = 'idle' | 'loading' | 'loaded' | 'unsupported' | 'error'
export type KugouClaimPhase = 'idle' | 'claiming' | 'claimed' | 'already_claimed' | 'not_eligible' | 'risk_blocked' | 'ambiguous' | 'error'

export interface KugouVipProduct {
  productType: string
  isPaidVip: boolean
  beginTime: string | null
  endTime: string | null
}

export interface KugouVipState {
  platform: KugouPlatform
  status: KugouVipStatus
  isVip: boolean
  vipTypeLabel: string | null
  expireAt: string | null
  claimedToday: boolean | null
  claimPhase: KugouClaimPhase
  lastCheckedAt: string | null
  lastClaimAttemptDay: string | null
  message: string | null
  products?: KugouVipProduct[]
}
export interface AccountVipBadge { kind: 'restricted' | 'pending' | 'vip'; label: string; title: string }
export function kugouVipBadge(vip: KugouVipState | null, platform: KugouPlatform | null): AccountVipBadge | null {
  if (!vip) return null
  if (vip.isVip) {
    const hint = platform === 'standard' ? '（当前标准版登录，概念版权益不代表标准版播放权限）' : ''
    return { kind: 'vip', label: 'VIP', title: `${vip.vipTypeLabel || '概念版 VIP'} · 到期 ${vip.expireAt || '未知'}${hint}` }
  }
  if (vip.claimedToday === true || vip.claimPhase === 'claimed' || vip.claimPhase === 'already_claimed') return { kind: 'pending', label: 'VIP 已领', title: '今日领取已确认，权益状态可在账号页刷新' }
  if (vip.claimPhase === 'risk_blocked') return { kind: 'restricted', label: 'VIP 受限', title: '每日 VIP 领取受限，点击前往账号与设置查看' }
  if (platform === 'concept' && vip.claimedToday === false) return { kind: 'pending', label: 'VIP 待领', title: '概念版每日 VIP 待领取，点击前往账号页' }
  return null
}

export interface AccountInfo { id: string; nickname: string | null }
export interface NeteaseAccountInfo { uid: string; nickname: string | null }

export interface NeteaseSyncState {
  phase: SyncPhase
  trigger: string | null
  completedCollections: number
  totalCollections: number
  positionCount: number | null
  lastSuccessAt: string | null
  error: string | null
  added: number
  removed: number
}

export interface NeteaseAccountState {
  authMode: 'qr' | 'uid' | 'none'
  phase: LoginPhase
  hasStoredSession: boolean
  qrImage: string | null
  qrDeadline: number | null
  qrPolling: boolean
  qrChecks: number
  vip: NeteaseVipState | null
  connected: boolean
  account: NeteaseAccountInfo | null
  cachedAccount: NeteaseAccountInfo | null
  sync: NeteaseSyncState
  message: string | null
}
export interface NeteaseVipState {
  status: 'idle' | 'loading' | 'loaded' | 'error'
  isVip: boolean
  label: string | null
  expireAt: string | null
  lastCheckedAt: string | null
  message: string | null
}

export interface KugouSyncState {
  phase: SyncPhase
  trigger: string | null
  completedCollections: number
  totalCollections: number
  rawDirectoryCount: number | null
  positionCount: number | null
  lastSuccessAt: string | null
  error: string | null
  unknownClassifications: number
  added: number
  removed: number
}

export interface KugouAccountState {
  phase: LoginPhase
  platform: KugouPlatform | null
  pendingPlatform: KugouPlatform | null
  account: AccountInfo | null
  cachedAccount: AccountInfo | null
  hasStoredSession: boolean
  qrImage: string | null
  qrDeadline: number | null
  qrPolling: boolean
  qrChecks: number
  message: string | null
  vip: KugouVipState | null
  sync: KugouSyncState
}

export interface AccountState extends KugouAccountState {
  activeProvider: AccountProvider
  kugou: KugouAccountState
  netease: NeteaseAccountState
}

export interface AccountCollection {
  sourceKey: string
  sourceGlobalKey: string | null
  name: string
  kind: Exclude<CollectionKind, 'shared'>
  subtype: 'album' | null
  order: number
  reportedCount: number
  coverUrl?: string | null
  raw: unknown
  tracks: (Track & { hash?: string; raw: unknown })[]
}

export interface AccountLibrary {
  owner: AccountInfo
  at: string
  collections: AccountCollection[]
  rawDirectoryCount: number
  unknownClassifications: number
  directoryVerified: boolean
}

export interface NeteaseCollection {
  preserveTracks?: boolean
  sourceKey: string
  name: string
  kind: Exclude<CollectionKind, 'shared'>
  subtype: 'album' | null
  order: number
  reportedCount: number
  coverUrl: string | null
  updateTime: number | null
  raw: unknown
  tracks: (Track & { songId: string; raw: unknown })[]
}

export interface NeteaseLibrary {
  syncScope?: 'authenticated' | 'public_uid'
  owner: NeteaseAccountInfo
  at: string
  collections: NeteaseCollection[]
  rawDirectoryCount: number
  directoryVerified: boolean
}

export interface Device { guid: string; mid: string; dev: string; dfid: string }
export interface KugouSession { schema: 1; platform: KugouPlatform; savedAt: string; device: Device; userid: string; token: string; t1?: string }
