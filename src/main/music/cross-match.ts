import { createHash } from 'node:crypto'
import type { MusicDatabase, InternalNeteaseSnapshot } from '../database.ts'
import type { SongCache } from '../player/cache.ts'
import type { MusicSourceService } from './service.ts'
import type { KugouSearchRecord } from './kugou-search.ts'
import type { OriginalTrack, SourceCandidate } from '../../shared/music.ts'
import { compareCandidate } from './matching.ts'

const TTL = 7 * 86400_000
const qualities = [999, 740, 320, 192, 128] as const
export class CrossSourceMatcher {
  private db: MusicDatabase; private music: MusicSourceService; private cache: SongCache
  constructor(db: MusicDatabase, music: MusicSourceService, cache: SongCache) { this.db = db; this.music = music; this.cache = cache }
  private key(direction: string, identity: string, original: OriginalTrack): string {
    const signature = createHash('sha256').update(JSON.stringify([original.title, original.artist, original.album, original.version, original.durationMs])).digest('hex').slice(0, 24)
    return 'cross-match:' + direction + ':' + identity + ':' + signature
  }
  private query(original: OriginalTrack): string { return ((original.title ?? original.filename ?? '') + ' ' + (original.artist ?? '')).trim().slice(0, 200) }
  private live<T>(key: string, identity: (value: T) => string): T | null {
    const stored = this.db.getSetting<{ value: T; checkedAt: number } | null>(key, null)
    if (!stored) return null
    if (Date.now() - stored.checkedAt < TTL || this.cache.lookupAny(identity(stored.value), qualities)) return stored.value
    return null
  }
  async kugou(identity: string, original: OriginalTrack, allowNetwork: boolean, signal?: AbortSignal): Promise<KugouSearchRecord | null> {
    const key = this.key('ne->kg', identity, original)
    const cached = this.live<KugouSearchRecord>(key, record => 'kugou:' + record.snapshot.hash)
    if (cached) return cached
    if (!allowNetwork || signal?.aborted) return null
    const records = await this.music.searchKugouRecords({ query: this.query(original), page: 1, pageSize: 20 }, false, signal)
    const matched = records.find(record => {
      const candidate: SourceCandidate = { providerId: 'gd', sourceId: 'netease', trackId: '1', title: record.title, artists: record.artists, album: record.album, aliases: [], durationMs: record.durationMs, metadataComplete: Boolean(record.durationMs && record.artists.length) }
      return compareCandidate(original, candidate).decision === 'matched'
    }) ?? null
    if (matched && !signal?.aborted) this.db.setSetting(key, { value: matched, checkedAt: Date.now() })
    return matched
  }
  async netease(identity: string, original: OriginalTrack, allowNetwork: boolean, signal?: AbortSignal): Promise<InternalNeteaseSnapshot | null> {
    const key = this.key('kg->ne', identity, original)
    const cached = this.live<InternalNeteaseSnapshot>(key, snapshot => 'netease:' + snapshot.songId)
    if (cached) return cached
    if (!allowNetwork || signal?.aborted) return null
    const candidates = await this.music.searchNeteaseCandidates({ query: this.query(original), page: 1, pageSize: 20 }, false, signal, true)
    const matched = candidates.candidates.find(candidate => compareCandidate(original, candidate).decision === 'matched')
    if (!matched) return null
    const snapshot: InternalNeteaseSnapshot = { kind: 'netease', songId: matched.trackId, title: matched.title, artist: matched.artists.join('、') || null, album: matched.album, version: original.version, catalogDurationMs: matched.durationMs, level: null }
    if (!signal?.aborted) this.db.setSetting(key, { value: snapshot, checkedAt: Date.now() })
    return snapshot
  }
}
