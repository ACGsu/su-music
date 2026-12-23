import type { TrackReference } from './music.ts'

export type DailyReasonTag = 'co_occurrence' | 'artist' | 'album_tag' | 'rediscover' | 'explore'

export const DAILY_REASON_LABELS: Readonly<Record<DailyReasonTag, string>> = Object.freeze({
  co_occurrence: '歌单共现',
  artist: '常听歌手',
  album_tag: '同专辑/标签',
  rediscover: '久未重温',
  explore: '曲库探索'
})

export const DAILY_TARGET_COUNT = 30
export const DAILY_MAX_PER_ARTIST = 2

export interface DailyTrackItem {
  reference: TrackReference
  title: string
  artist: string | null
  album: string | null
  durationMs: number | null
  reason: DailyReasonTag
  reasonLabel: string
  playbackReady: boolean
}

export interface DailyRecommendations {
  accountKey: string
  date: string
  batch: number
  generatedAt: string
  items: DailyTrackItem[]
  totalEligible: number
}
