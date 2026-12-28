<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { AccountState, KugouPlatform } from '../../shared/account.ts'
import type { AppState, Result } from '../../shared/contracts.ts'

const props = defineProps<{ state?: AccountState }>()
const emit = defineEmits<{ changed: [state: AppState] }>()

const busy = ref(false), error = ref(''), neteaseUidInput = ref('')
const userPickedPlatform = ref(false)
const selectedPlatform = ref<KugouPlatform>(props.state?.kugou?.platform ?? 'standard')

const kugou = computed(() => props.state?.kugou ?? props.state)
const kugouPhase = computed(() => kugou.value?.phase ?? 'logged_out')
const kugouPlatform = computed<KugouPlatform>(() => kugou.value?.platform === 'concept' ? 'concept' : 'standard')
const otherPlatform = computed<KugouPlatform>(() => kugouPlatform.value === 'concept' ? 'standard' : 'concept')
const isAuthenticated = computed(() => kugouPhase.value === 'authenticated')
const hasQr = computed(() => Boolean(props.state?.kugou?.qrImage || props.state?.qrImage))
const qrPlatform = computed<KugouPlatform>(() =>
  props.state?.kugou?.pendingPlatform || props.state?.kugou?.platform || selectedPlatform.value
)
const isSwitchingPlatform = computed(() => isAuthenticated.value && Boolean(props.state?.kugou?.pendingPlatform || hasQr.value))

watch(
  () => props.state?.kugou?.platform,
  (platform) => {
    if ((platform === 'standard' || platform === 'concept') && !userPickedPlatform.value) {
      selectedPlatform.value = platform
    }
  },
  { immediate: true }
)

function selectPlatform(platform: KugouPlatform): void {
  userPickedPlatform.value = true
  selectedPlatform.value = platform
}

const kugouHeading = computed(() => {
  if (!isAuthenticated.value) return '酷狗账号'
  return kugouPlatform.value === 'concept' ? '酷狗概念版' : '酷狗标准版'
})

const vip = computed(() => props.state?.kugou?.vip ?? null)
const showVipSection = computed(() => isAuthenticated.value && (kugouPlatform.value === 'concept' || Boolean(vip.value)))
const vipAlreadyReceived = computed(() => {
  const v = vip.value
  return Boolean(v?.claimedToday === true || v?.claimPhase === 'claimed' || v?.claimPhase === 'already_claimed')
})

const vipTypeText = computed(() => {
  const v = vip.value
  if (!v) return '待检查'
  if (v.status === 'loading') return '正在查询…'
  if (v.vipTypeLabel) return v.vipTypeLabel
  return v.isVip ? '已生效' : '未生效'
})

const vipTodayText = computed(() => {
  const v = vip.value
  if (v?.claimedToday === true || v?.claimPhase === 'claimed' || v?.claimPhase === 'already_claimed') return '今日已领取'
  if (v?.isVip && v.claimedToday === false) return '权益生效中（今日待续领）'
  if (v?.isVip) return 'VIP 权益已生效'
  if (!v || v.claimedToday === null) return '待检查'
  return v.claimedToday ? '今日已生效/已领取' : '今日待领取'
})

const vipClaimDisabled = computed(() => {
  if (busy.value || vipAlreadyReceived.value) return true
  const v = vip.value
  if (!v) return false
  if (v.status === 'loading') return true
  if (['claiming', 'risk_blocked'].includes(v.claimPhase)) return true
  return false
})

const vipClaimLabel = computed(() => {
  if (vipAlreadyReceived.value) return '已领取VIP'
  const v = vip.value
  if (v?.claimPhase === 'claiming') return '领取中…'
  if (v?.claimPhase === 'risk_blocked') return '今日受限'
  if (v?.isVip && v.claimedToday === false) return '续领每日 VIP'
  return '领取每日 VIP'
})

const vipMessageWarning = computed(() =>
  Boolean(vip.value?.claimPhase && ['risk_blocked', 'ambiguous', 'error', 'not_eligible'].includes(vip.value.claimPhase))
)

async function action(operation: () => Promise<Result<AppState>>): Promise<void> {
  if (busy.value) return; busy.value = true; error.value = ''
  try {
    const result = await operation()
    if (result.ok) emit('changed', result.value)
    else error.value = result.error.message
  } catch {
    error.value = '账号操作暂时无法完成，请重试。'
  } finally {
    busy.value = false
  }
}

