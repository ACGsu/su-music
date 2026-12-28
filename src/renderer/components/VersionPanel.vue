<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import Icon from './Icon.vue'
import type { CandidateComparison, CandidateId, KugouSearchItem, MatchResult, OnlineSearchSource, ResourceCheck, SourceCandidate, TrackReference } from '../../shared/music.ts'
import { candidateKey } from '../../shared/music.ts'
import type { Track } from '../../shared/contracts.ts'
import type { LocalTrack, PlayerCommand } from '../../shared/playback.ts'
import { validatePlayerCommand } from '../../shared/playback.ts'
type ManualSource = Exclude<OnlineSearchSource, 'auto'>
type CandidateBucket = { items: CandidateComparison[]; busy: boolean; error: string; searched: boolean; query: string }
type KugouBucket = { items: KugouSearchItem[]; busy: boolean; error: string; searched: boolean; query: string }
const emptyCandidateBucket = (): CandidateBucket => ({ items: [], busy: false, error: '', searched: false, query: '' })
const emptyKugouBucket = (): KugouBucket => ({ items: [], busy: false, error: '', searched: false, query: '' })
const props = defineProps<{ reference?: TrackReference; candidate?: SourceCandidate; locals?: LocalTrack[]; kugouLoggedIn?: boolean; neteaseLoggedIn?: boolean; provider?: 'netease'|'kugou'; originalTrack?: Track | null }>()
const preferKugou = computed(() => props.provider !== 'netease' && props.kugouLoggedIn)
const emit = defineEmits<{ close: []; checked: [reference: TrackReference, result: MatchResult]; acted: [] }>()
const match = ref<MatchResult | null>(null), selected = ref<SourceCandidate | null>(null), resource = ref<ResourceCheck | null>(null)
const selectedExplicitly = ref(false)
const busy = ref(false), resourceBusy = ref(false), error = ref('')
const actionBusy = ref(false), localSelection = ref(''), extraQuery = ref('')
const searchSource = ref<ManualSource>('gd')
const kugouBucket = ref<KugouBucket>(emptyKugouBucket())
const neteaseBucket = ref<CandidateBucket>(emptyCandidateBucket())
const gdBucket = ref<CandidateBucket>(emptyCandidateBucket())
const resourceSection = ref<HTMLElement | null>(null), resourceResult = ref<HTMLElement | null>(null)
let generation = 0, resourceGeneration = 0
const sourceRequestGen: Record<ManualSource, number> = { kugou: 0, netease: 0, gd: 0 }
function defaultSearchSource(): ManualSource {
  if (preferKugou.value) return 'kugou'
  if (props.neteaseLoggedIn) return 'netease'
  return 'gd'
}
const sourceLabel = (value: ManualSource): string => value === 'kugou' ? '酷狗' : value === 'netease' ? '网易云官方' : 'GD 网易云'
const activeListTitle = computed(() => searchSource.value === 'kugou' ? '酷狗候选版本' : searchSource.value === 'netease' ? '网易云官方候选' : 'GD 网易云候选')
const activeBucket = computed(() => searchSource.value === 'kugou' ? kugouBucket.value : searchSource.value === 'netease' ? neteaseBucket.value : gdBucket.value)
const activeBusy = computed(() => activeBucket.value.busy)
const activeError = computed(() => activeBucket.value.error)
const activeComparisons = computed(() => {
  if (searchSource.value === 'kugou') return []
  const items = searchSource.value === 'netease' ? neteaseBucket.value.items : gdBucket.value.items
  const chosen = selected.value ? candidateKey(selected.value) : null
  const rank = { matched: 0, review: 1, rejected: 2 }
  return [...items].sort((a, b) =>
    Number(candidateKey(b.candidate) === chosen) - Number(candidateKey(a.candidate) === chosen) ||
    rank[a.decision] - rank[b.decision] || a.reasons.length - b.reasons.length ||
    (a.durationDifferenceMs ?? Infinity) - (b.durationDifferenceMs ?? Infinity)
  )
})
const showSelected = computed(() => Boolean(selected.value && (searchSource.value !== 'kugou' || selectedExplicitly.value)))
const label = computed(() => match.value?.status === 'candidate_matched' ? '候选已匹配' : match.value?.status === 'not_found' ? '未找到候选' : '需要对照版本')
function qualityLabel(value: ResourceCheck): string {
  return value.returnedQualityCode === 999 ? '接口标记 24bit 无损' : value.returnedQualityCode === 740 ? '接口标记 16bit 无损' :
    value.returnedBitrateKbps ? '接口返回 ' + value.returnedBitrateKbps + ' kbps' : '接口音质待确认'
}
function duration(value: number | null | undefined): string { return value == null ? '时长待补充' : Math.floor(value / 60000) + ':' + String(Math.floor(value / 1000) % 60).padStart(2, '0') + ' · ' + (value / 1000).toFixed(3) + ' 秒' }
function queryFromTrack(track: Track | null | undefined): string {
  if (!track) return ''
  const title = (track.title ?? track.filename ?? '').trim()
  const artist = (track.artist ?? '').split(/[、，,/]+/)[0]?.trim() ?? ''
  return `${title} ${artist}`.trim().slice(0, 180)
}
function toComparisons(candidates: SourceCandidate[]): CandidateComparison[] {
  const originalDuration = match.value?.original.durationMs ?? props.originalTrack?.durationMs ?? null
  return candidates.map(candidate => ({
    candidate,
    decision: 'review' as const,
    reasons: [],
    durationDifferenceMs: originalDuration != null && candidate.durationMs != null ? Math.abs(candidate.durationMs - originalDuration) : null
  }))
}
function bucketFor(source: ManualSource): KugouBucket | CandidateBucket {
  return source === 'kugou' ? kugouBucket.value : source === 'netease' ? neteaseBucket.value : gdBucket.value
}
async function fetchSource(source: ManualSource, keyword: string, force = false, current = generation): Promise<void> {
  const trimmed = keyword.trim()
  if (!trimmed) return
  if (source === 'netease' && !props.neteaseLoggedIn) return
  const reqGen = ++sourceRequestGen[source]
  if (source === 'kugou') {
    kugouBucket.value = { ...kugouBucket.value, busy: true, error: '', query: trimmed }
  } else if (source === 'netease') {
    neteaseBucket.value = { ...neteaseBucket.value, busy: true, error: '', query: trimmed }
  } else {
    gdBucket.value = { ...gdBucket.value, busy: true, error: '', query: trimmed }
  }
  try {
    const result = await window.suMusic.searchOnline({ query: trimmed, page: 1, pageSize: 20, refresh: force, source })
    if (current !== generation || reqGen !== sourceRequestGen[source]) return
    if (result.ok) {
      if (source === 'kugou') {
        const items = result.value.sourceKind === 'kugou' ? (result.value.kugouItems ?? []) : []
        kugouBucket.value = { items, busy: false, error: items.length ? '' : '酷狗未找到匹配候选。', searched: true, query: trimmed }
      } else {
        const items = toComparisons(result.value.candidates)
        const next: CandidateBucket = { items, busy: false, error: items.length ? '' : `${sourceLabel(source)}未找到匹配候选。`, searched: true, query: trimmed }
        if (source === 'netease') neteaseBucket.value = next
        else gdBucket.value = next
      }
    } else {
      const message = result.error.message
      if (source === 'kugou') kugouBucket.value = { items: [], busy: false, error: message, searched: true, query: trimmed }
      else if (source === 'netease') neteaseBucket.value = { items: [], busy: false, error: message, searched: true, query: trimmed }
      else gdBucket.value = { items: [], busy: false, error: message, searched: true, query: trimmed }
    }
  } catch {
    if (current !== generation || reqGen !== sourceRequestGen[source]) return
    const message = '搜索未能完成，请重试。'
    if (source === 'kugou') kugouBucket.value = { items: [], busy: false, error: message, searched: true, query: trimmed }
    else if (source === 'netease') neteaseBucket.value = { items: [], busy: false, error: message, searched: true, query: trimmed }
    else gdBucket.value = { items: [], busy: false, error: message, searched: true, query: trimmed }
  }
}
async function load(force = false): Promise<void> {
  const current = ++generation; resourceGeneration++
  sourceRequestGen.kugou++; sourceRequestGen.netease++; sourceRequestGen.gd++
  resource.value = null; resourceBusy.value = false; match.value = null; selected.value = props.candidate ?? null; selectedExplicitly.value = Boolean(props.candidate); error.value = ''
  kugouBucket.value = emptyKugouBucket(); neteaseBucket.value = emptyCandidateBucket(); gdBucket.value = emptyCandidateBucket()
  searchSource.value = defaultSearchSource(); extraQuery.value = ''; localSelection.value = ''
  busy.value = Boolean(props.reference)
  if (!props.reference) return
  const reference = { ...props.reference }
  const initialQuery = queryFromTrack(props.originalTrack)
  if (initialQuery) extraQuery.value = initialQuery
  if (searchSource.value === 'kugou' && initialQuery) void fetchSource('kugou', initialQuery, force, current)
  try {
    const result = await window.suMusic.matchTrack(reference, force)
    if (current !== generation) return
    if (result.ok) {
      match.value = result.value
      const fallbackQuery = queryFromTrack(result.value.original) || (result.value.original.title ?? result.value.original.filename ?? '').slice(0, 180)
      if (!extraQuery.value) extraQuery.value = fallbackQuery
      const origin = result.value.searchOrigin
      if (origin === 'netease_official' && !neteaseBucket.value.searched && !neteaseBucket.value.busy) {
        neteaseBucket.value = { items: result.value.candidates, busy: false, error: '', searched: true, query: extraQuery.value.trim() }
      } else if ((origin === 'gd' || (!origin && !props.neteaseLoggedIn)) && !gdBucket.value.searched && !gdBucket.value.busy) {
        gdBucket.value = { items: result.value.candidates, busy: false, error: '', searched: true, query: extraQuery.value.trim() }
      }
      if (searchSource.value === 'kugou' && !kugouBucket.value.searched && !kugouBucket.value.busy && extraQuery.value.trim()) {
        void fetchSource('kugou', extraQuery.value.trim(), force, current)
      } else if (searchSource.value === 'netease' && !neteaseBucket.value.searched && !neteaseBucket.value.busy && extraQuery.value.trim()) {
        void fetchSource('netease', extraQuery.value.trim(), force, current)
      } else if (searchSource.value === 'gd' && !gdBucket.value.searched && !gdBucket.value.busy && extraQuery.value.trim()) {
        void fetchSource('gd', extraQuery.value.trim(), force, current)
      }
      if (!selectedExplicitly.value) {
        selected.value = result.value.candidates.find(item => candidateKey(item.candidate) === result.value.automaticCandidate)?.candidate ?? null
      }
      emit('checked', reference, result.value)
    } else error.value = `自动候选匹配未完成：${result.error.message}`
  } catch { if (current === generation) error.value = '自动候选匹配未完成。' }
  finally { if (current === generation) busy.value = false }
}
function pickSearchSource(source: ManualSource): void {
  if (source === 'netease' && !props.neteaseLoggedIn) return
  if (searchSource.value === source) return
  searchSource.value = source
  error.value = ''
  const keyword = extraQuery.value.trim()
  const bucket = bucketFor(source)
  if (keyword && !bucket.busy && (!bucket.searched || bucket.query !== keyword || Boolean(bucket.error && !bucket.items.length))) {
    void fetchSource(source, keyword, false, generation)
  }
}
async function act(command: PlayerCommand): Promise<void> { actionBusy.value = true; error.value = ''; try { const result = await window.suMusic.playerCommand(validatePlayerCommand(command)); if (result.ok) { emit('acted'); emit('close') } else error.value = result.error.message } catch { error.value = '播放选择未能完成，请重试。' } finally { actionBusy.value = false } }
function choose(persistence: 'once' | 'remember'): void { if (!selected.value) return; const candidate: CandidateId = { providerId: selected.value.providerId, sourceId: selected.value.sourceId, trackId: selected.value.trackId }; void act(props.reference ? { type: 'choose', reference: props.reference, candidate, persistence } : { type: 'play', target: { kind: 'candidate', candidate } }) }
async function linkFile(): Promise<void> { if (!props.reference) return; actionBusy.value = true; error.value = ''; const reference = { ...props.reference }; try { const result = await window.suMusic.importLocal(reference); if (!result.ok) error.value = result.error.message; else if (result.value.length) { emit('acted'); await act({ type: 'play', target: { kind: 'original', reference } }) } } catch { error.value = '本地文件未能关联，请重试。' } finally { actionBusy.value = false } }
async function extraSearch(): Promise<void> {
  const keyword = extraQuery.value.trim()
  if (!keyword) return
  error.value = ''
  await fetchSource(searchSource.value, keyword, false, generation)
}
async function select(candidate: SourceCandidate): Promise<void> { resourceGeneration++; resourceBusy.value = false; selected.value = candidate; selectedExplicitly.value = true; resource.value = null; error.value = ''; await nextTick(); resourceSection.value?.scrollIntoView({ block: 'nearest' }) }
async function inspect(force = false): Promise<void> {
  if (!selected.value || resourceBusy.value) return
  const current = ++resourceGeneration, item = selected.value
  const id: CandidateId = { providerId: item.providerId, sourceId: item.sourceId, trackId: item.trackId }
  resourceBusy.value = true; error.value = ''
  try {
    const result = await window.suMusic.checkResource(id, force)
    if (current !== resourceGeneration) return
    if (result.ok) { resource.value = result.value; await nextTick(); resourceResult.value?.scrollIntoView({ block: 'nearest' }) } else error.value = result.error.message
  } catch { if (current === resourceGeneration) error.value = '资源检查未能完成，请重试。' }
  finally { if (current === resourceGeneration) resourceBusy.value = false }
}
const reasonCopy: Record<string, string> = { RESOURCE_UNAVAILABLE: '音源暂未提供此版本。', RESOURCE_URL_INVALID: '未获得可检查的资源地址。', RESOURCE_NOT_AUDIO: '返回内容不是可确认的音频。', RESOURCE_RANGE_INVALID: '资源范围读取未完成。', SOURCE_HTTP_ERROR: '音源资源服务出错，暂时不可用。', SOURCE_TIMEOUT: '音源资源服务读取超时。', SOURCE_NETWORK_ERROR: '音源资源服务暂时无法连接。' }
watch(() => [props.provider,props.neteaseLoggedIn,props.kugouLoggedIn,props.reference?.collectionId, props.reference?.position, props.candidate?.trackId], () => { void load() }, { immediate: true })
</script>
<template>
  <aside class="version-panel" aria-label="歌曲版本对照" data-version-panel>
    <header class="queue-heading"><div><p class="eyebrow">VERSION COMPARISON</p><h2>版本对照</h2></div><button class="icon-button" aria-label="关闭版本对照" @click="emit('close')"><Icon name="close" /></button></header>
    <p v-if="busy || activeBusy" class="source-note" role="status">正在搜索…</p>
    <p v-if="error" class="inline-warning" role="alert">{{ error }}</p>
    <section v-if="match" class="original-summary"><p class="eyebrow">原始曲目 · 第 {{ match.original.position }} 首</p><h3>{{ match.original.title || match.original.filename }}</h3><p>{{ match.original.artist || '歌手资料缺失' }}</p><p>{{ match.original.album || '专辑资料缺失' }}</p><p>{{ duration(match.original.durationMs) }}</p><div class="comparison-status" data-match-status>{{ label }}</div><button class="button" :disabled="busy" @click="load(true)">重新核对候选</button></section>
    <section v-if="showSelected && selected" ref="resourceSection" class="resource-summary"><p class="eyebrow">当前对照候选</p><h3>{{ selected.title }}</h3><p>{{ selected.artists.join('、') }}</p><p>{{ selected.album || '专辑资料缺失' }} · {{ duration(selected.durationMs) }}</p><div class="version-play-actions"><button v-if="props.reference" class="button primary" :disabled="actionBusy" data-use-remember @click="choose('remember')">选定并播放</button><button class="button" :class="{ primary: !props.reference }" :disabled="actionBusy" data-use-once @click="choose('once')">{{ props.reference ? '仅试听' : '播放此版本' }}</button><button v-if="!props.reference" class="button" :disabled="actionBusy" @click="act({ type: 'enqueue', target: { kind: 'candidate', candidate: { providerId: selected.providerId, sourceId: selected.sourceId, trackId: selected.trackId } }, placement: 'end' })">加入队列</button></div><button class="button" :disabled="resourceBusy" data-resource-check @click="inspect(Boolean(resource))">{{ resourceBusy ? '正在检查…' : resource ? '重新检查资源' : '检查资源' }}</button><div v-if="resource" ref="resourceResult" class="resource-result" data-resource-result><p class="source-note" data-checked-source>检查音源：{{ resource.checkedSource === 'netease_official' ? '网易云官方' : 'GD 音乐台 · 网易云' }}</p><h3>{{ resource.status === 'readable' ? '资源可读（局部检查）' : resource.status === 'unverified' ? '资源尚未确认' : '资源暂不可用' }}</h3><p v-if="resource.format">{{ resource.format }} · {{ qualityLabel(resource) }}</p><p v-if="resource.verifiedBitrateKbps" class="source-note">局部音频帧 {{ resource.verifiedBitrateKbps }} kbps<span v-if="resource.sampleRateHz"> · {{ resource.sampleRateHz / 1000 }} kHz</span></p><p v-if="resource.reason">{{ reasonCopy[resource.reason] || resource.reason }}</p><details class="resource-diagnostics"><summary>查看检查详情</summary><dl><div><dt>检查时间</dt><dd>{{ new Date(resource.checkedAt).toLocaleString('zh-CN') }}</dd></div><div><dt>读取字节</dt><dd>{{ resource.inspectedBytes.toLocaleString() }}</dd></div><div><dt>HTTP 总字节</dt><dd>{{ resource.totalBytes?.toLocaleString() || '未知' }}</dd></div><div><dt>接口 size 原值</dt><dd>{{ resource.reportedSize?.toLocaleString() || '未知' }}（单位待核对）</dd></div><div><dt>范围请求</dt><dd>{{ resource.rangeSupported === true ? '支持' : resource.rangeSupported === false ? '未按范围返回' : '未确认' }}</dd></div></dl></details></div></section>
    <form v-if="match || props.kugouLoggedIn || props.neteaseLoggedIn || props.reference" class="extra-version-search" @submit.prevent="extraSearch">
      <h3>按音源查找版本</h3>
      <div class="version-source-picker" role="group" aria-label="选择搜索音源" data-version-source-select>
        <button type="button" class="button" :class="{ active: searchSource === 'kugou' }" :aria-pressed="searchSource === 'kugou'" data-version-source="kugou" @click="pickSearchSource('kugou')">酷狗</button>
        <button type="button" class="button" :class="{ active: searchSource === 'netease' }" :aria-pressed="searchSource === 'netease'" :disabled="!props.neteaseLoggedIn" :title="props.neteaseLoggedIn ? '使用已登录网易云官方搜索' : '需先扫码登录网易云'" data-version-source="netease" @click="pickSearchSource('netease')">网易云官方</button>
        <button type="button" class="button" :class="{ active: searchSource === 'gd' }" :aria-pressed="searchSource === 'gd'" data-version-source="gd" @click="pickSearchSource('gd')">GD 网易云</button>
      </div>
      <input v-model="extraQuery" maxlength="200" aria-label="补充版本搜索关键词" placeholder="歌名、歌手或版本" />
      <button class="button" :disabled="activeBusy || !extraQuery.trim()">{{ activeBusy ? '正在搜索…' : `在${sourceLabel(searchSource)}中搜索` }}</button>
      <p v-if="activeError" class="inline-warning" role="alert">{{ activeError }}</p>
    </form>
    <section v-if="searchSource === 'kugou' && kugouBucket.items.length" class="candidate-list" data-kugou-candidate-list>
      <h3>{{ activeListTitle }} <span>{{ kugouBucket.items.length }}</span></h3>
      <article v-for="item in kugouBucket.items" :key="item.id" class="comparison-candidate" data-kugou-candidate>
        <h3>{{ item.title }}</h3>
        <p>{{ item.artists.join('、') || '歌手资料缺失' }}</p>
        <p>{{ item.album || '专辑资料缺失' }}</p>
        <p>{{ duration(item.durationMs) }}</p>
        <div class="version-play-actions">
          <button class="button primary" :disabled="actionBusy" @click="act({ type: 'play', target: { kind: 'kugou_search', id: item.id } })">播放此版本</button>
          <button class="button" :disabled="actionBusy" @click="act({ type: 'enqueue', target: { kind: 'kugou_search', id: item.id }, placement: 'next' })">下一首播放</button>
          <button v-if="props.reference" class="button" :disabled="actionBusy" data-use-kugou-remember @click="act({type:'choose_kugou',reference:props.reference,id:item.id,persistence:'remember'})">选定并播放</button>
          <button v-if="props.reference" class="button" :disabled="actionBusy" data-use-kugou-once @click="act({type:'choose_kugou',reference:props.reference,id:item.id,persistence:'once'})">仅试听</button>
        </div>
      </article>
    </section>
    <section v-else-if="searchSource !== 'kugou' && (activeComparisons.length || activeBucket.searched)" class="candidate-list">
      <h3>{{ activeListTitle }} <span>{{ activeComparisons.length }}</span></h3>
      <article v-for="item in activeComparisons" :key="candidateKey(item.candidate)" :data-candidate-id="candidateKey(item.candidate)" class="comparison-candidate" :class="{ chosen: selected && candidateKey(selected) === candidateKey(item.candidate) }">
        <h3>{{ item.candidate.title }}</h3>
        <p>{{ item.candidate.artists.join('、') || '歌手资料缺失' }}</p>
        <p>{{ item.candidate.album || '专辑资料缺失' }}</p>
        <p>{{ duration(item.candidate.durationMs) }}</p>
        <p v-if="item.durationDifferenceMs !== null" class="source-note">与原始时长相差 {{ (item.durationDifferenceMs / 1000).toFixed(3) }} 秒</p>
        <p v-for="reason in item.reasons" :key="reason" class="comparison-reason">{{ reason }}</p>
        <button class="button" :aria-pressed="selected ? candidateKey(selected) === candidateKey(item.candidate) : false" @click="select(item.candidate)">对照此候选</button>
      </article>
    </section>
    <section v-if="props.reference" class="local-version-options"><h3>原版与本地文件</h3><div class="version-play-actions"><button class="button" :disabled="actionBusy" data-restore-original @click="act({ type: 'restore_original', reference: props.reference! })">恢复原版</button><button class="button" :disabled="actionBusy" data-link-local @click="linkFile">关联本地文件并播放</button></div><div v-if="locals?.some(item => !item.missing)" class="local-association"><select v-model="localSelection" aria-label="选择已有本地音乐"><option value="">选择已有本地音乐</option><option v-for="item in locals.filter(value => !value.missing)" :key="item.id" :value="item.id">{{ item.name }} · {{ item.format }}</option></select><button class="button" :disabled="!localSelection || actionBusy" @click="act({ type: 'link_local', reference: props.reference!, localId: localSelection })">关联并播放</button></div></section>
  </aside>
</template>
