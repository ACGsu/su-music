import { createHash } from 'node:crypto'
import type { MusicDatabase } from '../database.ts'
import type { MatchResult, SourceCandidate, TrackReference, CandidateId, OnlineSearchRequest, OnlineSearchResult } from '../../shared/music.ts'
import { candidateKey, validateCandidateId, validateOnlineSearchRequest, validateQuery, validateTrackReference } from '../../shared/music.ts'
import { GdNeteaseAdapter } from './gd.ts'
import { KugouShareImporter } from './share.ts'
import { PublicHttpClient } from './http.ts'
import { parseKugouSearchResponse } from './kugou-search.ts'
import type { KugouSearchRecord } from './kugou-search.ts'
import { SourceError } from './errors.ts'
import { compareCandidate, matchCandidates, titleForms, titleIdentity } from './matching.ts'
import { withoutAudioExtension } from '../../shared/track-name.ts'
import type { NeteaseSongMeta, NeteaseSongResult } from '../account/netease-protocol.ts'
import type { NeteaseLevel } from '../../shared/audio-quality.ts'
import { inspectOfficialResource } from './resource.ts'
export interface NeteaseOfficialSource {
  hasSession(): boolean; uid(): string | null
  search(query: string, page: number, pageSize: number, signal?: AbortSignal): Promise<{ candidates: SourceCandidate[]; total: number }>
  resolve(meta: NeteaseSongMeta, level: NeteaseLevel, signal?: AbortSignal): Promise<NeteaseSongResult>
}

export class MusicSourceService {
  private db: MusicDatabase
  private adapter: GdNeteaseAdapter
  private shares: KugouShareImporter
  private http: PublicHttpClient
  private kugouSession: (() => { active: boolean; platform: 'standard' | 'concept' | null }) | null = null
  private pending = new Map<string, Promise<MatchResult>>()
  private netease: NeteaseOfficialSource | null = null

  constructor(db: MusicDatabase, adapter: GdNeteaseAdapter, shares = new KugouShareImporter(), http = new PublicHttpClient()) {
    this.db = db; this.adapter = adapter; this.shares = shares; this.http = http
  }

  setKugouSessionChecker(checker: () => { active: boolean; platform: 'standard' | 'concept' | null }): void {
    this.kugouSession = checker
  }
  setNeteaseResolver(resolver: NeteaseOfficialSource | null): void { this.netease = resolver }
  async searchNeteaseCandidates(input: string | OnlineSearchRequest, force = false, signal?: AbortSignal, officialOnly = false): Promise<OnlineSearchResult> {
    const req = validateOnlineSearchRequest(input), uid = this.netease?.uid()
    if (this.netease?.hasSession() && uid) {
      const key = createHash('sha256').update(JSON.stringify([uid, req.query, req.page, req.pageSize])).digest('hex')
      const cached = force || req.refresh ? null : this.db.getSourceCache<OnlineSearchResult>('netease-search', key)
      if (cached) return { ...cached, fromCache: true }
      try {
        const found = await this.netease.search(req.query, req.page, req.pageSize, signal)
        if (signal?.aborted || this.netease.uid() !== uid) throw new SourceError('SOURCE_TIMEOUT')
        const result: OnlineSearchResult = { query: req.query, page: req.page, pageSize: req.pageSize, hasMore: req.page * req.pageSize < found.total, candidates: found.candidates, searchOrigin: 'netease_official', sourceKind: 'gd', fromCache: false, metadataWarning: null }
        for (const candidate of found.candidates) this.db.setSourceCache('candidate', candidateKey(candidate), candidate, 7 * 86400_000)
        this.db.setSourceCache('netease-search', key, result, 10 * 60_000)
        return result
      } catch (error) { if (signal?.aborted || officialOnly) throw error }
    } else if (officialOnly) throw new SourceError('RESOURCE_UNAVAILABLE')
    const gd = await this.adapter.search(req, force || req.refresh, signal)
    if (signal?.aborted) throw new SourceError('SOURCE_TIMEOUT')
    return { ...gd, searchOrigin: 'gd', sourceKind: 'gd' }
  }
  private async searchKugouOnline(req: Required<OnlineSearchRequest>, refresh: boolean, signal?: AbortSignal): Promise<{ result: OnlineSearchResult; records: KugouSearchRecord[] }> {
    const kg = this.kugouSession?.()
    const cacheKey = createHash('sha256').update(`${req.query}|${req.page}|${req.pageSize}`).digest('hex')
    const recordsKey = createHash('sha256').update(JSON.stringify([req.query, req.page, req.pageSize, kg?.platform])).digest('hex')
    if (!refresh) {
      const cached = this.db.getSourceCache<OnlineSearchResult>('kugou-search', cacheKey)
      const cachedRecords = this.db.getSourceCache<KugouSearchRecord[]>('kugou-search-records', recordsKey)
      if (cached && cachedRecords) {
        for (const record of cachedRecords) this.rememberKugouSearchRecord(record)
        return { result: { ...cached, searchOrigin: 'kugou', fromCache: true }, records: cachedRecords }
      }
    }
    const url = `https://songsearch.kugou.com/song_search_v2?keyword=${encodeURIComponent(req.query)}&page=${req.page}&pagesize=${req.pageSize}&platform=WebFilter`
    const body = await this.http.json(url, 'kugou', 4 * 1024 * 1024, signal)
    const parsed = parseKugouSearchResponse(body, req.query, req.page, req.pageSize, kg?.platform ?? null)
    for (const item of parsed.records) this.rememberKugouSearchRecord(item)
    const result: OnlineSearchResult = { ...parsed.result, searchOrigin: 'kugou' }
    this.db.setSourceCache('kugou-search', cacheKey, result, 10 * 60_000)
    this.db.setSourceCache('kugou-search-records', recordsKey, parsed.records, 10 * 60_000)
    return { result, records: parsed.records }
  }
  async searchKugouRecords(input: string | OnlineSearchRequest, force = false, signal?: AbortSignal): Promise<KugouSearchRecord[]> {
    const req = validateOnlineSearchRequest(input)
    return (await this.searchKugouOnline(req, force || req.refresh, signal)).records
  }

