import type { AudioQuality } from './audio-quality.ts'
import { validateAudioQuality } from './audio-quality.ts'

export interface DownloadRequest { currentId: string; quality: AudioQuality }
export type DownloadPhase = 'preparing' | 'ready' | 'saving' | 'downloading' | 'completed' | 'cancelled' | 'error'
export interface DownloadState {
  source?: string
  id: string; phase: DownloadPhase; title: string; artist: string | null
  requestedQuality: AudioQuality; actualQuality: AudioQuality | null; actualQualityText: string
  format: string | null; local: boolean; requiresConfirmation: boolean
  receivedBytes: number; totalBytes: number | null; filename: string | null; reason: string | null
}
export function validateDownloadId(input: unknown): string {
  if (typeof input !== 'string' || !/^[-\w]{1,128}$/.test(input)) throw new Error('INVALID_REQUEST')
  return input
}
export function validateDownloadRequest(input: unknown): DownloadRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('INVALID_REQUEST')
  const prototype = Object.getPrototypeOf(input), value = input as Record<string, unknown>
  if (prototype !== Object.prototype && prototype !== null || Reflect.ownKeys(value).length !== 2 || !Object.hasOwn(value, 'currentId') || !Object.hasOwn(value, 'quality')) throw new Error('INVALID_REQUEST')
  return { currentId: validateDownloadId(value.currentId), quality: validateAudioQuality(value.quality) }
}
export function validateDownloadSave(input: unknown): { id: string; confirmed: boolean } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('INVALID_REQUEST')
  const prototype = Object.getPrototypeOf(input), value = input as Record<string, unknown>
  if (prototype !== Object.prototype && prototype !== null || Reflect.ownKeys(value).length !== 2 || !Object.hasOwn(value, 'id') || typeof value.confirmed !== 'boolean') throw new Error('INVALID_REQUEST')
  return { id: validateDownloadId(value.id), confirmed: value.confirmed }
}
