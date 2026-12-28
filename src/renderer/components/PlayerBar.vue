<script setup lang="ts">
import {computed,ref,watch,onMounted,onBeforeUnmount} from 'vue'
import Icon from './Icon.vue'
import TrackArtwork from './TrackArtwork.vue'
import type {PlayerCommand,PlayerState,PlaybackMode} from '../../shared/playback.ts'
import type {DownloadState} from '../../shared/download.ts'
import type {AudioQuality} from '../../shared/audio-quality.ts'
import {AUDIO_QUALITIES,AUDIO_QUALITY_LABELS} from '../../shared/audio-quality.ts'
import {bindingText,phaseText,playTime,qualityText} from '../playback-ui.ts'
const props=defineProps<{player:PlayerState|null;volume:number;queueOpen:boolean;artworkUrl?:string|null;downloadState?:DownloadState|null}>()
const emit=defineEmits<{command:[command:PlayerCommand];volume:[value:number];saveVolume:[value:number,deferred?:boolean];now:[];queue:[];download:[]}>()
const seek=ref(0),dragging=ref(false),qualityOpen=ref(false),qualityButton=ref<HTMLButtonElement|null>(null),length=computed(()=>props.player?.durationMs??props.player?.now?.expectedDurationMs??0)
const qualityPicker=ref<HTMLDivElement|null>(null)
function outsideQuality(event:PointerEvent):void{if(qualityOpen.value&&!qualityPicker.value?.contains(event.target as Node))qualityOpen.value=false}
onMounted(()=>document.addEventListener('pointerdown',outsideQuality))
onBeforeUnmount(()=>document.removeEventListener('pointerdown',outsideQuality))
watch(()=>props.player?.positionMs,value=>{if(!dragging.value)seek.value=value??0})
watch(()=>props.player?.currentId,()=>{dragging.value=false;seek.value=props.player?.positionMs??0;qualityOpen.value=false})
const seekPercent=computed(()=>length.value>0?Math.max(0,Math.min(100,seek.value/length.value*100)):0)
const title=computed(()=>props.player?.now?.title??props.player?.queue.find(item=>item.id===props.player?.currentId)?.title??'未选择歌曲')
const sourceLabel=computed(()=>props.player?.now?.source??'')
const subtitle=computed(()=>[props.player?.now?.artist??phaseText(props.player?.phase),props.player?.now&&props.player.now.binding!=='direct'?bindingText(props.player.now):null].filter(Boolean).join(' · '))
const modes:PlaybackMode[]=['sequence','shuffle','repeat_one'],modeNames={sequence:'顺序播放',shuffle:'随机播放',repeat_one:'单曲循环'}
const local=computed(()=>Boolean(props.player?.now?.localId||props.player?.queue.find(item=>item.id===props.player?.currentId)?.target.kind==='local'))
const downloadRunning=computed(()=>props.downloadState&&['preparing','saving','downloading'].includes(props.downloadState.phase))
const qualityTitle=computed(()=>[qualityText(props.player?.now),props.player?.qualityWarning,local.value?'本地文件使用原始音质':'点击切换当前歌曲音质'].filter(Boolean).join(' · '))
function changeMode():void{emit('command',{type:'mode',mode:modes[(modes.indexOf(props.player?.mode??'sequence')+1)%modes.length]!})}
function commitSeek():void{emit('command',{type:'seek',positionMs:seek.value});dragging.value=false}
function selectQuality(quality:AudioQuality):void{if(props.player?.currentId)emit('command',{type:'quality',currentId:props.player.currentId,quality});qualityOpen.value=false;qualityButton.value?.focus()}
function volumeKey(event:KeyboardEvent):void{
  if(event.defaultPrevented||event.isComposing||event.ctrlKey||event.altKey||event.metaKey||event.shiftKey||!['ArrowUp','ArrowDown'].includes(event.key))return
  event.preventDefault();event.stopPropagation()
  const value=Math.max(0,Math.min(100,props.volume+(event.key==='ArrowUp'?5:-5)))
  emit('volume',value);emit('saveVolume',value,true)
}
</script>
<template>
  <footer class="player">
    <div class="player-track">
      <button class="player-cover icon-button" aria-label="打开正在播放" data-now @click="emit('now')"><TrackArtwork :url="artworkUrl" /></button>
      <div><p class="player-title" :title="title" data-player-title>{{ title }}</p><p class="player-subtitle" :title="[sourceLabel,subtitle].filter(Boolean).join(' · ')"><span v-if="sourceLabel" class="player-source-tag" data-player-source>{{ sourceLabel }}</span>{{ subtitle }}</p></div>
    </div>
    <div class="player-center">
      <div class="transport">
        <button class="icon-button" :disabled="!player?.queue.length" aria-label="上一首" data-previous @click="emit('command',{type:'control',action:'previous'})"><Icon name="previous" /></button>
        <button class="play-button" :disabled="!player?.queue.length" :aria-label="player?.desiredPlaying?'暂停':'播放'" data-play-toggle @click="emit('command',{type:'control',action:player?.desiredPlaying?'pause':'resume'})"><Icon :name="player?.desiredPlaying?'pause':'play'" /></button>
        <button class="icon-button" :disabled="!player?.queue.length" aria-label="下一首" data-next @click="emit('command',{type:'control',action:'next'})"><Icon name="next" /></button>
      </div>
      <div class="progress"><span>{{ playTime(dragging?seek:player?.positionMs??0) }}</span><input v-model.number="seek" type="range" min="0" :max="length||1" step="100" class="playback-seek" :style="{ '--range-fill': seekPercent + '%' }" :disabled="!player?.media||!length" aria-label="播放进度" data-seek @input="dragging=true" @change="commitSeek" /><span>{{ playTime(length||null) }}</span></div>
    </div>
    <div class="player-tools">
      <div class="player-quality-row">
        <div ref="qualityPicker" class="quality-picker" @keydown.esc.stop.prevent="qualityOpen=false;qualityButton?.focus()" @focusout="(event)=>{if(!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node|null))qualityOpen=false}">
          <button ref="qualityButton" class="player-quality" :class="{'quality-fallback':player?.qualityWarning}" :title="qualityTitle" :disabled="!player?.currentId||local" :aria-label="qualityTitle" :aria-expanded="qualityOpen" aria-controls="playback-quality-menu" data-player-quality @click="qualityOpen=!qualityOpen"><span>{{ qualityText(player?.now) }}</span><Icon name="chevron" /></button>
          <div v-if="qualityOpen" id="playback-quality-menu" class="quality-menu" aria-label="当前歌曲音质" data-quality-menu>
            <p>当前歌曲音质</p><button v-for="quality in AUDIO_QUALITIES" :key="quality" :data-quality="quality" :aria-pressed="player?.selectedQuality===quality" @click="selectQuality(quality)">{{ AUDIO_QUALITY_LABELS[quality] }}<span v-if="player?.selectedQuality===quality">✓</span></button>
            <small v-if="player?.qualityWarning">{{ player.qualityWarning }}</small>
          </div>
        </div>
        <button class="icon-button download-toggle" :class="{'download-running':downloadRunning}" :disabled="!player?.now?.downloadable&&!player?.now?.candidate&&!player?.now?.localId&&!downloadRunning" :title="downloadRunning?'下载进行中，点击查看':'下载当前歌曲'" :aria-label="downloadRunning?'查看下载进度':'下载当前歌曲'" data-download @click="qualityOpen=false;emit('download')"><Icon name="download" /></button>
      </div>
      <label class="volume-control"><Icon name="volume" /><input :value="volume" :style="{ '--range-fill': volume + '%' }" type="range" min="0" max="100" aria-label="音量" data-volume @keydown="volumeKey" @input="emit('volume',Number(($event.target as HTMLInputElement).value))" @change="emit('saveVolume',Number(($event.target as HTMLInputElement).value))" /><span>{{ volume }}%</span></label>
      <button class="icon-button mode-toggle" :aria-label="modeNames[player?.mode??'sequence']+'，点击切换'" :title="modeNames[player?.mode??'sequence']" data-play-mode @click="changeMode"><Icon :name="player?.mode==='shuffle'?'shuffle':player?.mode==='repeat_one'?'repeat-one':'sequence'" /></button>
      <button class="icon-button queue-toggle" :aria-expanded="queueOpen" aria-label="打开播放队列" data-queue @click="emit('queue')"><Icon name="queue" /></button>
    </div>
  </footer>
</template>
