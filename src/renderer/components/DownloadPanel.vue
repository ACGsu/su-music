<script setup lang="ts">
import {computed,nextTick,onMounted,onBeforeUnmount,ref,watch} from 'vue'
import type {PlayerState} from '../../shared/playback.ts'
import type {DownloadState} from '../../shared/download.ts'
import type {AudioQuality} from '../../shared/audio-quality.ts'
import {AUDIO_QUALITIES,AUDIO_QUALITY_LABELS,inferAudioQuality} from '../../shared/audio-quality.ts'
import Icon from './Icon.vue'
const props=defineProps<{open:boolean;player:PlayerState|null}>()
const emit=defineEmits<{close:[];state:[value:DownloadState]}>()
const dialog=ref<HTMLDialogElement|null>(null),state=ref<DownloadState|null>(null),quality=ref<AudioQuality>(320),busy=ref(false),error=ref('')
let selectedId:string|null=null,generation=0,revision=0,unsubscribe:(()=>void)|undefined,returnFocus:HTMLElement|null=null
const running=computed(()=>state.value&&['preparing','saving','downloading'].includes(state.value.phase))
const percent=computed(()=>state.value?.totalBytes?Math.min(100,Math.round(state.value.receivedBytes/state.value.totalBytes*100)):null)
function apply(value:DownloadState):void{
  const rank={preparing:0,ready:1,saving:2,downloading:3,completed:4,cancelled:4,error:4}
  if(state.value?.id===value.id&&rank[value.phase]<rank[state.value.phase])return
  revision++;state.value=value;emit('state',value)
}
function bytes(value:number):string{return(value/1024/1024).toFixed(1)+' MB'}
async function prepare():Promise<void>{
  if(!selectedId)return
  const epoch=++generation;busy.value=true;error.value=''
  try{const result=await window.suMusic.prepareDownload({currentId:selectedId,quality:quality.value});if(epoch!==generation)return;if(result.ok)apply(result.value);else error.value=result.error.message}
  catch{if(epoch===generation)error.value='下载资源未能准备，请重试。'}finally{if(epoch===generation)busy.value=false}
}
async function save():Promise<void>{
  if(!state.value)return
  busy.value=true;error.value=''
  try{const result=await window.suMusic.saveDownload({id:state.value.id,confirmed:state.value.requiresConfirmation});if(result.ok)apply(result.value);else error.value=result.error.message}
  catch{error.value='保存未能开始，请重试。'}finally{busy.value=false}
}
async function cancel():Promise<void>{if(!state.value)return;const id=state.value.id,result=await window.suMusic.cancelDownload(id);if(state.value.id!==id)return;if(result.ok)apply(result.value);else error.value=result.error.message}
function close():void{generation++;busy.value=false;if(state.value&&['ready','preparing'].includes(state.value.phase))void cancel();emit('close');returnFocus?.focus()}
watch(()=>props.open,async open=>{
  if(!open){dialog.value?.close();return}
  returnFocus=document.activeElement instanceof HTMLElement?document.activeElement:null
  await nextTick();dialog.value?.showModal();error.value=''
  if(running.value||state.value?.phase==='ready')return
  selectedId=props.player?.currentId??null
  if(!selectedId){error.value='请先选择一首歌曲。';return}
  const now=props.player?.now
  quality.value=inferAudioQuality({format:now?.format,qualityCode:now?.qualityCode,bitrate:now?.returnedBitrateKbps,verifiedBitrate:now?.verifiedBitrateKbps})??props.player?.selectedQuality??320
  await prepare()
})
onMounted(async()=>{unsubscribe=window.suMusic.onDownloadChanged(apply);const before=revision,result=await window.suMusic.getDownload();if(before===revision&&result.ok&&result.value)apply(result.value)})
onBeforeUnmount(()=>{generation++;unsubscribe?.()})
</script>
<template>
  <dialog ref="dialog" class="download-dialog" role="dialog" aria-labelledby="download-title" data-download-dialog @close="close" @cancel="dialog?.close()">
    <header><div><p class="eyebrow">SAVE MUSIC</p><h2 id="download-title">{{ state?.local?'另存为原文件':'下载歌曲' }}</h2></div><button class="icon-button" aria-label="关闭下载面板" autofocus @click="dialog?.close()"><Icon name="close" /></button></header>
    <div class="download-body">
      <h3 :title="state?.title" class="download-song-title">{{ state?.title??player?.now?.title??'准备歌曲' }}</h3><p class="source-note" :title="state?.artist??''">{{ state?.artist??'本地音频' }}</p>
      <p v-if="state?.source" class="source-note" data-download-source>音源：{{ state.source }}</p>
      <label v-if="!state?.local" class="download-quality-select">下载音质<select v-model.number="quality" aria-label="下载音质" data-download-quality :disabled="busy||Boolean(running)" @change="prepare"><option v-for="item in AUDIO_QUALITIES" :key="item" :value="item">{{ AUDIO_QUALITY_LABELS[item] }}</option></select></label>
      <p v-else class="source-note">保存原始音频，不转换格式或音质。</p>
      <p v-if="state?.format" class="download-actual">{{ state.format }} · {{ state.actualQualityText }}</p>
      <p v-if="state?.phase==='ready'&&state.requiresConfirmation" class="inline-warning" data-download-fallback>所选 {{ AUDIO_QUALITY_LABELS[state.requestedQuality] }} 暂不可用。实际可下载音质为 {{ state.actualQualityText }}，确认后按该音质保存。</p>
      <p v-if="error||state?.reason" class="inline-warning" role="alert">{{ error||state?.reason }}</p>
      <div v-if="state?.phase==='downloading'" class="download-progress" role="status"><progress v-if="percent!==null" :value="percent" max="100" /><progress v-else /><p>{{ bytes(state.receivedBytes) }}{{ state.totalBytes?' / '+bytes(state.totalBytes):'' }}{{ percent!==null?' · '+percent+'%':'' }}</p></div>
      <p v-if="state?.phase==='preparing'" role="status">正在准备下载资源…</p><p v-if="state?.phase==='saving'" role="status">请选择保存位置…</p>
      <p v-if="state?.phase==='completed'" role="status" data-download-complete>下载完成：{{ state.filename }}</p><p v-if="state?.phase==='cancelled'" role="status">下载已取消。</p>
      <div class="download-actions">
        <button v-if="state?.phase==='ready'" class="button primary" :disabled="busy" data-download-save @click="save">{{ state.requiresConfirmation?'确认以 '+state.actualQualityText+' 保存':'选择保存位置' }}</button>
        <button v-if="running" class="button" data-download-cancel @click="cancel">取消下载</button>
        <button v-if="!running&&(error||state?.phase==='error'||state?.phase==='cancelled')" class="button" :disabled="busy" data-download-retry @click="prepare">重新准备</button>
        <button class="button" @click="dialog?.close()">{{ state?.phase==='downloading'?'后台下载':'关闭' }}</button>
      </div>
    </div>
  </dialog>
</template>