  getKugouSearchRecord(id: string): KugouSearchRecord | null {
    if (!/^kgs_[a-f0-9]{16}$/.test(id)) return null
    return this.db.getSourceCache<KugouSearchRecord>('kugou-search-item', id)
  }

  rememberKugouSearchRecord(record: KugouSearchRecord): void {
    this.db.setSourceCache('kugou-search-item', record.id, record, 7 * 86_400_000)
  }

  async importShare(link: string, name: string): Promise<ReturnType<MusicDatabase['getCollection']>> {
    return this.db.replaceSharedPlaylist(await this.shares.import(link, name))
  }

  async search(input: string | OnlineSearchRequest, force = false): Promise<OnlineSearchResult> {
    const req = validateOnlineSearchRequest(input)
    const refresh = force || req.refresh
    if (req.source === 'kugou') return (await this.searchKugouOnline(req, refresh)).result
    if (req.source === 'netease') return this.searchNeteaseCandidates(req, refresh, undefined, true)
    if (req.source === 'gd') {
      const gd = await this.adapter.search(req, refresh)
      return { ...gd, sourceKind: 'gd', searchOrigin: 'gd' }
    }
    if (this.db.activeAccountProvider() === 'netease') return this.searchNeteaseCandidates(req, refresh)
    const kg = this.kugouSession?.()
    if (kg?.active) {
      try {
        return (await this.searchKugouOnline(req, refresh)).result
      } catch {
        // Fall back to GD Netease search when Kugou search is temporarily unavailable.
      }
    }
    const gd = await this.adapter.search(req, refresh)
    return { ...gd, sourceKind: 'gd', searchOrigin: 'gd' }
  }

  searchLibrary(query: string): ReturnType<MusicDatabase['searchLibrary']> {
    return this.db.searchLibrary(validateQuery(query))
  }

