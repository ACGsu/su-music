import { createHash } from 'node:crypto'
import type { CollectionKind } from '../../shared/contracts.ts'
import type { HistoryEntry } from '../../shared/playback.ts'
import {
  DAILY_MAX_PER_ARTIST,
  DAILY_REASON_LABELS,
  DAILY_TARGET_COUNT,
  type DailyReasonTag,
  type DailyRecommendations,
  type DailyTrackItem
} from '../../shared/daily.ts'
import type { MusicDatabase } from '../database.ts'

export interface DailyCatalogRow {
  collectionId: string
  collectionName: string
  collectionKind: CollectionKind
  position: number
  hash: string | null
  title: string
  artist: string | null
  album: string | null
  durationMs: number | null
  playbackReady: boolean
}

export interface GenerateDailyInput {
  accountKey: string
  date: string
  batch: number
  nowMs: number
  catalog: DailyCatalogRow[]
  history: HistoryEntry[]
  previousTrackKeys?: ReadonlySet<string>
  targetCount?: number
  maxPerArtist?: number
}

interface UniqueTrack {
  key: string
  representative: DailyCatalogRow
  collections: Map<string, { name: string; kind: CollectionKind }>
  artists: string[]
  primaryArtist: string | null
  albumKey: string | null
  collectionTokens: Set<string>
  playbackReady: boolean
}

interface ScoredTrack {
  track: UniqueTrack
  score: number
  reason: DailyReasonTag
  channels: Record<DailyReasonTag, number>
  playedRecently: boolean
}

const DAY_MS = 86_400_000
const STOP_WORDS = new Set([
  '我的', '默认', '歌单', '收藏', '音乐', '歌曲', '喜欢', '我喜', '欢的', '的音',
  '专辑', '精选', '合集', '列表', '播放', 'music', 'playlist', 'favorite', 'fav', 'likes'
])

export function localDateKey(now: Date = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/\s+/g, ' ')
    .trim()
}

function splitArtists(artist: string | null | undefined): string[] {
  if (!artist) return []
  const cleaned = artist.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+/gi, '、')
  const parts = cleaned
    .split(/[、,，/&｜|]+/u)
    .map(normalizeText)
    .filter(Boolean)
  return [...new Set(parts)]
}

function extractNameTokens(name: string): string[] {
  const norm = normalizeText(name)
  if (!norm) return []
  const tokens = new Set<string>()
  for (const match of norm.matchAll(/[a-z0-9]{2,}/g)) {
    const word = match[0]
    if (!STOP_WORDS.has(word)) tokens.add(word)
  }
  for (const match of norm.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const seg = match[0]
    for (let i = 0; i < seg.length - 1; i++) {
      const gram = seg.slice(i, i + 2)
      if (!STOP_WORDS.has(gram)) tokens.add(gram)
    }
  }
  return [...tokens]
}

export function dailyTrackKey(row: Pick<DailyCatalogRow, 'hash' | 'title' | 'artist'>): string {
  if (row.hash && row.hash.trim()) return 'h:' + row.hash.trim().toLowerCase()
  const primaryArtist = splitArtists(row.artist)[0] ?? ''
  return 't:' + normalizeText(row.title) + '|' + primaryArtist
}

function deterministicFloat(seed: string): number {
  const digest = createHash('sha256').update(seed).digest()
  return digest.readUInt32BE(0) / 0x100000000
}

function addScore(map: Map<string, number>, key: string, delta: number): void {
  map.set(key, (map.get(key) ?? 0) + delta)
}

function pickPrimaryReason(channels: Record<DailyReasonTag, number>): DailyReasonTag {
  const order: DailyReasonTag[] = ['co_occurrence', 'artist', 'album_tag', 'rediscover', 'explore']
  let best: DailyReasonTag = 'explore'
  let bestValue = -1
  for (const tag of order) {
    const value = channels[tag]
    if (value > bestValue) {
      bestValue = value
      best = tag
    }
  }
  return best
}

