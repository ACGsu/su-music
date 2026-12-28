<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch } from 'vue'
import type { KugouSearchItem, OnlineSearchResult, SourceCandidate } from '../../shared/music.ts'
import Icon from './Icon.vue'
import type { PlaybackTarget } from '../../shared/playback.ts'

type SearchRow =
  | { kind: 'kugou'; key: string; item: KugouSearchItem }
  | { kind: 'gd'; key: string; item: SourceCandidate; origin: 'netease_official'|'gd' }

const props = defineProps<{ request?: { id: number; query: string } | null }>()
const emit = defineEmits<{
  play: [target: PlaybackTarget]
  next: [target: PlaybackTarget]
}>()

const query = ref('')
const submittedQuery = ref('')
const busy = ref(false)
const loadingMore = ref(false)
const error = ref('')
const searched = ref(false)
const results = ref<SearchRow[]>([])
const page = ref(1)
const hasMore = ref(false)
const fromCache = ref(false)
const metadataWarning = ref<string | null>(null)
const seenIds = new Set<string>()
const sentinel = ref<HTMLElement | null>(null)

let generation = 0
let observer: IntersectionObserver | null = null

function duration(value: number | null): string {
  return value === null ? '时长待补充' : Math.floor(value / 60000) + ':' + String(Math.floor(value / 1000) % 60).padStart(2, '0')
}

function rowTarget(row: SearchRow): PlaybackTarget {
  return row.kind === 'kugou'
    ? { kind: 'kugou_search', id: row.item.id }
    : { kind: 'candidate', candidate: { providerId: row.item.providerId, sourceId: row.item.sourceId, trackId: row.item.trackId } }
}

async function search(force = false, keyword = query.value): Promise<void> {
  const trimmed = keyword.trim()
  if (!trimmed) return
  const current = ++generation
  submittedQuery.value = trimmed
  busy.value = true
  loadingMore.value = false
  searched.value = true
  fromCache.value = false
  metadataWarning.value = null
  error.value = ''
  page.value = 1
  results.value = []
  seenIds.clear()
  hasMore.value = false

  try {
    const result = await window.suMusic.searchOnline({ query: trimmed, page: 1, pageSize: 20, refresh: force })
    if (current !== generation) return
    if (result.ok) {
      handlePageResults(result.value)
      void window.suMusic.addSearchHistory(trimmed)
    } else {
      error.value = result.error.message
    }
    searched.value = true
  } catch {
    if (current === generation) error.value = '搜索未能完成，请稍后重试。'
  } finally {
    if (current === generation) busy.value = false
  }
}

async function loadNextPage(): Promise<void> {
  const trimmed = submittedQuery.value
  if (!trimmed || !hasMore.value || busy.value || loadingMore.value) return
  const current = generation
  const nextPage = page.value + 1
  loadingMore.value = true
  error.value = ''

  try {
    const result = await window.suMusic.searchOnline({ query: trimmed, page: nextPage, pageSize: 20, refresh: false })
    if (current !== generation) return
    if (result.ok) {
      page.value = nextPage
      handlePageResults(result.value)
    } else {
      error.value = result.error.message
    }
  } catch {
    if (current === generation) error.value = '加载更多失败，请重试。'
  } finally {
    if (current === generation) loadingMore.value = false
  }
}

function handlePageResults(data: OnlineSearchResult): void {
  fromCache.value = data.fromCache
  metadataWarning.value = data.metadataWarning

  let pageCount = 0
  let newCount = 0
  if (data.sourceKind === 'kugou' && data.kugouItems) {
    pageCount = data.kugouItems.length
    for (const item of data.kugouItems) {
      const key = 'kg:' + item.id
      if (!seenIds.has(key)) {
        seenIds.add(key)
        results.value.push({ kind: 'kugou', key, item })
        newCount++
      }
    }
  } else {
    pageCount = data.candidates.length
    for (const item of data.candidates) {
      const key = 'gd:' + item.trackId
      if (!seenIds.has(key)) {
        seenIds.add(key)
        results.value.push({ kind: 'gd', key, item, origin: data.searchOrigin==='netease_official'?'netease_official':'gd' })
        newCount++
      }
    }
  }

  // Stop if less than 20 items in page, or no new items added, or hasMore is false
  if (pageCount < 20 || newCount === 0 || !data.hasMore) {
    hasMore.value = false
  } else {
    hasMore.value = true
  }
}

