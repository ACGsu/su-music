import { createHash } from 'node:crypto'
import type { KugouSearchItem, OnlineSearchResult } from '../../shared/music.ts'
import type { InternalKugouSnapshot } from '../database.ts'
import { SourceError } from './errors.ts'

export interface KugouSearchRecord {
  id: string
  title: string
  artists: string[]
  album: string | null
  durationMs: number | null
  snapshot: InternalKugouSnapshot
}

function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/<\/?em>/gi, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanNumericId(raw: unknown): string {
  if (raw === null || raw === undefined) return ''
  const value = String(raw).trim()
  return /^\d{1,24}$/.test(value) ? value : ''
}

export function kugouSearchItemId(hash: string): string {
  return 'kgs_' + createHash('sha256').update('kugou-search:' + hash.toLowerCase()).digest('hex').slice(0, 16)
}

export function parseKugouSearchResponse(
  body: unknown,
  query: string,
  page: number,
  pageSize: number,
  platform: 'standard' | 'concept' | null = null
): { result: OnlineSearchResult; records: KugouSearchRecord[] } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SourceError('SOURCE_RESPONSE_INVALID')
  const root = body as Record<string, unknown>
  if (root.status !== 1 && root.errcode !== 0) throw new SourceError('SOURCE_RESPONSE_INVALID')
  const data = root.data && typeof root.data === 'object' && !Array.isArray(root.data)
    ? root.data as Record<string, unknown>
    : null
  if (!data || !Array.isArray(data.lists)) throw new SourceError('SOURCE_RESPONSE_INVALID')

  const records: KugouSearchRecord[] = []
  const kugouItems: KugouSearchItem[] = []
  const seen = new Set<string>()

  for (const entry of data.lists) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const row = entry as Record<string, unknown>
    const rawHash = [row.FileHash, row.HQFileHash, row.SQFileHash]
      .find(v => typeof v === 'string' && /^[a-f0-9]{32}$/i.test(v.trim()))
    if (typeof rawHash !== 'string') continue
    const hash = rawHash.trim().toLowerCase()
    const id = kugouSearchItemId(hash)
    if (seen.has(id)) continue
    seen.add(id)

    const title = cleanText(row.SongName ?? row.FileName)
    if (!title) continue
    const singerText = cleanText(row.SingerName)
    const artists = singerText
      ? singerText.split(/[、，,/&]+/).map(s => s.trim()).filter(Boolean)
      : []
    const album = cleanText(row.AlbumName) || null
    const rawDuration = Number(row.Duration)
    const durationMs = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration * 1000) : null
    const albumId = cleanNumericId(row.AlbumID)
    const albumAudioId = cleanNumericId(row.MixSongID ?? row.Audioid)

    records.push({
      id,
      title,
      artists,
      album,
      durationMs,
      snapshot: {
        kind: 'kugou',
        hash,
        albumId,
        albumAudioId,
        catalogDurationMs: durationMs,
        platform
      }
    })
    kugouItems.push({
      id,
      title,
      artists,
      album,
      durationMs,
      sourceKind: 'kugou'
    })
  }

  const total = typeof data.total === 'number' && Number.isFinite(data.total) ? data.total : null
  const hasMore = total !== null ? page * pageSize < total && data.lists.length >= pageSize : data.lists.length >= pageSize

  return {
    result: {
      query,
      page,
      pageSize,
      hasMore,
      candidates: [],
      sourceKind: 'kugou',
      kugouItems,
      fromCache: false,
      metadataWarning: null
    },
    records
  }
}