const login = () => action(() => window.suMusic.startLogin(selectedPlatform.value))
const switchKugouPlatform = () => {
  const target = otherPlatform.value
  userPickedPlatform.value = true
  selectedPlatform.value = target
  return action(() => window.suMusic.startLogin(target))
}
const cancel = () => action(() => window.suMusic.cancelLogin())
const logout = () => action(() => window.suMusic.logout())
const sync = () => action(() => window.suMusic.syncAccount())
const cancelSync = () => action(() => window.suMusic.cancelSync())
const refreshVip = () => action(() => window.suMusic.refreshKugouVip())
const claimDailyVip = () => {
  if (vipClaimDisabled.value) return
  return action(() => window.suMusic.claimDailyVip())
}

const connectNetease = () => {
  const uid = neteaseUidInput.value.trim()
  if (!uid) return
  return action(() => window.suMusic.connectNetease(uid))
}
const refreshNetease = () => action(() => window.suMusic.refreshNetease())
const cancelNeteaseSync = () => action(() => window.suMusic.cancelNeteaseSync())
const logoutNetease = () => action(() => window.suMusic.logoutNetease())
const loginNetease = () => action(() => window.suMusic.startNeteaseLogin())
const cancelNeteaseLogin = () => action(() => window.suMusic.cancelNeteaseLogin())
const refreshNeteaseVip = () => action(() => window.suMusic.refreshNeteaseVip())
const netease = computed(() => props.state?.netease)
const neteaseOfficial = computed(() => netease.value?.authMode==='qr'&&netease.value.connected)
const neteasePhaseText = computed(() => netease.value?.phase==='waiting_scan'?'请用网易云 App 扫码':netease.value?.authMode==='uid'&&netease.value.connected?'公开 UID · 只读':phaseCopy[netease.value?.phase??'logged_out'])
const switchProvider = (provider: 'kugou' | 'netease') => action(() => window.suMusic.switchAccount(provider))

const scanPrompt = computed(() => qrPlatform.value === 'concept' ? '请用酷狗概念版扫码' : '请用酷狗标准版扫码')
const scanDetail = computed(() => qrPlatform.value === 'concept'
  ? '使用酷狗概念版扫描二维码，在手机核对并确认登录。'
  : '使用酷狗标准版扫描二维码，在手机核对并确认登录。')

function phaseText(phase: string): string {
  if (phase === 'waiting_scan') return scanPrompt.value
  return phaseCopy[phase] || phaseCopy.logged_out!
}

const phaseCopy: Record<string, string> = {
  logged_out: '尚未连接',
  stored_session: '正在恢复登录',
  creating_qr: '正在生成二维码',
  waiting_scan: '请用酷狗标准版扫码',
  waiting_confirm: '请在手机确认登录',
  verifying: '正在核对账号',
  authenticated: '账号已连接',
  invalidated: '二维码已失效',
  local_deadline: '等待时间已到',
  cancelled: '扫码已取消',
  session_invalid: '请重新登录',
  error: '连接暂未完成'
}

const syncCopy: Record<string, string> = {
  idle: '尚未同步',
  reading_directory: '正在读取歌单目录',
  reading_tracks: '正在读取歌曲',
  checking_directory: '正在核对目录',
  completed: '同步已完成',
  failed: '同步未完成',
  cancelled: '同步已取消'
}

const neteaseSyncCopy: Record<string, string> = {
  idle: '尚未同步',
  reading_directory: '正在读取歌单目录',
  checking_directory: '正在核对目录',
  reading_tracks: '正在读取歌单曲目',
  completed: '同步已完成',
  failed: '同步未完成',
  cancelled: '同步已取消'
}
</script>

