export const AUDIO_QUALITIES = [128, 192, 320, 740, 999] as const
export type AudioQuality = typeof AUDIO_QUALITIES[number]
export const DEFAULT_AUDIO_QUALITY: AudioQuality = 320
export const AUDIO_QUALITY_LABELS: Record<AudioQuality, string> = {
  128: '128 kbps', 192: '192 kbps', 320: '320 kbps', 740: '无损 FLAC', 999: 'Hi-Res FLAC'
}
export function validateAudioQuality(value: unknown): AudioQuality {
  if (typeof value !== 'number' || !AUDIO_QUALITIES.includes(value as AudioQuality)) throw new Error('INVALID_AUDIO_QUALITY')
  return value as AudioQuality
}
export function qualityFallbacks(quality: AudioQuality): AudioQuality[] { return [...new Set<AudioQuality>([quality, 320, 128])] }
export interface KugouQualityStep {
  quality: AudioQuality
  kugouParam: '128' | '320' | 'flac'
  cacheQuality: AudioQuality
}
export type NeteaseLevel = 'standard' | 'higher' | 'exhigh' | 'lossless' | 'hires'
export interface NeteaseQualityStep { level: NeteaseLevel; cacheQuality: AudioQuality }
export function neteaseQualityPlan(requested: AudioQuality): NeteaseQualityStep[] {
  const steps: Record<NeteaseLevel, AudioQuality> = { standard: 128, higher: 192, exhigh: 320, lossless: 740, hires: 999 }
  const levels: NeteaseLevel[] = requested === 128 ? ['standard'] : requested === 740
    ? ['lossless', 'exhigh', 'standard'] : requested === 999
    ? ['hires', 'lossless', 'exhigh', 'standard'] : ['exhigh', 'higher', 'standard']
  return levels.map(level => ({ level, cacheQuality: steps[level] }))
}
export function kugouQualityPlan(requested: AudioQuality): KugouQualityStep[] {
  if (requested === 128) return [{ quality: 128, kugouParam: '128', cacheQuality: 128 }]
  if (requested === 740 || requested === 999) {
    return [
      { quality: 740, kugouParam: 'flac', cacheQuality: 740 },
      { quality: 320, kugouParam: '320', cacheQuality: 320 },
      { quality: 128, kugouParam: '128', cacheQuality: 128 }
    ]
  }
  return [
    { quality: 320, kugouParam: '320', cacheQuality: 320 },
    { quality: 128, kugouParam: '128', cacheQuality: 128 }
  ]
}
export function qualityAtLeast(actual: AudioQuality | null, requested: AudioQuality): boolean {
  return actual !== null && AUDIO_QUALITIES.indexOf(actual) >= AUDIO_QUALITIES.indexOf(requested)
}
export function inferAudioQuality(value: { format?: string | null; qualityCode?: number | null; bitrate?: number | null; verifiedBitrate?: number | null }): AudioQuality | null {
  if (value.format === 'FLAC') return value.qualityCode === 999 ? 999 : 740
  const bitrate = value.format === 'MP3' && value.verifiedBitrate != null ? value.verifiedBitrate : value.bitrate
  if (bitrate != null && bitrate > 0 && bitrate <= 320) return [320, 192, 128].find(quality => quality <= bitrate) as AudioQuality | undefined ?? null
  if (value.format === 'MP3') return null
  return AUDIO_QUALITIES.includes(value.qualityCode as AudioQuality) ? value.qualityCode as AudioQuality : null
}
export function qualityWarning(requested: AudioQuality, actual: AudioQuality | null): string | null {
  return qualityAtLeast(actual, requested) ? null : actual === null ? '实际音质待确认。' : `${AUDIO_QUALITY_LABELS[requested]} 暂不可用，已回退至 ${AUDIO_QUALITY_LABELS[actual]}。`
}
