import type { CandidateId, MatchResult, MatchStatus, OnlineSearchRequest, OnlineSearchResult, ResourceCheck, TrackReference } from './music.ts'
import type { AccountState, KugouPlatform } from './account.ts'
import type { PlayerState, PlayerCommand, MediaEvent, PlaybackLibrary, LocalTrack, AudioCacheState, CurrentTrackLocation } from './playback.ts'
import type { CurrentTrackMetadata, TrackArtwork } from './metadata.ts'
import type { AudioQuality } from './audio-quality.ts'
import { DEFAULT_AUDIO_QUALITY, AUDIO_QUALITIES } from './audio-quality.ts'
import type { DownloadRequest, DownloadState } from './download.ts'
import type { DailyRecommendations } from './daily.ts'

export const CHANNELS = Object.freeze({
  state: 'su:state', preferences: 'su:preferences', collection: 'su:collection', notices: 'su:notices', changed: 'su:changed',
  importShare: 'su:import-share', onlineSearch: 'su:online-search', librarySearch: 'su:library-search', matchTrack: 'su:match-track', checkResource: 'su:check-resource',
  login: 'su:login', cancelLogin: 'su:cancel-login', logout: 'su:logout', sync: 'su:sync', cancelSync: 'su:cancel-sync',
  refreshKugouVip: 'su:refresh-kugou-vip', claimDailyVip: 'su:claim-daily-vip',
  startNeteaseLogin: 'su:start-netease-login', cancelNeteaseLogin: 'su:cancel-netease-login', refreshNeteaseVip: 'su:refresh-netease-vip',
  neteaseConnect: 'su:netease-connect', neteaseRefresh: 'su:netease-refresh', neteaseCancel: 'su:netease-cancel', neteaseLogout: 'su:netease-logout', switchAccount: 'su:switch-account',
  searchHistory: 'su:search-history', addSearchHistory: 'su:add-search-history', removeSearchHistory: 'su:remove-search-history', clearSearchHistory: 'su:clear-search-history',
  pin: 'su:pin',
  player: 'su:player', playerCommand: 'su:player-command', mediaEvent: 'su:media-event', playerChanged: 'su:player-changed', playbackLibrary: 'su:playback-library',
  importLocal: 'su:import-local', removeLocal: 'su:remove-local', clearHistory: 'su:clear-history', playHistory: 'su:play-history', enqueueHistory: 'su:enqueue-history',
  locateCurrentTrack: 'su:locate-current-track', setCacheLimit: 'su:set-cache-limit',
  trackArtwork: 'su:track-artwork', currentTrackMetadata: 'su:current-track-metadata',
  download: 'su:download', prepareDownload: 'su:prepare-download', saveDownload: 'su:save-download', cancelDownload: 'su:cancel-download', downloadChanged: 'su:download-changed',
  chooseCache: 'su:choose-cache', resetCache: 'su:reset-cache', clearCache: 'su:clear-cache', checkUpdate: 'su:check-update', applyUpdate: 'su:apply-update',
  dailyRecommendations: 'su:daily-recommendations', refreshDailyRecommendations: 'su:refresh-daily-recommendations'
})
export const PAGES = ['home', 'library', 'search', 'history', 'review', 'local', 'settings', 'now'] as const
export type Page = typeof PAGES[number]
export type ThemeChoice = 'system' | 'day' | 'night'
export type EffectiveTheme = 'day' | 'night'
export type CollectionKind = 'default' | 'created' | 'favorite' | 'shared'
export interface Preferences {
  theme: ThemeChoice
  density: 'comfortable' | 'compact'
  libraryView: 'grid' | 'list'
  librarySort: 'recent' | 'name' | 'count'
  currentPage: Page
  volume: number
  backgroundPlayback: boolean
  defaultPlaybackQuality: AudioQuality
}
export const DEFAULT_PREFERENCES: Readonly<Preferences> = Object.freeze({ theme: 'system', density: 'comfortable', libraryView: 'grid', librarySort: 'recent', currentPage: 'home', volume: 70, backgroundPlayback: false, defaultPlaybackQuality: DEFAULT_AUDIO_QUALITY })
export interface Collection {
  id: string
  name: string
  kind: CollectionKind
  subtype: 'album' | null
  provider: string
  positionCount: number
  pinned: boolean
  lastOpenedAt: string | null
  coverUrl?: string | null
}
export interface Track {
  position: number
  title: string | null
  filename: string | null
  artist: string | null
  album: string | null
  durationMs: number | null
  version: string | null
  matchStatus?: MatchStatus
  matchCheckedAt?: string | null
  playbackReady?: boolean
  playbackChoice?: 'matched' | 'selected' | 'local'
  playbackIssue?: string | null
}
export interface CollectionDetail { collection: Collection; tracks: Track[] }
export interface AppState {
  app: { name: string; version: string; packaged: boolean; testProfile: boolean; distribution: 'installed' | 'portable' | 'development' }
  preferences: Preferences
  effectiveTheme: EffectiveTheme
  library: { collections: Collection[]; positionCount: number }
  security: { credentialProtectionAvailable: boolean }
  environment: { electron: string; node: string; sqlite: string; platform: string }
  account?: AccountState
}
export type Result<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } }
export interface UpdateInfo {
  state: 'up-to-date' | 'available'
  currentVersion: string
  latestVersion: string
  distribution: 'installed' | 'portable' | 'development'
  releaseName: string | null
  publishedAt: string | null
  prerelease: boolean
  assetName: string | null
}
export interface DesktopAPI {
  getState(): Promise<Result<AppState>>
  setPreferences(patch: Partial<Preferences>): Promise<Result<AppState>>
  getCollection(id: string): Promise<Result<CollectionDetail | null>>
  getNotices(): Promise<Result<string>>
  importShare(link: string, name: string): Promise<Result<CollectionDetail>>
  searchOnline(queryOrRequest: string | OnlineSearchRequest, force?: boolean): Promise<Result<OnlineSearchResult>>
  matchTrack(reference: TrackReference, force?: boolean): Promise<Result<MatchResult>>
  checkResource(candidate: CandidateId, force?: boolean): Promise<Result<ResourceCheck>>
  startLogin(platform?: KugouPlatform): Promise<Result<AppState>>
  cancelLogin(): Promise<Result<AppState>>
  logout(): Promise<Result<AppState>>
  syncAccount(): Promise<Result<AppState>>
  cancelSync(): Promise<Result<AppState>>
  refreshKugouVip(): Promise<Result<AppState>>
  claimDailyVip(): Promise<Result<AppState>>
  connectNetease(uid: string): Promise<Result<AppState>>
  startNeteaseLogin(): Promise<Result<AppState>>
  cancelNeteaseLogin(): Promise<Result<AppState>>
  refreshNeteaseVip(): Promise<Result<AppState>>
  refreshNetease(): Promise<Result<AppState>>
  cancelNeteaseSync(): Promise<Result<AppState>>
  logoutNetease(): Promise<Result<AppState>>
  switchAccount(provider: 'kugou' | 'netease'): Promise<Result<AppState>>
  getSearchHistory(): Promise<Result<string[]>>
  addSearchHistory(query: string): Promise<Result<string[]>>
  removeSearchHistory(query: string): Promise<Result<string[]>>
  clearSearchHistory(): Promise<Result<string[]>>
  setPinned(id: string, pinned: boolean): Promise<Result<AppState>>
  getPlayer(): Promise<Result<PlayerState>>
  playerCommand(command: PlayerCommand): Promise<Result<PlayerState>>
  reportMediaEvent(event: MediaEvent): Promise<Result<null>>
  getPlaybackLibrary(): Promise<Result<PlaybackLibrary>>
  locateCurrentTrack(collectionId: string): Promise<Result<CurrentTrackLocation>>
  getTrackArtwork(reference: TrackReference): Promise<Result<TrackArtwork | null>>
  getCurrentTrackMetadata(currentId: string): Promise<Result<CurrentTrackMetadata | null>>
  importLocal(reference?: TrackReference): Promise<Result<LocalTrack[]>>
  removeLocal(id: string): Promise<Result<PlaybackLibrary>>
  clearHistory(): Promise<Result<PlaybackLibrary>>
  playHistory(id: string): Promise<Result<PlayerState>>
  enqueueHistory(id: string): Promise<Result<PlayerState>>
  chooseCacheDirectory(): Promise<Result<AudioCacheState>>
  resetCacheDirectory(): Promise<Result<AudioCacheState>>
  clearAudioCache(): Promise<Result<AudioCacheState>>
  setAudioCacheLimit(limitBytes: number): Promise<Result<AudioCacheState>>
  getDownload(): Promise<Result<DownloadState | null>>
  prepareDownload(request: DownloadRequest): Promise<Result<DownloadState>>
  saveDownload(request: { id: string; confirmed: boolean }): Promise<Result<DownloadState>>
  cancelDownload(id: string): Promise<Result<DownloadState>>
  onDownloadChanged(callback: (state: DownloadState) => void): () => void
  checkUpdate(): Promise<Result<UpdateInfo>>
  applyUpdate(): Promise<Result<UpdateInfo>>
  onPlayerChanged(callback: (state: PlayerState) => void): () => void
  onStateChanged(callback: (state: AppState) => void): () => void
  getDailyRecommendations(): Promise<Result<DailyRecommendations>>
  refreshDailyRecommendations(): Promise<Result<DailyRecommendations>>
}
export function validateKugouPlatform(input: unknown): KugouPlatform | undefined {
  if (input === undefined) return undefined
  if (input === 'standard' || input === 'concept') return input
  throw new Error('INVALID_PLATFORM')
}
export function validatePreferencesPatch(input: unknown): Partial<Preferences> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('INVALID_PREFERENCES')
  const prototype = Object.getPrototypeOf(input)
  if (prototype !== Object.prototype && prototype !== null || Reflect.ownKeys(input).some(key => typeof key !== 'string')) throw new Error('INVALID_PREFERENCES')
  const values = input as Record<string, unknown>
  const rules: Record<string, (value: unknown) => boolean> = {
    theme: value => ['system', 'day', 'night'].includes(String(value)),
    density: value => ['comfortable', 'compact'].includes(String(value)),
    libraryView: value => ['grid', 'list'].includes(String(value)),
    librarySort: value => ['recent', 'name', 'count'].includes(String(value)),
    currentPage: value => PAGES.includes(value as Page),
    volume: value => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100,
    backgroundPlayback: value => typeof value === 'boolean',
    defaultPlaybackQuality: value => typeof value === 'number' && AUDIO_QUALITIES.includes(value as AudioQuality)
  }
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(rules, key) || (!['volume', 'backgroundPlayback', 'defaultPlaybackQuality'].includes(key) && typeof value !== 'string') || !rules[key]!(value)) throw new Error('INVALID_PREFERENCES')
  }
  if (Object.keys(values).length > Object.keys(rules).length) throw new Error('INVALID_PREFERENCES')
  return values as Partial<Preferences>
}