  match(input: TrackReference, force = false, signal?: AbortSignal): Promise<MatchResult> {
    const reference = validateTrackReference(input), original = this.db.getOriginal(reference)
    if (!original) throw new SourceError('TRACK_NOT_FOUND')
    const signature = createHash('sha256').update(JSON.stringify(original)).digest('hex')
    const cached = force ? null : this.db.getMatch(reference, signature)
    if (cached) {
      const updated = matchCandidates(original, cached.candidates.map(item => item.candidate), cached.checkedAt)
      const origin = cached.searchOrigin
      const next: MatchResult = origin ? { ...updated, searchOrigin: origin } : updated
      this.db.saveMatch(reference, signature, next)
      return Promise.resolve({ ...next, fromCache: true })
    }
    const key = `${reference.collectionId}:${reference.position}:${signature}`
    const previous = signal ? null : this.pending.get(key); if (previous) return previous
    const job = (async () => {
      const title = withoutAudioExtension(original.title || original.filename || '')
      if (!title) throw new SourceError('SOURCE_RESPONSE_INVALID')
      const base = titleForms(title).at(-1) ?? title, primaryArtist = (original.artist ?? '').split(/[、，,]/u)[0] ?? ''
      const query = `${base.slice(0, 150)} ${primaryArtist.slice(0, 45)}`.trim()
      const useNetease = this.netease?.hasSession() || this.db.getCollection(reference.collectionId)?.collection.provider === 'netease'
      const search = (query: string) => useNetease ? this.searchNeteaseCandidates(query, force, signal) : this.adapter.search(query, force, signal)
      const first = await search(query)
      const origin: 'netease_official' | 'gd' = first.searchOrigin === 'netease_official' ? 'netease_official' : 'gd'
      let found = first.candidates
      let result: MatchResult = { ...matchCandidates(original, found), searchOrigin: origin }
      const labels = titleIdentity(title + ' ' + (original.version ?? '')).versions
      const qualifier = labels.includes('original') ? 'Original' : labels.includes('movie_edit') ? 'Movie edit' : labels.includes('movie') ? 'Movie ver.' : original.album
      if (!result.automaticCandidate && qualifier) {
        const supplement = (await search(`${base.slice(0, 110)} ${qualifier.slice(0, 40)} ${primaryArtist.slice(0, 40)}`.trim())).candidates
        const rank = (candidate: SourceCandidate): number => ({ matched: 0, review: 1, rejected: 2 })[compareCandidate(original, candidate).decision]
        found = [...supplement, ...found].sort((a, b) => rank(a) - rank(b))
        result = { ...matchCandidates(original, found), searchOrigin: origin }
      }
      if (signal?.aborted) throw new SourceError('SOURCE_TIMEOUT')
      this.db.saveMatch(reference, signature, result)
      return result
    })().finally(() => { if (this.pending.get(key) === job) this.pending.delete(key) })
    if (!signal) this.pending.set(key, job); return job
  }

  async checkResource(input: CandidateId, force = false): ReturnType<GdNeteaseAdapter['checkResource']> {
    const id = validateCandidateId(input)
    const candidate = this.db.getSourceCache<SourceCandidate>('candidate', candidateKey(id))
    if (!candidate) throw new SourceError('CANDIDATE_NOT_FOUND')
    const uid = this.netease?.uid(), signal = AbortSignal.timeout(12_000)
    if (uid && this.netease?.hasSession()) {
      const key = 'ne:auth:' + uid + ':' + id.trackId
      const cached = force ? null : this.db.getSourceCache<Awaited<ReturnType<GdNeteaseAdapter['checkResource']>>>('resource_check', key)
      if (cached?.status === 'readable') return { ...cached, fromCache: true }
      try {
        const source = await this.netease.resolve({ songId: id.trackId, catalogDurationMs: candidate.durationMs }, 'exhigh', signal)
        if (source.ok) {
          const result = await inspectOfficialResource(this.http, id, source, signal)
          if (this.netease.uid() !== uid) throw new SourceError('SOURCE_CANCELLED')
          this.db.setSourceCache('resource_check', key, result, result.status === 'readable' ? 10 * 60_000 : 30_000)
          return result
        }
        if (source.code === 'CANCELLED') throw new SourceError('SOURCE_CANCELLED')
      } catch (error) { if (signal.aborted || error instanceof SourceError && error.code === 'SOURCE_CANCELLED') throw error }
    }
    return { ...await this.adapter.checkResource(id, force), checkedSource: 'gd' }
  }
}