<template>
  <section class="settings-group account-panel" data-account-panel>
    <h2>账号与曲库</h2>
    <div class="active-provider-row">
      <span>当前活动曲库来源：<strong>{{ state?.activeProvider === 'netease' ? '网易云音乐' : state?.activeProvider === 'kugou' ? '酷狗音乐' : '本地曲库' }}</strong></span>
      <div class="provider-switch-buttons">
        <button
          v-if="state?.activeProvider !== 'kugou' && (state?.kugou?.account || state?.kugou?.cachedAccount)"
          class="button"
          :disabled="busy"
          data-switch-kugou
          @click="switchProvider('kugou')"
        >
          切换为酷狗曲库
        </button>
        <button
          v-if="state?.activeProvider !== 'netease' && (state?.netease?.account || state?.netease?.cachedAccount)"
          class="button"
          :disabled="busy"
          data-switch-netease
          @click="switchProvider('netease')"
        >
          切换为网易云曲库
        </button>
      </div>
    </div>

    <!-- Kugou Account Section -->
    <div class="account-sub-section">
      <div class="setting-row">
        <div>
          <h3>
            {{ kugouHeading }}
            <span v-if="state?.activeProvider === 'kugou'" class="provider-active-badge">当前曲库</span>
          </h3>
          <p>{{ state?.kugou?.account?.nickname || state?.kugou?.cachedAccount?.nickname || state?.account?.nickname || state?.cachedAccount?.nickname || '连接你的账号，读取默认、自建及收藏歌单。' }}</p>
          <p v-if="state?.kugou?.account || state?.kugou?.cachedAccount || state?.account || state?.cachedAccount" class="account-number">
            账号 {{ state?.kugou?.account?.id || state?.kugou?.cachedAccount?.id || state?.account?.id || state?.cachedAccount?.id }}
            <span v-if="!(state?.kugou?.account || state?.account)"> · 本地缓存</span>
          </p>
        </div>
        <span class="status-label" data-login-phase>{{ phaseText(kugouPhase) }}</span>
      </div>

      <div v-if="hasQr" class="qr-area">
        <div class="qr-frame">
          <img :src="state?.kugou?.qrImage || state?.qrImage || ''" alt="酷狗扫码登录二维码" data-login-qr />
        </div>
        <div>
          <h3>{{ isSwitchingPlatform ? scanPrompt : phaseText(kugouPhase) }}</h3>
          <p>{{ scanDetail }}</p>
          <p v-if="isSwitchingPlatform" class="source-note">扫码成功前保留当前登录。</p>
          <p v-if="state?.kugou?.qrDeadline || state?.qrDeadline">
            本机等待截止 {{ new Date(state?.kugou?.qrDeadline || state?.qrDeadline || 0).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }}
          </p>
          <button class="button" :disabled="busy" data-cancel-login @click="cancel">取消扫码</button>
        </div>
      </div>

      <p v-if="state?.kugou?.message || state?.message" class="inline-warning" role="status">{{ state?.kugou?.message || state?.message }}</p>

      <div class="account-actions">
        <template v-if="isAuthenticated">
          <button
            class="button primary"
            :disabled="busy || ['reading_directory','reading_tracks','checking_directory'].includes((state?.kugou?.sync || state?.sync)?.phase || '')"
            data-sync-account
            @click="sync"
          >
            刷新歌单
          </button>
          <button
            class="button"
            :disabled="busy || isSwitchingPlatform"
            data-switch-kugou-platform
            @click="switchKugouPlatform"
          >
            {{ otherPlatform === 'concept' ? '切换为概念版扫码' : '切换为标准版扫码' }}
          </button>
          <button class="button" :disabled="busy" data-logout @click="logout">退出登录</button>
          <span class="platform-switch-note">扫码成功前保留当前登录</span>
        </template>
        <template v-else-if="!['creating_qr','verifying','stored_session'].includes(kugouPhase) && !hasQr">
          <div class="segmented kugou-platform-select" role="group" aria-label="酷狗登录版本" data-kugou-platform-select>
            <button
              type="button"
              :disabled="busy"
              :aria-pressed="selectedPlatform === 'standard'"
              @click="selectPlatform('standard')"
            >
              标准版 (1005)
            </button>
            <button
              type="button"
              :disabled="busy"
              :aria-pressed="selectedPlatform === 'concept'"
              @click="selectPlatform('concept')"
            >
              概念版 (3116)
            </button>
          </div>
          <button class="button primary" :disabled="busy" data-start-login @click="login">
            {{ (state?.kugou?.hasStoredSession || state?.hasStoredSession) ? '重新扫码登录' : '扫码登录' }}
          </button>
          <button v-if="state?.kugou?.hasStoredSession || state?.hasStoredSession" class="button" :disabled="busy" @click="logout">退出登录</button>
        </template>
      </div>

      <div v-if="showVipSection" class="kugou-vip-section" data-kugou-vip-section>
        <div class="kugou-vip-header">
          <div>
            <h3>概念版 VIP 与每日福利</h3>
            <p class="source-note">仅调用官方每日畅听福利接口；如遇风控请在官方 App 确认。</p>
          </div>
          <div class="kugou-vip-actions">
            <button
              class="button"
              :disabled="busy || vip?.status === 'loading' || vip?.claimPhase === 'claiming'"
              data-refresh-kugou-vip
              @click="refreshVip"
            >
              刷新状态
            </button>
            <button
              class="button primary"
              :disabled="vipClaimDisabled"
              data-claim-daily-vip
              @click="claimDailyVip"
            >
              {{ vipClaimLabel }}
            </button>
          </div>
        </div>
        <p v-if="kugouPlatform === 'standard' && vip?.isVip" class="inline-warning" role="status" data-standard-vip-warning>
          当前为标准版 (1005) 登录，播放直连走标准版权益；如需使用概念版 VIP 听歌，请点击上方「切换为概念版扫码」。
        </p>
        <dl class="kugou-vip-meta">
          <div>
            <dt>当前权益</dt>
            <dd>{{ vipTypeText }}</dd>
          </div>
          <div>
            <dt>到期时间</dt>
            <dd>{{ vip?.expireAt || '—' }}</dd>
          </div>
          <div>
            <dt>今日状态</dt>
            <dd>{{ vipTodayText }}</dd>
          </div>
          <div>
            <dt>上次检查</dt>
            <dd>{{ vip?.lastCheckedAt ? new Date(vip.lastCheckedAt).toLocaleString('zh-CN') : '尚未检查' }}</dd>
          </div>
        </dl>
        <p v-if="vip?.message && !(vipAlreadyReceived && (vip.claimPhase === 'ambiguous' || vip.message.includes('领取结果待确认')))" :class="vipMessageWarning ? 'inline-warning' : 'source-note'" role="status">{{ vip.message }}</p>
      </div>

      <div class="sync-status" v-if="(state?.kugou?.sync || state?.sync) && ((state?.kugou?.sync || state?.sync)!.phase !== 'idle' || (state?.kugou?.sync || state?.sync)!.lastSuccessAt)" data-sync-status>
        <h3>{{ syncCopy[(state?.kugou?.sync || state?.sync)!.phase] }}</h3>
        <p v-if="['reading_directory','reading_tracks','checking_directory'].includes((state?.kugou?.sync || state?.sync)!.phase)">
          {{ (state?.kugou?.sync || state?.sync)!.completedCollections }} / {{ (state?.kugou?.sync || state?.sync)!.totalCollections }} 个歌单
          <button class="button" :disabled="busy" data-cancel-sync @click="cancelSync">取消同步</button>
        </p>
        <p v-if="(state?.kugou?.sync || state?.sync)!.phase === 'completed'">
          {{ (state?.kugou?.sync || state?.sync)!.totalCollections }} 个歌单 · {{ (state?.kugou?.sync || state?.sync)!.positionCount }} 个曲目位置
          <span v-if="(state?.kugou?.sync || state?.sync)!.added || (state?.kugou?.sync || state?.sync)!.removed">
            · 新增 {{ (state?.kugou?.sync || state?.sync)!.added }} 项，取消 {{ (state?.kugou?.sync || state?.sync)!.removed }} 项
          </span>
        </p>
        <p v-if="(state?.kugou?.sync || state?.sync)!.error" class="inline-warning">{{ (state?.kugou?.sync || state?.sync)!.error }}</p>
        <p v-if="(state?.kugou?.sync || state?.sync)!.lastSuccessAt" class="source-note">上次成功同步 {{ new Date((state?.kugou?.sync || state?.sync)!.lastSuccessAt!).toLocaleString('zh-CN') }}</p>
        <details v-if="(state?.kugou?.sync || state?.sync)!.rawDirectoryCount !== null" class="runtime-details">
          <summary>同步详情</summary>
          <p>原始目录 {{ (state?.kugou?.sync || state?.sync)!.rawDirectoryCount }} 项，待核对分类 {{ (state?.kugou?.sync || state?.sync)!.unknownClassifications }} 项。</p>
        </details>
      </div>
    </div>

    <!-- Netease Account Section -->
    <div class="account-sub-section netease-section" data-netease-panel>
      <div class="setting-row">
        <div>
          <h3>
            网易云音乐
            <span v-if="state?.activeProvider === 'netease'" class="provider-active-badge">当前曲库</span>
          </h3>
          <p>{{ state?.netease?.account?.nickname || state?.netease?.cachedAccount?.nickname || '扫码连接官方账号，或使用公开 UID 只读连接。' }}</p>
          <p v-if="state?.netease?.account || state?.netease?.cachedAccount" class="account-number">
            UID {{ state?.netease?.account?.uid || state?.netease?.cachedAccount?.uid }}
            <span v-if="!state?.netease?.account"> · 本地缓存</span>
          </p>
        </div>
        <span class="status-label" data-netease-status>{{ neteasePhaseText }}</span>
      </div>

      <div class="account-actions">
        <button class="button primary" :disabled="busy" data-netease-login @click="loginNetease">{{ neteaseOfficial ? '重新扫码' : netease?.qrImage ? '刷新二维码' : '扫码登录网易云' }}</button>
        <button v-if="netease?.qrImage || netease?.phase==='creating_qr'" class="button" :disabled="busy" data-netease-cancel-login @click="cancelNeteaseLogin">取消扫码</button>
      </div>
      <div v-if="netease?.qrImage" class="netease-qr-card" data-netease-qr>
        <img :src="netease.qrImage" alt="网易云官方登录二维码" width="190" height="190" />
        <div><h3>{{ neteasePhaseText }}</h3><p class="source-note">请在网易云 App 中核对账号并确认登录。</p><p v-if="netease.qrDeadline" class="source-note">有效至 {{ new Date(netease.qrDeadline).toLocaleTimeString('zh-CN') }}</p></div>
      </div>
      <p v-if="netease?.message" class="source-note" role="status">{{ netease.message }}</p>
      <div v-if="neteaseOfficial" class="netease-vip-card" data-netease-vip>
        <div class="setting-row"><div><h3>网易云黑胶 VIP</h3><p>{{ netease?.vip?.status==='loading'?'正在查询…':netease?.vip?.isVip ? netease.vip.label || '已生效' : '未开通' }}</p></div><button class="button" :disabled="busy||netease?.vip?.status==='loading'" data-netease-refresh-vip @click="refreshNeteaseVip">刷新 VIP 状态</button></div>
        <p class="source-note">到期时间 {{ netease?.vip?.expireAt ? new Date(netease.vip.expireAt).toLocaleString('zh-CN') : '—' }}</p>
        <p v-if="netease?.vip?.message" class="inline-warning" role="status">{{ netease.vip.message }}</p>
      </div>

      <div v-if="!state?.netease?.connected" class="netease-connect-form">
        <input
          v-model="neteaseUidInput"
          type="text"
          placeholder="公开 UID 只读连接（1–18 位数字）"
          data-netease-uid-input
          :disabled="busy"
          @keydown.enter.prevent="connectNetease"
        />
        <button class="button primary" :disabled="busy || !neteaseUidInput.trim()" data-netease-connect @click="connectNetease">
          {{ busy ? '连接中…' : '连接公开 UID' }}
        </button>
      </div>

      <div v-else class="account-actions">
        <button
          class="button primary"
          :disabled="busy || ['reading_directory','reading_tracks','checking_directory'].includes(state?.netease?.sync?.phase || '')"
          data-netease-refresh
          @click="refreshNetease"
        >
          刷新歌单
        </button>
        <button class="button" :disabled="busy" data-netease-logout @click="logoutNetease">{{ neteaseOfficial ? '退出官方登录' : '退出连接' }}</button>
      </div>

      <div v-if="state?.netease?.sync && (state.netease.sync.phase !== 'idle' || state.netease.sync.lastSuccessAt)" class="sync-status" data-netease-sync-status>
        <h3>{{ neteaseSyncCopy[state.netease.sync.phase] || state.netease.sync.phase }}</h3>
        <p v-if="['reading_directory','reading_tracks','checking_directory'].includes(state.netease.sync.phase)">
          {{ state.netease.sync.completedCollections }} / {{ state.netease.sync.totalCollections }} 个歌单
          <button class="button" :disabled="busy" data-netease-cancel-sync @click="cancelNeteaseSync">取消同步</button>
        </p>
        <p v-if="state.netease.sync.phase === 'completed'">
          {{ state.netease.sync.totalCollections }} 个歌单 · {{ state.netease.sync.positionCount }} 个曲目位置
          <span v-if="state.netease.sync.added || state.netease.sync.removed">
            · 新增 {{ state.netease.sync.added }} 项，取消 {{ state.netease.sync.removed }} 项
          </span>
        </p>
        <p v-if="state.netease.sync.error" class="inline-warning">{{ state.netease.sync.error }}</p>
        <p v-if="state.netease.sync.lastSuccessAt" class="source-note">上次成功同步 {{ new Date(state.netease.sync.lastSuccessAt).toLocaleString('zh-CN') }}</p>
      </div>
    </div>

    <p v-if="error" class="inline-warning" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.account-panel{margin-top:0}
