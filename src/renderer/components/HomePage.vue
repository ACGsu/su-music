<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import TrackArtwork from './TrackArtwork.vue'
import type { Collection, Page } from '../../shared/contracts.ts'
import type { DailyRecommendations, DailyTrackItem } from '../../shared/daily.ts'
import type { TrackReference } from '../../shared/music.ts'
import type { PlayerCommand, PlayerState } from '../../shared/playback.ts'

const props = defineProps<{
  collections: Collection[]
  positionCount: number
  pinned: Collection[]
  issueCount: number
  player: PlayerState | null
  refreshKey: string
}>()

const emit = defineEmits<{
  command: [value: PlayerCommand]
  openCollection: [item: Collection]
  navigate: [page: Page]
}>()

const view = ref<'overview' | 'daily'>('overview')
const daily = ref<DailyRecommendations | null>(null)
const loading = ref(false)
const refreshing = ref(false)
const error = ref('')
const artworkRevision = ref(0)
const leadCoverRaw = ref<string | null>(null)
const leadCoverFailed = ref(false)
let generation = 0
let leadCoverGeneration = 0
let active = true

const currentReference = computed(() => {
  const current = props.player?.queue.find(item => item.id === props.player?.currentId)
  return current?.target.kind === 'original' ? current.target.reference : props.player?.now?.reference ?? null
})

function isCurrentTrack(refItem: TrackReference): boolean {
  const current = currentReference.value
  return Boolean(current && current.collectionId === refItem.collectionId && current.position === refItem.position)
}

