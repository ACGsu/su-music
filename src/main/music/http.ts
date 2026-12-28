import { SourceError } from './errors.ts'

export type HttpScope = 'gd' | 'netease' | 'kugou' | 'audio' | 'cover'
export type FetchFunction = typeof fetch
const kugouAudioHost = (host: string): boolean => /^(?:fs(?:android|mobile|open|bss|sy|ios)?|webfs|sycdn|bssdlbig|sharefs|m\d+)(?:\.[a-z0-9-]+)?\.kugou\.com$/i.test(host)
const audioHost = (host: string): boolean => ['music.126.net', 'music.163.com', 'music126.net'].some(domain => host === domain || host.endsWith('.' + domain)) || kugouAudioHost(host)
const coverHost = (host: string): boolean => /(?:^|\.)(?:kugou\.com|kgimg\.com|music\.126\.net|126\.net|163\.com)$/.test(host)
const neteaseHost = (host: string): boolean => ['music.163.com', 'interface.music.163.com', 'interface3.music.163.com', 'y.music.163.com', '163cn.tv', '163.lu'].includes(host)

export function checkedPublicUrl(input: string, scope: HttpScope): URL {
  let url: URL
  try { url = new URL(input) } catch { throw new SourceError(scope === 'audio' ? 'RESOURCE_URL_INVALID' : 'SHARE_LINK_INVALID') }
  const allowed = scope === 'gd' ? url.hostname === 'music-api.gdstudio.xyz' && url.pathname === '/api.php' :
    scope === 'netease' ? neteaseHost(url.hostname) :
    scope === 'kugou' ? url.hostname.endsWith('.kugou.com') : scope === 'cover' ?
      coverHost(url.hostname) : audioHost(url.hostname)
  if (!allowed || url.username || url.password || url.port && !['80', '443'].includes(url.port)) throw new SourceError(scope === 'audio' ? 'RESOURCE_URL_INVALID' : 'SHARE_REDIRECT_INVALID')
  if (url.protocol === 'http:' && (scope === 'kugou' || scope === 'audio' || scope === 'cover' || scope === 'netease')) { url.protocol = 'https:'; if (url.port === '80') url.port = '' }
  if (url.protocol !== 'https:' || url.port && url.port !== '443') throw new SourceError(scope === 'audio' ? 'RESOURCE_URL_INVALID' : 'SHARE_REDIRECT_INVALID')
  return url
}
export class PublicHttpClient {
  private request: FetchFunction
  private timeoutMs: number
  constructor(request: FetchFunction = fetch, timeoutMs = 12_000) { this.request = request; this.timeoutMs = timeoutMs }
  async response(address: string, scope: HttpScope, headers: Record<string, string> = {}, externalSignal?: AbortSignal): Promise<Response> {
    let url = checkedPublicUrl(address, scope)
    const signal = externalSignal ?? AbortSignal.timeout(this.timeoutMs)
    try {
      for (let hop = 0; hop <= 5; hop++) {
        const response = await this.request(url, { credentials: 'omit', redirect: 'manual', signal,
          headers: { 'User-Agent': 'Su-Music/0.1', Accept: '*/*', ...headers } })
        if ([301,302,303,307,308].includes(response.status)) {
          const location = response.headers.get('location'); await response.body?.cancel()
          if (!location || hop === 5) throw new SourceError('SHARE_REDIRECT_INVALID')
          url = checkedPublicUrl(new URL(location, url).href, scope); continue
        }
        if (response.status === 429) {
          const value = response.headers.get('retry-after'), seconds = Number(value)
          const until = value && Number.isFinite(seconds) ? Date.now() + Math.max(0, seconds) * 1000 : value ? Date.parse(value) : NaN
          await response.body?.cancel(); throw new SourceError('SOURCE_RATE_LIMITED', Number.isFinite(until) ? until : Date.now() + 60_000)
        }
        if (!response.ok) { await response.body?.cancel(); throw new SourceError('SOURCE_HTTP_ERROR') }
        Object.defineProperty(response, 'publicFinalUrl', { value: url.href })
        return response
      }
    } catch (error) {
      if (error instanceof SourceError) throw error
      throw new SourceError(signal.aborted ? 'SOURCE_TIMEOUT' : 'SOURCE_NETWORK_ERROR')
    }
    throw new SourceError('SHARE_REDIRECT_INVALID')
  }
  async text(address: string, scope: HttpScope, maxBytes = 2 * 1024 * 1024, externalSignal?: AbortSignal): Promise<{ text: string; finalUrl: string }> {
    const signal = externalSignal ? AbortSignal.any([externalSignal, AbortSignal.timeout(this.timeoutMs)]) : undefined
    const response = await this.response(address, scope, {}, signal), chunks: Uint8Array[] = []
    let count = 0
    try {
      if (response.body) for await (const chunk of response.body) {
        count += chunk.byteLength
        if (count > maxBytes) throw new SourceError('SOURCE_BODY_TOO_LARGE')
        chunks.push(chunk)
      }
    } catch (error) { if (error instanceof SourceError) throw error; throw new SourceError('SOURCE_TIMEOUT') }
    return { text: Buffer.concat(chunks).toString('utf8'), finalUrl: (response as Response & { publicFinalUrl: string }).publicFinalUrl }
  }
  async json(address: string, scope: HttpScope, maxBytes = 2 * 1024 * 1024, signal?: AbortSignal): Promise<unknown> {
    const page = await this.text(address, scope, maxBytes, signal)
    try { return JSON.parse(page.text) as unknown } catch { throw new SourceError('SOURCE_RESPONSE_INVALID') }
  }
}