function normalizeChannel(scores: Map<string, number>): Map<string, number> {
  let max = 0
  for (const v of scores.values()) if (v > max) max = v
  const out = new Map<string, number>()
  if (max <= 0) return out
  for (const [k, v] of scores) out.set(k, v / max)
  return out
}

export function buildDailyRecommendations(input: GenerateDailyInput): DailyRecommendations {
  const targetCount = Math.max(1, Math.min(100, input.targetCount ?? DAILY_TARGET_COUNT))
  const maxPerArtist = Math.max(1, input.maxPerArtist ?? DAILY_MAX_PER_ARTIST)
  const generatedAt = new Date(input.nowMs).toISOString()

  if (!input.catalog.length) {
    return {
      accountKey: input.accountKey,
      date: input.date,
      batch: input.batch,
      generatedAt,
      items: [],
      totalEligible: 0
    }
  }

  const uniqueMap = new Map<string, UniqueTrack>()
  const refToKey = new Map<string, string>()
  const collectionMembers = new Map<string, Set<string>>()
  const collectionTokenCache = new Map<string, string[]>()

  for (const row of input.catalog) {
    const key = dailyTrackKey(row)
    refToKey.set(`${row.collectionId}:${row.position}`, key)
    if (!collectionMembers.has(row.collectionId)) collectionMembers.set(row.collectionId, new Set())
    collectionMembers.get(row.collectionId)!.add(key)

    let tokens = collectionTokenCache.get(row.collectionId)
    if (!tokens) {
      tokens = extractNameTokens(row.collectionName)
      collectionTokenCache.set(row.collectionId, tokens)
    }

    const existing = uniqueMap.get(key)
    if (!existing) {
      const artists = splitArtists(row.artist)
      const albumNorm = normalizeText(row.album)
      uniqueMap.set(key, {
        key,
        representative: row,
        collections: new Map([[row.collectionId, { name: row.collectionName, kind: row.collectionKind }]]),
        artists,
        primaryArtist: artists[0] ?? null,
        albumKey: albumNorm || null,
        collectionTokens: new Set(tokens),
        playbackReady: row.playbackReady
      })
    } else {
      existing.collections.set(row.collectionId, { name: row.collectionName, kind: row.collectionKind })
      for (const token of tokens) existing.collectionTokens.add(token)
      if (!existing.playbackReady && row.playbackReady) {
        existing.representative = row
        existing.playbackReady = true
      }
    }
  }

  const uniqueTracks = [...uniqueMap.values()]
  const totalEligible = uniqueTracks.length

  const trackHistory = new Map<string, { count: number; completed: number; lastAtMs: number; affinity: number }>()
  for (const entry of input.history) {
    let key: string | null = null
    if (entry.now.reference) {
      key = refToKey.get(`${entry.now.reference.collectionId}:${entry.now.reference.position}`) ?? null
    }
    if (!key && entry.now.candidate?.sourceId === 'netease') {
      const candidateHashKey = 'h:ne:' + entry.now.candidate.trackId.toLowerCase()
      if (uniqueMap.has(candidateHashKey)) key = candidateHashKey
    }
    if (!key) {
      const fallbackKey = dailyTrackKey({ hash: null, title: entry.now.title, artist: entry.now.artist })
      if (uniqueMap.has(fallbackKey)) key = fallbackKey
    }
    if (!key) continue

    const parsedAt = Date.parse(entry.at)
    const atMs = Number.isFinite(parsedAt) ? parsedAt : input.nowMs
    const ageDays = Math.max(0, (input.nowMs - atMs) / DAY_MS)
    const recencyWeight = Math.exp(-ageDays / 21) * (entry.completed ? 1.4 : 0.85)
    const prev = trackHistory.get(key)
    if (!prev) {
      trackHistory.set(key, {
        count: 1,
        completed: entry.completed ? 1 : 0,
        lastAtMs: atMs,
        affinity: recencyWeight
      })
    } else {
      prev.count += 1
      prev.completed += entry.completed ? 1 : 0
      prev.lastAtMs = Math.max(prev.lastAtMs, atMs)
      prev.affinity += recencyWeight
    }
  }

  const seedWeights = new Map<string, number>()
  const artistWeights = new Map<string, number>()
  const albumWeights = new Map<string, number>()
  const seedTokens = new Map<string, number>()

  if (trackHistory.size > 0) {
    const rankedSeeds = [...trackHistory.entries()]
      .sort((a, b) => b[1].affinity - a[1].affinity)
      .slice(0, 20)
    for (const [key, stat] of rankedSeeds) {
      const track = uniqueMap.get(key)
      if (!track) continue
      const weight = stat.affinity + Math.min(2, stat.count * 0.25)
      seedWeights.set(key, weight)
      for (const artist of track.artists) addScore(artistWeights, artist, weight)
      if (track.albumKey) addScore(albumWeights, track.albumKey, weight)
      for (const token of track.collectionTokens) addScore(seedTokens, token, weight * 0.5)
    }
  } else {
    const coldCandidates = uniqueTracks.filter(t =>
      [...t.collections.values()].some(c => c.kind === 'default' || c.kind === 'created')
    )
    const pool = coldCandidates.length ? coldCandidates : uniqueTracks
    const picked = [...pool]
      .sort((a, b) =>
        deterministicFloat(`${input.accountKey}|cold|${input.date}|${b.key}`) -
        deterministicFloat(`${input.accountKey}|cold|${input.date}|${a.key}`)
      )
      .slice(0, 15)
    for (const track of picked) {
      seedWeights.set(track.key, 1)
      for (const artist of track.artists) addScore(artistWeights, artist, 1)
      if (track.albumKey) addScore(albumWeights, track.albumKey, 0.8)
      for (const token of track.collectionTokens) addScore(seedTokens, token, 0.4)
    }
  }

  const rawCoOccurrence = new Map<string, number>()
  const rawArtist = new Map<string, number>()
  const rawAlbumTag = new Map<string, number>()
  const rawRediscover = new Map<string, number>()
  const rawExplore = new Map<string, number>()

  for (const [seedKey, weight] of seedWeights) {
    const seedTrack = uniqueMap.get(seedKey)
    if (!seedTrack) continue
    for (const collectionId of seedTrack.collections.keys()) {
      const members = collectionMembers.get(collectionId)
      if (!members || members.size < 2) continue
      const contribution = weight / Math.sqrt(members.size)
      for (const memberKey of members) {
        if (memberKey === seedKey) continue
        addScore(rawCoOccurrence, memberKey, contribution)
      }
    }
  }

  for (const track of uniqueTracks) {
    const stat = trackHistory.get(track.key)
    const ageDays = stat ? Math.max(0, (input.nowMs - stat.lastAtMs) / DAY_MS) : null

    let artistScore = 0
    for (const artist of track.artists) artistScore += artistWeights.get(artist) ?? 0
    if (artistScore > 0 && (ageDays === null || ageDays >= 3)) {
      rawArtist.set(track.key, artistScore)
    }

    let albumTagScore = 0
    if (track.albumKey && albumWeights.has(track.albumKey)) {
      albumTagScore += (albumWeights.get(track.albumKey) ?? 0) * 1.4
    }
    let tokenScore = 0
    for (const token of track.collectionTokens) tokenScore += seedTokens.get(token) ?? 0
    if (tokenScore > 0) albumTagScore += Math.min(2.5, tokenScore * 0.4)
    if (albumTagScore > 0 && !seedWeights.has(track.key)) {
      rawAlbumTag.set(track.key, albumTagScore)
    }

    if (stat && ageDays !== null && ageDays >= 7) {
      rawRediscover.set(track.key, Math.min(60, ageDays) * (1 + stat.completed * 0.35))
    }

    if (!stat) {
      rawExplore.set(track.key, 1.0 + Math.min(0.6, (track.collections.size - 1) * 0.25))
    } else if (stat.count === 1 && ageDays !== null && ageDays >= 3) {
      rawExplore.set(track.key, 0.4)
    }
  }

  const chCoOccurrence = normalizeChannel(rawCoOccurrence)
  const chArtist = normalizeChannel(rawArtist)
  const chAlbumTag = normalizeChannel(rawAlbumTag)
  const chRediscover = normalizeChannel(rawRediscover)
  const chExplore = normalizeChannel(rawExplore)

  const scored: ScoredTrack[] = uniqueTracks.map(track => {
    const stat = trackHistory.get(track.key)
    const ageDays = stat ? Math.max(0, (input.nowMs - stat.lastAtMs) / DAY_MS) : null
    const playedRecently = ageDays !== null && ageDays < 1

    const channels: Record<DailyReasonTag, number> = {
      co_occurrence: (chCoOccurrence.get(track.key) ?? 0) * 1.0,
      artist: (chArtist.get(track.key) ?? 0) * 0.85,
      album_tag: (chAlbumTag.get(track.key) ?? 0) * 0.72,
      rediscover: (chRediscover.get(track.key) ?? 0) * 0.8,
      explore: (chExplore.get(track.key) ?? 0) * 0.65
    }

    const jitter = deterministicFloat(`${input.accountKey}|${input.date}|${input.batch}|${track.key}`) * 0.28
    let score =
      channels.co_occurrence * 0.34 +
      channels.artist * 0.24 +
      channels.album_tag * 0.14 +
      channels.rediscover * 0.16 +
      channels.explore * 0.12 +
      jitter

    if (track.playbackReady) score *= 1.15
    if (playedRecently) score *= 0.35
    if (input.previousTrackKeys?.has(track.key)) score *= 0.12

    return {
      track,
      score,
      reason: pickPrimaryReason(channels),
      channels,
      playedRecently
    }
  })

  scored.sort((a, b) => b.score - a.score || a.track.key.localeCompare(b.track.key))

  const chosen: ScoredTrack[] = []
  const chosenKeys = new Set<string>()
  const artistCounts = new Map<string, number>()
  const channelCounts = new Map<DailyReasonTag, number>()
  const softChannelCap = Math.max(6, Math.ceil(targetCount * 0.4))

  const canPickArtist = (artist: string | null): boolean =>
    !artist || (artistCounts.get(artist) ?? 0) < maxPerArtist

  const recordPick = (item: ScoredTrack): void => {
    chosen.push(item)
    chosenKeys.add(item.track.key)
    if (item.track.primaryArtist) {
      artistCounts.set(item.track.primaryArtist, (artistCounts.get(item.track.primaryArtist) ?? 0) + 1)
    }
    channelCounts.set(item.reason, (channelCounts.get(item.reason) ?? 0) + 1)
  }

  for (const item of scored) {
    if (chosen.length >= targetCount) break
    if (item.playedRecently) continue
    if (!canPickArtist(item.track.primaryArtist)) continue
    if (chosen.length < Math.floor(targetCount * 0.8) && (channelCounts.get(item.reason) ?? 0) >= softChannelCap) continue
    recordPick(item)
  }

  if (chosen.length < targetCount) {
    for (const item of scored) {
      if (chosen.length >= targetCount) break
      if (chosenKeys.has(item.track.key)) continue
      if (!canPickArtist(item.track.primaryArtist)) continue
      recordPick(item)
    }
  }

  if (chosen.length < targetCount) {
    for (const item of scored) {
      if (chosen.length >= targetCount) break
      if (chosenKeys.has(item.track.key)) continue
      recordPick(item)
    }
  }

  const items: DailyTrackItem[] = chosen.map(({ track, reason }) => ({
    reference: { collectionId: track.representative.collectionId, position: track.representative.position },
    title: track.representative.title,
    artist: track.representative.artist,
    album: track.representative.album,
    durationMs: track.representative.durationMs,
    reason,
    reasonLabel: DAILY_REASON_LABELS[reason],
    playbackReady: track.playbackReady
  }))

  return {
    accountKey: input.accountKey,
    date: input.date,
    batch: input.batch,
    generatedAt,
    items,
    totalEligible
  }
}