const displayDate = computed(() => {
  const raw = daily.value?.date
  if (raw && /^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw.replaceAll('-', '.')
  const now = new Date()
  return `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`
})

const dayOfMonth = computed(() => {
  const raw = daily.value?.date
  if (raw && /^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw.slice(8, 10)
  return String(new Date().getDate()).padStart(2, '0')
})

const monthShort = computed(() => {
  const names = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
  const raw = daily.value?.date
  const idx = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? Number(raw.slice(5, 7)) - 1 : new Date().getMonth()
  return names[idx] ?? 'DEC'
})

const trackCount = computed(() => daily.value?.items.length ?? 0)
const batchLabel = computed(() => `BATCH #${String((daily.value?.batch ?? 0) + 1).padStart(2, '0')}`)
const leadTrack = computed(() => daily.value?.items[0] ?? null)
const leadTrackKey = computed(() => {
  const track = leadTrack.value
  return track ? `${track.reference.collectionId}:${track.reference.position}` : ''
})
const leadCoverUrl = computed(() => {
  const value = leadCoverRaw.value
  return !leadCoverFailed.value && typeof value === 'string' && /^su-music:\/\/app\/artwork\/[a-f0-9]{64}\.jpg$/.test(value)
    ? value
    : null
})

async function loadLeadCover(): Promise<void> {
  const track = leadTrack.value
  const serial = ++leadCoverGeneration
  leadCoverFailed.value = false
  if (!track) {
    leadCoverRaw.value = null
    return
  }
  try {
    const result = await window.suMusic.getTrackArtwork({
      collectionId: track.reference.collectionId,
      position: track.reference.position
    })
    if (!active || serial !== leadCoverGeneration) return
    leadCoverRaw.value = result.ok ? result.value?.url ?? null : null
  } catch {
    if (active && serial === leadCoverGeneration) leadCoverRaw.value = null
  }
}

async function loadDaily(): Promise<void> {
  const serial = ++generation
  loading.value = true
  error.value = ''
  try {
    const result = await window.suMusic.getDailyRecommendations()
    if (!active || serial !== generation) return
    if (result.ok) {
      daily.value = result.value
      artworkRevision.value++
    } else {
      error.value = result.error.message
    }
  } catch {
    if (active && serial === generation) error.value = '每日推荐暂时无法读取，请稍后重试。'
  } finally {
    if (active && serial === generation) loading.value = false
  }
}

async function refreshDaily(): Promise<void> {
  if (refreshing.value || loading.value) return
  const serial = ++generation
  refreshing.value = true
  error.value = ''
  try {
    const result = await window.suMusic.refreshDailyRecommendations()
    if (!active || serial !== generation) return
    if (result.ok) {
      daily.value = result.value
      artworkRevision.value++
    } else {
      error.value = result.error.message
    }
  } catch {
    if (active && serial === generation) error.value = '换一批未能完成，请稍后重试。'
  } finally {
    if (active && serial === generation) refreshing.value = false
  }
}

function playAll(startIndex = 0): void {
  const items = daily.value?.items
  if (!items || !items.length) return
  const references = items.map(item => ({ collectionId: item.reference.collectionId, position: item.reference.position }))
  emit('command', {
    type: 'play_references',
    references,
    index: Math.max(0, Math.min(startIndex, references.length - 1)),
    skipUnavailable: true
  })
}

function toggleTrack(item: DailyTrackItem, index: number): void {
  if (isCurrentTrack(item.reference)) {
    emit('command', { type: 'control', action: props.player?.desiredPlaying ? 'pause' : 'resume' })
  } else {
    playAll(index)
  }
}

function enqueueNext(item: DailyTrackItem): void {
  emit('command', {
    type: 'enqueue',
    target: { kind: 'original', reference: { collectionId: item.reference.collectionId, position: item.reference.position } },
    placement: 'next'
  })
}

watch([leadTrackKey, artworkRevision], ([key], [prevKey]) => {
  if (key !== prevKey) leadCoverRaw.value = null
  void loadLeadCover()
})

watch(() => props.refreshKey, () => {
  void loadDaily()
})

onMounted(() => {
  void loadDaily()
})

onBeforeUnmount(() => {
  active = false
})
</script>

<template>
  <section class="page home-page" :data-home-view="view">
    <div v-if="error" class="error-banner" role="alert">
      <span>{{ error }}</span>
      <button class="icon-button" aria-label="关闭提示" @click="error = ''"><Icon name="close" /></button>
    </div>

    <!-- Home Overview: Showcase Hero + Console Hairline Grid -->
    <template v-if="view === 'overview'">
      <div class="home-hero">
        <span class="deco-giant-number" aria-hidden="true">01</span>
        <span class="deco-corner-bracket tl" aria-hidden="true"></span>
        <span class="deco-corner-bracket br" aria-hidden="true"></span>

        <div class="home-hero-copy">
          <div class="home-hero-meta">
            <span class="deco-coord-active">{{ displayDate }}</span>
            <span class="home-accent-tick" aria-hidden="true"></span>
            <span class="deco-coord">DAILY MIX · {{ batchLabel }}</span>
          </div>

          <div class="home-wordmark">
            <h1 class="home-wordmark-solid">SU MUSIC</h1>
            <span class="home-wordmark-outline" aria-hidden="true">DAILY DISPATCH</span>
          </div>

          <p v-if="(loading && !daily) || !trackCount" class="home-hero-desc">
            <template v-if="loading && !daily">正在准备今日推荐…</template>
            <template v-else>
              连接酷狗或网易云账号并同步歌单后，每日将为你自动生成 30 首本地智能推荐。
            </template>
          </p>

          <div class="home-hero-actions">
            <button
              v-if="trackCount > 0"
              class="button primary"
              data-home-play-daily
              @click="playAll(0)"
            >
              <Icon name="play" />播放今日推荐
            </button>
            <button
              v-else
              class="button primary"
              data-home-open-settings
              @click="emit('navigate', 'settings')"
            >
              前往账号设置<Icon name="arrow" />
            </button>

            <button
              class="button"
              :disabled="!trackCount"
              data-home-open-daily
              @click="view = 'daily'"
            >
              查看完整 {{ trackCount || 30 }} 首
            </button>

            <button
              class="button"
              :disabled="refreshing || loading || !trackCount"
              data-home-refresh-daily
              @click="refreshDaily"
            >
              {{ refreshing ? '正在生成…' : '换一批' }}
            </button>
          </div>
        </div>

        <div class="home-hero-visual" aria-hidden="true">
          <div class="home-cover-stage">
            <div class="home-cover-shadow"></div>
            <div class="home-cover-frame" :class="{ 'has-cover': Boolean(leadCoverUrl) }">
              <img
                v-if="leadCoverUrl"
                :src="leadCoverUrl"
                alt=""
                class="home-cover-bg"
                decoding="async"
                data-home-cover-bg
                @error="leadCoverFailed = true"
              />
              <div class="home-cover-top">
                <span class="deco-coord">DAILY / MIX</span>
                <span class="home-cover-dot"></span>
              </div>
              <div class="home-cover-bottom">
                <span class="home-cover-day">{{ dayOfMonth }}</span>
                <span class="home-cover-sub">{{ monthShort }} · {{ trackCount }} TRACKS</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Lower Console Section: Library Overview + Pinned Collections only -->
      <div class="home-console-grid">
        <section class="home-console-panel home-stats-panel" aria-label="曲库总览">
          <div class="home-panel-head">
            <h2>曲库总览</h2>
            <span class="deco-coord" aria-hidden="true">SYS-STAT</span>
          </div>

          <div class="home-metrics">
            <div class="home-metric">
              <strong class="home-metric-value" data-home-collection-count>{{ collections.length }}</strong>
              <span class="home-metric-label">已同步歌单</span>
            </div>
            <div class="home-metric">
              <strong class="home-metric-value" data-home-position-count>{{ positionCount }}</strong>
              <span class="home-metric-label">曲目位置</span>
            </div>
          </div>

          <div class="home-review-row">
            <span class="home-review-label">待处理歌曲</span>
            <button
              v-if="issueCount > 0"
              class="ef-alert-hatch"
              data-home-open-review
              @click="emit('navigate', 'review')"
            >
              <span>{{ issueCount }} 待处理</span>
            </button>
            <button
              v-else
              class="home-review-ok"
              data-home-open-review
              @click="emit('navigate', 'review')"
            >
              0 项待处理
            </button>
          </div>
        </section>

        <section class="home-console-panel home-pins-panel" aria-label="常用置顶歌单">
          <div class="home-panel-head">
            <h2>常用置顶歌单</h2>
            <span class="deco-coord" aria-hidden="true">PINNED / {{ String(pinned.length).padStart(2, '0') }}</span>
          </div>

          <div v-if="pinned.length" class="home-pins-list" data-home-pinned-list>
            <button
              v-for="item in pinned"
              :key="item.id"
              class="home-pin-card"
              @click="emit('openCollection', item)"
            >
              <span class="home-pin-name">{{ item.name }}</span>
              <span class="home-pin-meta">{{ item.positionCount }} 首</span>
              <Icon name="arrow" />
            </button>
          </div>

          <div v-else class="home-pins-empty">
            <p>暂无置顶歌单，可在歌单详情右上角点击「置顶到侧栏」。</p>
            <button class="button" @click="emit('navigate', 'library')">浏览我的歌单<Icon name="arrow" /></button>
          </div>
        </section>
      </div>
    </template>

    <!-- Minimalist Daily Recommendations List View -->
    <template v-else>
      <div class="detail-actions">
        <button class="button back-button" data-daily-back @click="view = 'overview'">
          <Icon name="back" />返回主页
        </button>
      </div>

      <div class="daily-header">
        <div>
          <p class="eyebrow">DAILY RECOMMENDATIONS · {{ displayDate }} · {{ batchLabel }}</p>
          <h1>每日推荐</h1>
        </div>
        <div class="daily-header-actions">
          <button
            class="button primary"
            :disabled="!trackCount"
            data-daily-play-all
            @click="playAll(0)"
          >
            <Icon name="play" />播放全部
          </button>
          <button
            class="button"
            :disabled="refreshing || loading"
            data-daily-refresh
            @click="refreshDaily"
          >
            {{ refreshing ? '正在生成…' : '换一批' }}
          </button>
        </div>
      </div>

      <div v-if="daily?.items.length" class="daily-list" data-daily-list>
        <div
          v-for="(item, index) in daily.items"
          :key="`${item.reference.collectionId}:${item.reference.position}`"
          class="daily-row"
          :class="{ 'is-playing': isCurrentTrack(item.reference) }"
          data-daily-row
        >
          <span class="daily-index">{{ String(index + 1).padStart(2, '0') }}</span>
          <TrackArtwork
            :collection-id="item.reference.collectionId"
            :position="item.reference.position"
            :revision="artworkRevision"
          />
          <div class="daily-copy">
            <p class="daily-title" :title="item.title">{{ item.title }}</p>
            <p class="daily-artist" :title="item.artist || '歌手信息缺失'">{{ item.artist || '歌手信息缺失' }}</p>
          </div>
          <span class="daily-reason-tag" :data-reason="item.reason">{{ item.reasonLabel }}</span>
          <div class="daily-row-actions">
            <button
              class="icon-button"
              :aria-label="isCurrentTrack(item.reference) && player?.desiredPlaying ? '暂停' : '播放'"
              :title="isCurrentTrack(item.reference) && player?.desiredPlaying ? '暂停' : '播放'"
              data-daily-play-track
              @click="toggleTrack(item, index)"
            >
              <Icon :name="isCurrentTrack(item.reference) && player?.desiredPlaying ? 'pause' : 'play'" />
            </button>
            <button
              class="icon-button"
              aria-label="下一首播放"
              title="下一首播放"
              data-daily-next-track
              @click="enqueueNext(item)"
            >
              <Icon name="play-next" />
            </button>
          </div>
        </div>
      </div>

      <div v-else class="empty-inline">
        暂无可推荐曲目，请先连接账号并同步歌单。
      </div>
    </template>
  </section>
</template>

<style scoped>
.home-page {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

/* Showcase Hero */
.home-hero {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 240px;
  gap: 32px;
  padding: 28px 30px;
  border: 1px solid var(--line-light);
  background: var(--surface);
  overflow: hidden;
}

.home-hero-copy {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 18px;
  min-width: 0;
}

.home-hero-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.deco-coord-active {
  font: 11px Consolas, monospace;
  letter-spacing: 0.14em;
  color: var(--text);
  pointer-events: none;
  user-select: none;
}

.deco-coord {
  font: 10px Consolas, monospace;
  letter-spacing: 0.1em;
  color: var(--deco);
  pointer-events: none;
  user-select: none;
}

.home-accent-tick {
  width: 16px;
  height: 2px;
  background: var(--accent);
  pointer-events: none;
}

.deco-corner-bracket {
  position: absolute;
  width: 12px;
  height: 12px;
  border-color: var(--deco);
  border-style: solid;
  pointer-events: none;
}

.deco-corner-bracket.tl {
  top: 8px;
  left: 8px;
  border-width: 1px 0 0 1px;
}

.deco-corner-bracket.br {
  bottom: 8px;
  right: 8px;
  border-width: 0 1px 1px 0;
}

.deco-giant-number {
  position: absolute;
  top: -12px;
  right: 14px;
  font-family: Bahnschrift, "Arial Narrow", "Segoe UI", sans-serif;
  font-size: clamp(110px, 14vw, 180px);
  font-weight: 900;
  line-height: 0.9;
  color: transparent;
  -webkit-text-stroke: 1.5px var(--deco);
  opacity: 0.45;
  pointer-events: none;
  user-select: none;
}

.home-wordmark {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.home-wordmark-solid {
  font-family: Bahnschrift, "Arial Narrow", "Segoe UI", sans-serif;
  font-size: clamp(34px, 4.6vw, 56px);
  font-weight: 900;
  letter-spacing: 0.18em;
  line-height: 1.02;
  color: var(--heading);
  text-transform: uppercase;
}

.home-wordmark-outline {
  font-family: Bahnschrift, "Arial Narrow", "Segoe UI", sans-serif;
  font-size: clamp(16px, 2vw, 24px);
  font-weight: 800;
  letter-spacing: 0.22em;
  line-height: 1.1;
  color: transparent;
  -webkit-text-stroke: 1px var(--heading);
  opacity: 0.28;
  text-transform: uppercase;
  pointer-events: none;
  user-select: none;
}

.home-hero-desc {
  max-width: 560px;
  font-size: 13px;
  line-height: 1.75;
  color: var(--text);
}

.home-hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding-top: 4px;
}

/* 45° Corner-cut cover frame & hatch shadow (purely decorative) */
.home-hero-visual {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  pointer-events: none;
  user-select: none;
}

.home-cover-stage {
  position: relative;
  width: 210px;
  height: 210px;
}

.home-cover-shadow {
  position: absolute;
  inset: 0;
  transform: translate(10px, 10px);
  clip-path: polygon(0 0, calc(100% - 20px) 0, 100% 20px, 100% 100%, 20px 100%, 0 calc(100% - 20px));
  background: repeating-linear-gradient(
    -45deg,
    transparent,
    transparent 4px,
    var(--line) 4px,
    var(--line) 5px
  );
  pointer-events: none;
}

.home-cover-frame {
  position: relative;
  width: 100%;
  height: 100%;
  padding: 18px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  background: var(--elevated);
  border: 1px solid var(--line-light);
  overflow: hidden;
  clip-path: polygon(0 0, calc(100% - 20px) 0, 100% 20px, 100% 100%, 20px 100%, 0 calc(100% - 20px));
}

.home-cover-bg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  z-index: 0;
  opacity: 0.9;
  transition: opacity 120ms cubic-bezier(0, 0, 0.2, 1);
  pointer-events: none;
}

.home-cover-frame.has-cover::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--bg) 64%, transparent) 0%,
    color-mix(in srgb, var(--bg) 16%, transparent) 42%,
    color-mix(in srgb, var(--bg) 58%, transparent) 72%,
    color-mix(in srgb, var(--bg) 90%, transparent) 100%
  );
}