.active-provider-row{display:flex;align-items:center;justify-content:space-between;padding:14px 0;border-bottom:1px solid var(--line);font-size:13px;flex-wrap:wrap;gap:10px}
.provider-switch-buttons{display:flex;gap:8px}
.provider-switch-buttons .button{font-size:11px;padding:5px 10px;min-height:30px}
.account-sub-section{padding:16px 0;border-bottom:1px solid var(--line)}
.netease-section{border-bottom:0}
.netease-qr-card{display:flex;align-items:center;gap:22px;padding:20px 0;flex-wrap:wrap}.netease-qr-card img{background:#fff;padding:8px;flex:none}.netease-vip-card{margin-top:14px;padding:12px 16px;border:1px solid var(--line);background:var(--elevated)}.netease-vip-card .setting-row{padding:0 0 10px;min-height:60px}
.account-number{font-size:11px;font-variant-numeric:tabular-nums}
.account-actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:18px}
.kugou-platform-select{flex:none}
.kugou-platform-select>button{padding:7px 11px;min-height:37px}
.platform-switch-note{font-size:11px;color:var(--muted)}
.kugou-vip-section{margin-top:18px;padding:14px 16px;border:1px solid var(--line);border-left:3px solid var(--accent);background:var(--surface)}
.kugou-vip-header{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap}
.kugou-vip-header h3{font-size:13px;color:var(--heading)}
.kugou-vip-header .source-note{margin-top:4px;font-size:11px}
.kugou-vip-actions{display:flex;gap:8px;flex-wrap:wrap;flex:none}
.kugou-vip-actions .button{font-size:11px;padding:6px 12px;min-height:32px}
.kugou-vip-meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px 16px;margin:14px 0 0;padding-top:12px;border-top:1px solid var(--line)}
.kugou-vip-meta>div{min-width:0}
.kugou-vip-meta dt{font-size:11px;color:var(--muted)}
.kugou-vip-meta dd{margin:3px 0 0;font-size:12px;color:var(--heading);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.kugou-vip-section>.inline-warning,.kugou-vip-section>.source-note{margin:12px 0 0}
.qr-area{display:flex;align-items:center;gap:24px;padding:22px 0;border-bottom:1px solid var(--line)}
.qr-frame{width:196px;height:196px;flex:none;background:#fff;border:1px solid var(--line-light);padding:8px}
.qr-frame img{display:block;width:100%;height:100%;image-rendering:pixelated}
.qr-area p{max-width:310px;line-height:1.8;font-size:12px;margin-top:8px}
.qr-area .button{margin-top:14px}
.sync-status{padding:20px 0;border-bottom:1px solid var(--line)}
.sync-status>p{font-size:12px;margin-top:9px}
.sync-status>p>.button{font-size:11px;margin-left:15px;padding:5px 10px;min-height:28px}
.sync-status .inline-warning{margin:12px 0}
.sync-status .runtime-details p{margin-top:12px}
.provider-active-badge{font-size:10px;background:var(--accent);color:var(--on-accent);padding:2px 6px;margin-left:8px;font-weight:700;vertical-align:middle}
.netease-connect-form{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:16px 0}
.netease-connect-form input{background:var(--bg);border:1px solid var(--line-light);color:var(--heading);padding:8px 12px;min-width:240px;font-size:13px}
@media(max-width:1100px){.qr-area{gap:18px}.qr-frame{width:176px;height:176px}.kugou-vip-section{padding:12px 13px}}
</style>
