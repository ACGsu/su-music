import type { CandidateId, ResourceCheck } from '../../shared/music.ts'
import type { NeteaseSongSuccess } from '../account/netease-protocol.ts'
import { PublicHttpClient } from './http.ts'
import { inspectAudioHeader } from './audio.ts'
import { SourceError } from './errors.ts'

export async function inspectOfficialResource(http: PublicHttpClient, candidate: CandidateId, source: NeteaseSongSuccess, signal: AbortSignal): Promise<ResourceCheck> {
  const result: ResourceCheck = { candidate, checkedSource: 'netease_official', status: 'unverified', checkedAt: new Date().toISOString(), fromCache: false, requestedBitrateKbps: 320, returnedBitrateKbps: source.bitrateKbps, returnedQualityCode: source.qualityCode, verifiedBitrateKbps: null, format: source.format, sampleRateHz: null, reportedSize: null, totalBytes: null, inspectedBytes: 0, rangeSupported: null, completeness: 'not_verified', reason: null }
  const response = await http.response(source.url, 'audio', { Range: 'bytes=0-65535' }, signal)
  if (/text\/|json|html/i.test(response.headers.get('content-type') ?? '')) { await response.body?.cancel(); throw new SourceError('RESOURCE_NOT_AUDIO') }
  const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
  if (response.status === 206 && (!range || Number(range[1]) >= Number(range[2]))) { await response.body?.cancel(); throw new SourceError('RESOURCE_RANGE_INVALID') }
  const length = Number(response.headers.get('content-length'))
  result.totalBytes = range ? Number(range[2]) : response.status === 200 && length > 0 ? length : null
  result.rangeSupported = response.status === 206
  const reader = response.body?.getReader()
  if (!reader) throw new SourceError('RESOURCE_UNAVAILABLE')
  const chunks: Uint8Array[] = []
  try {
    while (result.inspectedBytes < 65536) {
      const { value, done } = await reader.read()
      if (done) break
      const slice = value.subarray(0, 65536 - result.inspectedBytes); chunks.push(slice); result.inspectedBytes += slice.length
    }
  } finally { await reader.cancel().catch(() => {}) }
  const header = inspectAudioHeader(Buffer.concat(chunks))
  result.format = header.format; result.verifiedBitrateKbps = header.bitrateKbps; result.sampleRateHz = header.sampleRateHz
  result.status = header.format ? 'readable' : 'unverified'; result.reason = header.format ? null : '音频头部尚未确认。'
  return result
}