.home-cover-top {
  position: relative;
  z-index: 2;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.home-cover-frame.has-cover .deco-coord {
  color: color-mix(in srgb, var(--heading) 84%, transparent);
}

.home-cover-dot {
  width: 8px;
  height: 8px;
  background: var(--accent);
}

.home-cover-frame.has-cover .home-cover-dot {
  border: 1px solid rgba(11, 12, 14, 0.65);
}

.home-cover-bottom {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.home-cover-day {
  font-family: Bahnschrift, "Arial Narrow", "Segoe UI", sans-serif;
  font-size: 52px;
  font-weight: 800;
  line-height: 0.95;
  color: var(--heading);
  letter-spacing: 0.04em;
}

.home-cover-sub {
  font: 11px Consolas, monospace;
  letter-spacing: 0.14em;
  color: var(--muted);
}

.home-cover-frame.has-cover .home-cover-sub {
  color: color-mix(in srgb, var(--heading) 82%, transparent);
}

/* Console Lower Section */
.home-console-grid {
  display: grid;
  grid-template-columns: minmax(260px, 0.85fr) minmax(0, 1.35fr);
  border-top: 1px solid var(--line);
  border-left: 1px solid var(--line);
}

.home-console-panel {
  padding: 22px 24px;
  border-right: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}

.home-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--line);
}

