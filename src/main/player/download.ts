import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { DownloadRequest, DownloadState } from '../../shared/download.ts'
import type { PlayerState, PlaybackNow } from '../../shared/playback.ts'
import type { AudioQuality } from '../../shared/audio-quality.ts'
import { AUDIO_QUALITY_LABELS, inferAudioQuality, qualityAtLeast } from '../../shared/audio-quality.ts'
import { candidateKey } from '../../shared/music.ts'
import type { GdNeteaseAdapter } from '../music/gd.ts'
import { PublicHttpClient } from '../music/http.ts'
import { inspectAudioHeader } from '../music/audio.ts'
import type { AudioHeader } from '../music/audio.ts'
import type { InternalKugouSnapshot, InternalNeteaseSnapshot } from '../database.ts'
import type { PlaybackSources } from './source.ts'
import type { SongCache } from './cache.ts'
import { PlayerError, playerMessage } from './errors.ts'

const MAX_BYTES = 512 * 1024 * 1024
const TERMINAL = new Set(['completed', 'cancelled', 'error'])
type FileSource = { kind: 'file'; filename: string; size: number; mtime: number }
type DownloadSource = FileSource | { kind: 'remote'; url: string; size: number | null; qualityCode: number | null; bitrate: number | null }
interface Job { state: DownloadState; account: string; controller: AbortController; source: DownloadSource | null; pinned: string | null; currentId: string; origin: PlaybackNow; kugouSnapshot: InternalKugouSnapshot | null; neteaseSnapshot: InternalNeteaseSnapshot | null }
interface DownloadDependencies {
  player: () => PlayerState; account: () => string; adapter: GdNeteaseAdapter; cache: SongCache; http: PublicHttpClient
  sources?: PlaybackSources; kugouSnapshot?: () => InternalKugouSnapshot | null
  neteaseSnapshot?: () => InternalNeteaseSnapshot | null
  choosePath: (filename: string, format: string) => Promise<string | null>; changed: (state: DownloadState) => void
}
export function downloadFilename(title: string, artist: string | null, quality: string, format: string): string {
  const clean = (text: string) => Array.from(text.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim()).slice(0, 75).join('') || '歌曲'
  let name = clean((artist ? artist + ' - ' : '') + title) + ' [' + clean(quality) + ']'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:[. ]|$)/i.test(name)) name = '_' + name
  return name + '.' + format.toLowerCase()
}
export class AudioDownloadService {
  private job: Job | null = null
  private readonly deps: DownloadDependencies
  constructor(deps: DownloadDependencies) { this.deps = deps }
  snapshot(): DownloadState | null { return this.job ? structuredClone(this.job.state) : null }
  private publish(job: Job): void { if (this.job === job) this.deps.changed(structuredClone(job.state)) }
  private unpin(job: Job): void { if (job.pinned) { this.deps.cache.unpin(job.pinned); job.pinned = null } }
  private check(job: Job): void { if (job.controller.signal.aborted || job.account !== this.deps.account()) throw new Error('DOWNLOAD_CANCELLED') }
  accountChanged(): void { if (this.job && this.job.account !== this.deps.account() && !TERMINAL.has(this.job.state.phase)) this.cancel(this.job.state.id) }
  async prepare(request: DownloadRequest): Promise<DownloadState> {
    this.accountChanged()
    const previous = this.job, replace = previous?.state.phase === 'ready' && previous.currentId === request.currentId
    if (previous && !TERMINAL.has(previous.state.phase) && !replace) throw new PlayerError('DOWNLOAD_BUSY')
    const player = this.deps.player(), now = replace ? previous.origin : player.now
    const kugouSnapshot = replace ? previous.kugouSnapshot : (now?.sourceKind === 'kugou' ? this.deps.kugouSnapshot?.() ?? null : null)
    const neteaseSnapshot = replace ? previous.neteaseSnapshot : (now?.sourceKind === 'netease' ? this.deps.neteaseSnapshot?.() ?? null : null)
    if (!now || !replace && player.currentId !== request.currentId || (!now.candidate && !now.localId && !(now.sourceKind === 'kugou' && kugouSnapshot))) throw new PlayerError('TRACK_CHANGED')
    if (replace) this.cancel(previous.state.id)
    const job: Job = { account: this.deps.account(), controller: new AbortController(), source: null, pinned: null, currentId: request.currentId, origin: structuredClone(now), kugouSnapshot: kugouSnapshot ? { ...kugouSnapshot } : null, neteaseSnapshot: neteaseSnapshot ? { ...neteaseSnapshot } : null, state: {
      id: randomUUID(), phase: 'preparing', title: now.title, artist: now.artist, requestedQuality: request.quality,
      source: now.source,
      actualQuality: null, actualQualityText: '音质待确认', format: null, local: Boolean(now.localId), requiresConfirmation: false,
      receivedBytes: 0, totalBytes: null, filename: null, reason: null
    } }
    this.job = job; this.publish(job)
    try {
      if (now.localId) {
        // Registered local records stay in the main process; the renderer supplies no path.
        const local = this.localFile(now.localId)
        job.source = local
        const header = this.fileHeader(local)
        this.setQuality(job, header, null, null)
        job.state.actualQualityText = header.bitrateKbps ? `${header.bitrateKbps} kbps · 原文件` : '原文件音质'
      } else if (now.sourceKind === 'kugou' || now.sourceKind === 'netease') {
        if (!this.deps.sources || now.sourceKind === 'kugou' && !job.kugouSnapshot || now.sourceKind === 'netease' && !job.neteaseSnapshot) throw new PlayerError('TRACK_CHANGED')
        // Strictly pinned to Kugou: never silently fall back to GD inside download.
        const options = {
          force: previous?.state.phase === 'error' && previous.currentId === request.currentId,
          signal: job.controller.signal
        }
        const resolved = now.sourceKind === 'netease' ? await this.deps.sources.resolveNeteaseStream(job.neteaseSnapshot!, request.quality, options) : await this.deps.sources.resolveKugouStream(job.kugouSnapshot!, request.quality, options)
        this.check(job)
        if (!resolved.ok) {
          throw new PlayerError(resolved.failure.code === 'ENCRYPTED_OR_UNSUPPORTED' ? 'MEDIA_NOT_AUDIO' : 'MEDIA_UNAVAILABLE')
        }
        if (resolved.result.kind === 'cache') {
          const cached = resolved.result.cached
          this.deps.cache.pin(cached.filename); job.pinned = cached.filename
          job.source = { kind: 'file', filename: cached.filename, size: cached.size, mtime: cached.mtime }
          this.setQuality(job, this.fileHeader(job.source), cached.qualityCode, cached.bitrate)
        } else {
          const resource = resolved.result
          const response = await this.response(job, resource.url, { Range: 'bytes=0-65535', 'Accept-Encoding': 'identity' })
          const size = this.responseSize(response, true)
          const reader = response.body?.getReader()
          if (!reader) throw new PlayerError('MEDIA_UNAVAILABLE')
          let prefix = Buffer.alloc(0)
          try {
            while (prefix.length < 65536) {
              const item = await this.read(job, reader)
              if (item.done) break
              prefix = Buffer.concat([prefix, Buffer.from(item.value.subarray(0, 65536 - prefix.length))])
            }
          } finally { await reader.cancel().catch(() => {}) }
          this.setQuality(job, inspectAudioHeader(prefix), resource.qualityCode, resource.bitrateKbps)
          job.source = { kind: 'remote', url: resource.url, size, qualityCode: resource.qualityCode, bitrate: resource.bitrateKbps }
        }
      } else {
        const cached = this.deps.cache.lookup(candidateKey(now.candidate!), request.quality)
        if (cached) {
          this.deps.cache.pin(cached.filename); job.pinned = cached.filename
          job.source = { kind: 'file', filename: cached.filename, size: cached.size, mtime: cached.mtime }
          this.setQuality(job, this.fileHeader(job.source), cached.qualityCode, cached.bitrate)
        } else {
          const resource = await this.deps.adapter.resolvePlayback(now.candidate!, { quality: request.quality, force: previous?.state.phase === 'error' && previous.currentId === request.currentId })
          this.check(job)
          const response = await this.response(job, resource.url, { Range: 'bytes=0-65535', 'Accept-Encoding': 'identity' })
          const size = this.responseSize(response, true)
          const reader = response.body?.getReader()
          if (!reader) throw new PlayerError('MEDIA_UNAVAILABLE')
          let prefix = Buffer.alloc(0)
          try {
            while (prefix.length < 65536) {
              const item = await this.read(job, reader)
              if (item.done) break
              prefix = Buffer.concat([prefix, Buffer.from(item.value.subarray(0, 65536 - prefix.length))])
            }
          } finally { await reader.cancel().catch(() => {}) }
          this.setQuality(job, inspectAudioHeader(prefix), resource.qualityCode, resource.bitrate)
          job.source = { kind: 'remote', url: resource.url, size, qualityCode: resource.qualityCode, bitrate: resource.bitrate }
        }
      }
      this.check(job)
      if (!job.source || job.source.size !== null && job.source.size > MAX_BYTES) throw new PlayerError('DOWNLOAD_TOO_LARGE')
      job.state.totalBytes = job.source.size
      job.state.requiresConfirmation = !job.state.local && !qualityAtLeast(job.state.actualQuality, request.quality)
      job.state.phase = 'ready'; this.publish(job)
    } catch (error) { this.fail(job, error); this.unpin(job) }
    return structuredClone(job.state)
  }
  // Injected by the host from the registered database record, never from a renderer path.
  private localFile: (id: string) => FileSource = () => { throw new PlayerError('LOCAL_FILE_MISSING') }
  setLocalResolver(resolve: (id: string) => FileSource): void { this.localFile = resolve }
  private fileHeader(source: FileSource): AudioHeader {
    const stat = fs.lstatSync(source.filename)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== source.size || stat.mtimeMs !== source.mtime) throw new PlayerError('LOCAL_FILE_CHANGED')
    const fd = fs.openSync(source.filename, 'r'), prefix = Buffer.alloc(Math.min(stat.size, 262144))
    try { fs.readSync(fd, prefix, 0, prefix.length, 0); return inspectAudioHeader(prefix) } finally { fs.closeSync(fd) }
  }
  private setQuality(job: Job, header: AudioHeader, code: number | null, bitrate: number | null): void {
    if (!header.format) throw new PlayerError('MEDIA_NOT_AUDIO')
    job.state.format = header.format
    job.state.actualQuality = inferAudioQuality({ format: header.format, qualityCode: code, bitrate, verifiedBitrate: header.bitrateKbps })
    job.state.actualQualityText = header.bitrateKbps ? `${header.bitrateKbps} kbps` : job.state.actualQuality ? AUDIO_QUALITY_LABELS[job.state.actualQuality] : '音质待确认'
  }
  private async response(job: Job, url: string, headers: Record<string, string> = {}): Promise<Response> {
    this.check(job)
    const deadline = setTimeout(() => job.controller.abort(), 12000)
    try { return await this.deps.http.response(url, 'audio', headers, job.controller.signal) } finally { clearTimeout(deadline) }
  }
  private responseSize(response: Response, range: boolean): number | null {
    if (/text\/|json|html/i.test(response.headers.get('content-type') ?? '')) { void response.body?.cancel(); throw new PlayerError('MEDIA_NOT_AUDIO') }
    const rawLength = response.headers.get('content-length'), length = rawLength === null ? null : Number(rawLength)
    if (length !== null && (!Number.isSafeInteger(length) || length <= 0)) { void response.body?.cancel(); throw new PlayerError('DOWNLOAD_INCOMPLETE') }
    const bounds = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
    const total = response.status === 206 && bounds ? Number(bounds[2]) : response.status === 200 ? length : null
    if (response.status !== 200 && !(range && response.status === 206 && bounds && Number.isSafeInteger(total) && Number(bounds[1]) < total! && (length === null || length === Number(bounds[1]) + 1))) {
      void response.body?.cancel(); throw new PlayerError('DOWNLOAD_INCOMPLETE')
    }
    if (total !== null && total > MAX_BYTES) { void response.body?.cancel(); throw new PlayerError('DOWNLOAD_TOO_LARGE') }
    return total
  }
  private async read(job: Job, reader: ReadableStreamDefaultReader<Uint8Array>): Promise<ReadableStreamReadResult<Uint8Array>> {
    this.check(job)
    const timer = setTimeout(() => job.controller.abort(), 12000)
    try { const value = await reader.read(); this.check(job); return value } finally { clearTimeout(timer) }
  }
  async save(id: string, confirmed: boolean): Promise<DownloadState> {
    const job = this.job
    if (!job || job.state.id !== id || job.state.phase !== 'ready' || !job.source || !job.state.format) throw new PlayerError('DOWNLOAD_NOT_READY')
    if (job.state.requiresConfirmation && !confirmed) throw new PlayerError('DOWNLOAD_CONFIRMATION_REQUIRED')
    this.check(job); job.state.phase = 'saving'; this.publish(job)
    try {
      const filename = downloadFilename(job.state.title, job.state.artist, job.state.actualQualityText, job.state.format)
      const destination = await this.deps.choosePath(filename, job.state.format)
      this.check(job)
      if (!destination) return this.cancel(id)
      if (path.extname(destination).toLowerCase() !== '.' + job.state.format.toLowerCase()) throw new PlayerError('DOWNLOAD_EXTENSION_INVALID')
      job.state.filename = path.basename(destination); job.state.phase = 'downloading'; this.publish(job)
      void this.transfer(job, destination)
    } catch (error) { this.fail(job, error); this.unpin(job) }
    return structuredClone(job.state)
  }
  private async transfer(job: Job, destination: string): Promise<void> {
    const temporary = path.join(path.dirname(destination), '.su-music-' + job.state.id + '.part')
    let fd: number | null = null
    try {
      this.check(job)
      if (fs.existsSync(destination) && (!fs.lstatSync(destination).isFile() || fs.lstatSync(destination).isSymbolicLink())) throw new PlayerError('DOWNLOAD_WRITE_FAILED')
      const source = job.source!
      if (source.kind === 'file' && path.resolve(source.filename).toLowerCase() === path.resolve(destination).toLowerCase()) {
        this.fileHeader(source); job.state.receivedBytes = source.size; job.state.phase = 'completed'; this.publish(job); return
      }
      fd = fs.openSync(temporary, 'wx')
      let prefix = Buffer.alloc(0), lastPublished = 0
      const write = (bytes: Uint8Array): void => {
        this.check(job)
        if (job.state.receivedBytes + bytes.byteLength > MAX_BYTES) throw new PlayerError('DOWNLOAD_TOO_LARGE')
        if (prefix.length < 262144) prefix = Buffer.concat([prefix, Buffer.from(bytes.subarray(0, 262144 - prefix.length))])
        let offset = 0
        while (offset < bytes.byteLength) { const count = fs.writeSync(fd!, bytes, offset, bytes.byteLength - offset); if (!count) throw new PlayerError('DOWNLOAD_WRITE_FAILED'); offset += count }
        job.state.receivedBytes += bytes.byteLength
        if (Date.now() - lastPublished > 150) { lastPublished = Date.now(); this.publish(job) }
      }
      if (source.kind === 'file') {
        this.fileHeader(source)
        for await (const bytes of fs.createReadStream(source.filename, { signal: job.controller.signal })) write(bytes)
        this.fileHeader(source)
      } else {
        const response = await this.response(job, source.url, { 'Accept-Encoding': 'identity' })
        const total = this.responseSize(response, false)
        if (source.size !== null && total !== null && source.size !== total) { await response.body?.cancel(); throw new PlayerError('DOWNLOAD_INCOMPLETE') }
        job.state.totalBytes = total ?? source.size
        const reader = response.body?.getReader()
        if (!reader) throw new PlayerError('MEDIA_UNAVAILABLE')
        try { for (;;) { const value = await this.read(job, reader); if (value.done) break; write(value.value) } } finally { await reader.cancel().catch(() => {}) }
      }
      this.check(job)
      if (!job.state.receivedBytes || job.state.totalBytes !== null && job.state.receivedBytes !== job.state.totalBytes) throw new PlayerError('DOWNLOAD_INCOMPLETE')
      const header = inspectAudioHeader(prefix)
      const actual = inferAudioQuality({ format: header.format, qualityCode: source.kind === 'remote' ? source.qualityCode : job.state.actualQuality, bitrate: source.kind === 'remote' ? source.bitrate : null, verifiedBitrate: header.bitrateKbps })
      if (header.format !== job.state.format || !job.state.local && actual !== job.state.actualQuality) throw new PlayerError('DOWNLOAD_FORMAT_CHANGED')
      fs.fsyncSync(fd); fs.closeSync(fd); fd = null
      this.check(job); fs.renameSync(temporary, destination)
      job.state.phase = 'completed'; this.publish(job)
    } catch (error) { this.fail(job, error) }
    finally {
      if (fd !== null) try { fs.closeSync(fd) } catch {}
      try { fs.unlinkSync(temporary) } catch {}
      this.unpin(job)
    }
  }
  private fail(job: Job, error: unknown): void {
    const cancelled = job.state.phase === 'cancelled' || job.account !== this.deps.account() || error instanceof Error && error.message === 'DOWNLOAD_CANCELLED'
    job.state.phase = cancelled ? 'cancelled' : 'error'
    job.state.reason = cancelled ? null : error instanceof PlayerError ? playerMessage(error) : typeof (error as NodeJS.ErrnoException | null)?.code === 'string' && /^E[A-Z]+$/.test((error as NodeJS.ErrnoException).code!) ? playerMessage(new PlayerError('DOWNLOAD_WRITE_FAILED')) : '下载未能完成，请重试。'
    this.publish(job)
  }
  cancel(id: string): DownloadState {
    const job = this.job
    if (!job || job.state.id !== id) throw new PlayerError('DOWNLOAD_NOT_READY')
    if (!TERMINAL.has(job.state.phase)) {
      const running = job.state.phase === 'downloading'
      job.state.phase = 'cancelled'; job.state.reason = null; job.controller.abort()
      if (!running) this.unpin(job)
      this.publish(job)
    }
    return structuredClone(job.state)
  }
  close(): void { if (this.job) this.cancel(this.job.state.id) }
}