function retry(): void {
  error.value = ''
  if (results.value.length === 0) {
    void search(false, submittedQuery.value)
  } else {
    void loadNextPage()
  }
}

watch(() => props.request?.id, () => {
  if (props.request?.query.trim()) {
    query.value = props.request.query.trim()
    void search(false)
  }
}, { immediate: true })

onMounted(() => {
  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && hasMore.value && !busy.value && !loadingMore.value && !error.value) {
        void loadNextPage()
      }
    }, { rootMargin: '100px' })

    if (sentinel.value) observer.observe(sentinel.value)
  }
})

onUnmounted(() => {
  generation++
  if (observer) {
    observer.disconnect()
    observer = null
  }
})

watch(sentinel, (el) => {
  if (observer) {
    observer.disconnect()
    if (el) observer.observe(el)
  }
})
</script>

<template>
  <div class="source-search">
    <form class="song-search-form" @submit.prevent="search(false)">
      <input
        v-model="query"
        maxlength="200"
        placeholder="输入歌名或歌手，按回车搜索"
        aria-label="歌曲搜索关键词"
        data-song-query
      />
      <button class="button primary" :disabled="!query.trim()" data-song-search>
        {{ busy ? '正在搜索…' : '搜索' }}
      </button>
      <button v-if="searched" type="button" class="button" :disabled="!query.trim()" @click="search(true)">
        重新查询
      </button>
    </form>

    <p v-if="error && !results.length" class="inline-warning" role="alert">{{ error }}</p>
    <p v-else-if="busy" class="source-note" role="status">正在查找并补全候选资料…</p>
    <p v-if="searched && !busy" class="source-note">
      {{ fromCache ? '显示已缓存的搜索记录。' : '已更新搜索记录。' }} {{ metadataWarning || '' }}
    </p>

    <div v-if="searched && results.length" class="search-results">
      <article
        v-for="row in results"
        :key="row.key"
        class="song-result"
        data-online-result
      >
        <div>
          <h3>{{ row.item.title }}</h3>
          <p>{{ row.item.artists.join('、') || '歌手资料缺失' }} · {{ duration(row.item.durationMs) }}</p>
          <p class="source-note album-text" :title="row.item.album || '专辑资料缺失'">{{ row.item.album || '专辑资料缺失' }}</p>
          <p class="source-note">{{ row.kind==='kugou'?'酷狗':row.origin==='netease_official'?'网易云官方':'GD 音乐台 · 网易云' }}</p>
          <p v-if="row.kind === 'gd' && !row.item.metadataComplete" class="source-note">资料待核对</p>
        </div>
        <div class="playback-actions">
          <button class="button" @click="emit('play', rowTarget(row))">
            <Icon name="play" />播放
          </button>
          <button class="button" :aria-label="'下一首播放 '+row.item.title" data-search-next @click="emit('next', rowTarget(row))"><Icon name="play-next" />下一首播放</button>
        </div>
      </article>

      <div v-if="error" class="search-retry">
        <p class="inline-warning" role="alert">{{ error }}</p>
        <button class="button primary search-retry-button" @click="retry">重新加载</button>
      </div>

      <div v-else-if="hasMore" ref="sentinel" class="search-sentinel">
        {{ loadingMore ? '正在加载更多…' : '滑动加载更多' }}
      </div>
      <p v-else class="source-note search-sentinel">已加载全部相关结果（共 {{ results.length }} 首）</p>
    </div>

    <p v-else-if="searched && !results.length && !busy && !error" class="empty-inline">
      没有找到相关候选。
    </p>

    <p v-if="!searched && !busy" class="empty-inline">
      输入关键词后提交搜索，每页 20 首。
    </p>
  </div>
</template>