.home-panel-head h2 {
  font-size: 13px;
  font-weight: 650;
  letter-spacing: 0.08em;
}

.home-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.home-metric {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.home-metric-value {
  font-family: Consolas, Bahnschrift, monospace;
  font-size: 32px;
  font-weight: 700;
  line-height: 1.1;
  color: var(--heading);
  font-variant-numeric: tabular-nums;
}

.home-metric-label {
  font-size: 12px;
  color: var(--muted);
}

.home-review-row {
  margin-top: auto;
  padding-top: 14px;
  border-top: 1px solid var(--line);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.home-review-label {
  font-size: 12px;
  color: var(--text);
}

/* Yellow Block + Ink Hatching alert button (always #0B0C0E text) */
.ef-alert-hatch {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border: 1px solid #0B0C0E;
  background-color: var(--accent);
  color: var(--on-accent);
  background-image: repeating-linear-gradient(
    -45deg,
    transparent,
    transparent 5px,
    #0B0C0E 5px,
    #0B0C0E 7px
  );
  font: 700 11px Consolas, "Microsoft YaHei UI", monospace;
  letter-spacing: 0.06em;
  cursor: pointer;
}

.ef-alert-hatch > span {
  background: var(--accent);
  color: var(--on-accent);
  padding: 0 4px;
}

.ef-alert-hatch:hover {
  outline: 1px solid var(--heading);
  outline-offset: 2px;
}

.home-review-ok {
  border: 1px solid var(--line);
  background: transparent;
  padding: 4px 10px;
  font: 11px Consolas, "Microsoft YaHei UI", monospace;
  color: var(--muted);
}

.home-review-ok:hover {
  border-color: var(--line-light);
  color: var(--heading);
}

.home-pins-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 10px;
}

.home-pin-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  background: var(--bg);
  text-align: left;
  min-width: 0;
}