export class DailyRecommendationService {
  private db: MusicDatabase
  private clock: () => Date

  constructor(db: MusicDatabase, clock: () => Date = () => new Date()) {
    this.db = db
    this.clock = clock
  }

  private settingKey(accountKey: string): string {
    return 'daily-mix:' + accountKey
  }

  private readStored(accountKey: string): DailyRecommendations | null {
    const raw = this.db.getSetting<unknown>(this.settingKey(accountKey), null)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const value = raw as Partial<DailyRecommendations>
    if (
      value.accountKey !== accountKey ||
      typeof value.date !== 'string' ||
      typeof value.batch !== 'number' ||
      !Number.isInteger(value.batch) ||
      value.batch < 0 ||
      typeof value.generatedAt !== 'string' ||
      !Array.isArray(value.items) ||
      typeof value.totalEligible !== 'number'
    ) {
      return null
    }
    if (value.items.some(item => !item || !item.reference || typeof item.reference.collectionId !== 'string')) {
      return null
    }
    return value as DailyRecommendations
  }

  get(accountKey = this.db.currentAccountKey()): DailyRecommendations {
    const now = this.clock()
    const today = localDateKey(now)
    const catalog = this.db.getDailyCatalog(accountKey)
    const stored = this.readStored(accountKey)

    if (stored && stored.date === today) {
      const validIds = new Set(catalog.map(row => `${row.collectionId}:${row.position}`))
      const rowMap = new Map(catalog.map(row => [`${row.collectionId}:${row.position}`, row]))
      const validItems = stored.items
        .filter(item => validIds.has(`${item.reference.collectionId}:${item.reference.position}`))
        .map(item => {
          const row = rowMap.get(`${item.reference.collectionId}:${item.reference.position}`)!
          return {
            ...item,
            title: row.title,
            artist: row.artist,
            album: row.album,
            durationMs: row.durationMs,
            playbackReady: row.playbackReady
          }
        })
      if (validItems.length > 0 || catalog.length === 0) {
        return {
          ...stored,
          items: validItems,
          totalEligible: new Set(catalog.map(dailyTrackKey)).size
        }
      }
    }

    const generated = buildDailyRecommendations({
      accountKey,
      date: today,
      batch: 0,
      nowMs: now.getTime(),
      catalog,
      history: this.db.getAccountHistory(accountKey)
    })
    this.db.setSetting(this.settingKey(accountKey), generated)
    return generated
  }

  refresh(accountKey = this.db.currentAccountKey()): DailyRecommendations {
    const now = this.clock()
    const today = localDateKey(now)
    const catalog = this.db.getDailyCatalog(accountKey)
    const stored = this.readStored(accountKey)
    const nextBatch = stored && stored.date === today ? stored.batch + 1 : 0

    const rowMap = new Map(catalog.map(row => [`${row.collectionId}:${row.position}`, row]))
    const previousTrackKeys = new Set<string>()
    if (stored && stored.date === today) {
      for (const item of stored.items) {
        const row = rowMap.get(`${item.reference.collectionId}:${item.reference.position}`)
        if (row) previousTrackKeys.add(dailyTrackKey(row))
      }
    }

    const generated = buildDailyRecommendations({
      accountKey,
      date: today,
      batch: nextBatch,
      nowMs: now.getTime(),
      catalog,
      history: this.db.getAccountHistory(accountKey),
      previousTrackKeys
    })
    this.db.setSetting(this.settingKey(accountKey), generated)
    return generated
  }
}