.home-pin-card:hover {
  border-color: var(--heading);
  background: var(--elevated);
}

.home-pin-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 13px;
  font-weight: 600;
  color: var(--heading);
}

.home-pin-meta {
  font: 11px Consolas, monospace;
  color: var(--muted);
  white-space: nowrap;
}

.home-pin-card .icon {
  width: 14px;
  height: 14px;
  color: var(--muted);
}

.home-pins-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  font-size: 12px;
  color: var(--muted);
}

/* Minimalist Daily List View */
.daily-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 20px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--line-light);
}

.daily-header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.daily-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--line);
}

.daily-row {
  display: grid;
  grid-template-columns: 36px 40px minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 14px;
  padding: 12px 10px;
  border-bottom: 1px solid var(--line);
  transition: background 90ms cubic-bezier(0, 0, 0.2, 1);
}

.daily-row:hover {
  background: var(--surface);
}

.daily-row.is-playing {
  background: var(--elevated);
  box-shadow: inset 3px 0 0 var(--accent);
}

.daily-index {
  font: 11px Consolas, monospace;
  color: var(--muted);
  text-align: center;
}

.daily-copy {
  min-width: 0;
  overflow: hidden;
}

.daily-title,
.daily-artist {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.daily-title {
  font-size: 14px;
  color: var(--heading);
  line-height: 1.5;
}

.daily-artist {
  font-size: 12px;
  color: var(--muted);
  margin-top: 2px;
}

.daily-reason-tag {
  border: 1px solid var(--line-light);
  padding: 2px 8px;
  font-size: 11px;
  color: var(--text);
  white-space: nowrap;
}

.daily-row-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.daily-row-actions .icon-button {
  width: 32px;
  height: 31px;
  padding: 7px;
}

.daily-row-actions .icon {
  width: 16px;
  height: 16px;
}

@media (max-width: 1020px) {
  .home-hero {
    grid-template-columns: 1fr;
    padding: 22px;
  }
  .home-hero-visual {
    display: none;
  }
  .home-console-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 720px) {
  .daily-row {
    grid-template-columns: 28px 40px minmax(0, 1fr) auto;
    gap: 10px;
  }
  .daily-reason-tag {
    display: none;
  }
}
</style>
