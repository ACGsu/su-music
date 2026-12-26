import type {InternalKugouSnapshot,MusicDatabase,PlaybackIdentity} from '../database.ts'
import type {MusicSourceService} from '../music/service.ts'
import type {GdNeteaseAdapter,PlaybackAttempts} from '../music/gd.ts'
import type {KugouAudioMeta,KugouSongUrlFailure,KugouSongUrlResult} from '../account/protocol.ts'
import type {KugouPlatform} from '../../shared/account.ts'
import type {CandidateId,SourceCandidate,TrackReference} from '../../shared/music.ts'
import {candidateKey} from '../../shared/music.ts'
import type {PlaybackNow,PlaybackTarget,QueueEntry} from '../../shared/playback.ts'
import type {Track} from '../../shared/contracts.ts'
import type {StreamSource} from './media.ts'
import type {CachedAudio,SongCache} from './cache.ts'
import {compareCandidate} from '../music/matching.ts'
import {candidateVersion} from '../music/catalog.ts'
import {PlayerError} from './errors.ts'
import {SourceError} from '../music/errors.ts'
import {publicTrack,withoutAudioExtension} from '../../shared/track-name.ts'
import type {AudioQuality} from '../../shared/audio-quality.ts'
import {inferAudioQuality,kugouQualityPlan} from '../../shared/audio-quality.ts'

export interface KugouAudioResolver {
  hasSession(): boolean
  platform(): KugouPlatform | null
  resolve(meta: KugouAudioMeta, kugouParam: '128' | '320' | 'flac', signal?: AbortSignal): Promise<KugouSongUrlResult>
}
export type ResolvedStreamResult =
  | { kind: 'cache'; cached: CachedAudio; sourceKind: 'kugou' | 'gd' }
  | {
      kind: 'remote'
      url: string
      format: 'MP3' | 'FLAC' | 'WAV' | null
      bitrateKbps: number | null
      qualityCode: number | null
      durationMs: number | null
      cacheIdentity: string
      sourceKind: 'kugou' | 'gd'
    }
export interface KugouStreamOptions {
  force?: boolean
  recovery?: boolean
  signal?: AbortSignal
  allowCache?: boolean
  isCurrent?: () => boolean
}
export interface ResolvedPlayback {now:PlaybackNow;stream:StreamSource;kugouSnapshot?:InternalKugouSnapshot|null}
export interface ResolveOptions {
  attempts:PlaybackAttempts
  quality?:AudioQuality
  force?:boolean
  recovery?:boolean
  override?:SourceCandidate
  isCurrent?:()=>boolean
  skipKugou?:boolean
  kugouSnapshot?:InternalKugouSnapshot|null
}
const publicOriginal=(value:Track):Track=>publicTrack({position:value.position,title:value.title,filename:value.filename,artist:value.artist,album:value.album,durationMs:value.durationMs,version:value.version})
const kugouSourceLabel=(platform:KugouPlatform|null):string=>platform==='concept'?'酷狗概念版':'酷狗标准版'

export class PlaybackSources {
  private db:MusicDatabase
  private music:MusicSourceService
  private adapter:GdNeteaseAdapter
  private cache:SongCache
  private kugou:KugouAudioResolver|null=null
  constructor(db:MusicDatabase,music:MusicSourceService,adapter:GdNeteaseAdapter,cache:SongCache){this.db=db;this.music=music;this.adapter=adapter;this.cache=cache}
  setKugouResolver(resolver:KugouAudioResolver|null):void{this.kugou=resolver}
  candidate(id:CandidateId,snapshot?:SourceCandidate):SourceCandidate{
    const item=snapshot??this.db.getSourceCache<SourceCandidate>('candidate',candidateKey(id))
    if(!item||candidateKey(item)!==candidateKey(id))throw new SourceError('CANDIDATE_NOT_FOUND')
    return item
  }
  rememberSnapshot(candidate:SourceCandidate):void{this.db.setSourceCache('candidate',candidateKey(candidate),candidate,86400000)}
  localMatches(now:PlaybackNow):boolean{const local=now.localId?this.db.getLocal(now.localId):null;return Boolean(local&&!local.missing&&(!now.localStamp||now.localStamp===local.size+':'+local.mtime))}
  identity(target:PlaybackTarget,now:PlaybackNow|null,override?:SourceCandidate,kugouSnapshot?:InternalKugouSnapshot|null):PlaybackIdentity{
    if(now?.localId)return{local:{id:now.localId,stamp:now.localStamp}}
    if(now?.sourceKind==='kugou'&&kugouSnapshot?.hash&&/^[a-f0-9]{32}$/i.test(kugouSnapshot.hash)){
      return{originalKey:'kugou:'+kugouSnapshot.hash.toLowerCase()}
    }
    if(target.kind==='kugou_search'){
      const rec=this.music.getKugouSearchRecord(target.id)
      if(rec?.snapshot.hash&&/^[a-f0-9]{32}$/i.test(rec.snapshot.hash))return{originalKey:'kugou:'+rec.snapshot.hash.toLowerCase()}
      return{}
    }
    const original=target.kind==='original'?this.db.getOriginal(target.reference):null
    const saved=target.kind==='original'?this.db.getBinding(target.reference):null
    const candidate=now?.candidate??override??(target.kind==='candidate'?target.candidate:saved?.target.kind==='candidate'?saved.candidate??saved.target.candidate:null)
    if(candidate){
      const same=original&&('title'in candidate)&&compareCandidate(original,candidate as SourceCandidate).decision==='matched'
      return{candidateKey:candidateKey(candidate),...(same&&target.kind==='original'?{originalKey:this.db.originalPlaybackKey(target.reference)}:{})}
    }
    const localId=target.kind==='local'?target.localId:saved?.target.kind==='local'?saved.target.localId:null
    if(localId){const local=this.db.getLocal(localId);return{local:{id:localId,...(local?{stamp:local.size+':'+local.mtime}:{})}}}
    if(target.kind==='original'&&original){
      const match=this.db.getMatch(target.reference,this.db.originalSignature(target.reference)!)
      return{...(match?.automaticCandidate?{candidateKey:match.automaticCandidate}:{}),originalKey:this.db.originalPlaybackKey(target.reference)}
    }
    return{}
  }
  describe(target:PlaybackTarget):Omit<QueueEntry,'id'|'target'>{
    if(target.kind==='original'){
      const presentation=this.db.getTrackPresentation(target.reference)
      if(!presentation)throw new PlayerError('TRACK_NOT_FOUND')
      const track=presentation.track
      return{title:withoutAudioExtension(track.title??track.filename??'标题待补充'),artist:track.artist,collectionName:presentation.collectionName,durationMs:track.durationMs??null}
    }
    if(target.kind==='local'){
      const local=this.db.getLocal(target.localId);if(!local)throw new PlayerError('LOCAL_FILE_MISSING')
      return{title:local.name,artist:null,collectionName:null,durationMs:local.durationMs??null}
    }
    if(target.kind==='kugou_search'){
      const rec=this.music.getKugouSearchRecord(target.id);if(!rec)throw new PlayerError('TRACK_NOT_FOUND')
      return{title:rec.title,artist:rec.artists.join('、')||null,collectionName:null,durationMs:rec.durationMs}
    }
    const candidate=this.candidate(target.candidate)
    return{title:candidate.title,artist:candidate.artists.join('、')||null,collectionName:null,durationMs:candidate.durationMs??null}
  }
  choose(reference:TrackReference,id:CandidateId,persistence:'once'|'remember'):SourceCandidate{
    const original=this.db.getOriginal(reference);if(!original)throw new PlayerError('TRACK_NOT_FOUND')
    const candidate=this.candidate(id),same=compareCandidate(original,candidate).decision==='matched'
    if(persistence==='remember')this.db.saveBinding(reference,same?'original':'alternative',{target:{kind:'candidate',candidate:id},candidate})
    return candidate
  }
  linkLocal(reference:TrackReference,localId:string):void{
    const local=this.db.getLocal(localId);if(!local||local.missing)throw new PlayerError('LOCAL_FILE_MISSING')
    this.db.saveBinding(reference,'local',{target:{kind:'local',localId}})
  }
  restore(reference:TrackReference):void{this.db.restoreOriginal(reference)}
  async resolveKugouStream(meta:KugouAudioMeta,quality:AudioQuality,options:KugouStreamOptions={}):Promise<{ok:true;result:ResolvedStreamResult}|{ok:false;failure:KugouSongUrlFailure}>{
    const plan=kugouQualityPlan(quality)
    const identity='kugou:'+meta.hash.toLowerCase()
    if(options.allowCache!==false&&!options.force&&!options.recovery){
      const cached=this.cache.lookupAny(identity,plan.map(step=>step.cacheQuality))
      if(cached)return{ok:true,result:{kind:'cache',cached,sourceKind:'kugou'}}
    }
    if(!this.kugou||!this.kugou.hasSession()){
      return{ok:false,failure:{ok:false,code:'SESSION_INVALID',fatalForTrack:true,message:'未登录酷狗账号。'}}
    }
    const controller=new AbortController()
    const timer=setTimeout(()=>controller.abort(),12_000)
    const combined=options.signal?AbortSignal.any([options.signal,controller.signal]):controller.signal
    const seen=new Set<string>()
    let lastFailure:KugouSongUrlFailure={ok:false,code:'URL_UNAVAILABLE',fatalForTrack:false,message:'酷狗未返回可播放地址。'}
    try{
      for(const step of plan){
        if(seen.has(step.kugouParam))continue
        seen.add(step.kugouParam)
        if(options.isCurrent&&!options.isCurrent())return{ok:false,failure:{ok:false,code:'CANCELLED',fatalForTrack:true,message:'播放已取消。'}}
        if(combined.aborted)return{ok:false,failure:{ok:false,code:options.signal?.aborted?'CANCELLED':'TIMEOUT',fatalForTrack:Boolean(options.signal?.aborted),message:options.signal?.aborted?'播放已取消。':'酷狗请求超时。'}}
        const response=await this.kugou.resolve(meta,step.kugouParam,combined)
        if(response.ok){
          return{ok:true,result:{kind:'remote',url:response.url,format:response.format,bitrateKbps:response.bitrateKbps,qualityCode:response.qualityCode,durationMs:response.durationMs,cacheIdentity:identity,sourceKind:'kugou'}}
        }
        lastFailure=response
        if(response.fatalForTrack||combined.aborted)return{ok:false,failure:response}
      }
      return{ok:false,failure:lastFailure}
    }finally{
      clearTimeout(timer)
    }
  }
  private kugouResolvedToPlayback(meta:KugouAudioMeta,result:ResolvedStreamResult,reference:TrackReference|null,original:Track|null,collectionName:string|null,fallbackPlatform:KugouPlatform|null):ResolvedPlayback{
    const platform=this.kugou?.platform()??fallbackPlatform
    const snapshot:InternalKugouSnapshot={kind:'kugou',hash:meta.hash.toLowerCase(),albumId:meta.albumId,albumAudioId:meta.albumAudioId,catalogDurationMs:meta.catalogDurationMs,platform}
    const baseNow:PlaybackNow={
      title:withoutAudioExtension(original?.title??original?.filename??'标题待补充'),
      artist:original?.artist??null,
      album:original?.album??null,
      version:original?.version??null,
      expectedDurationMs:result.kind==='cache'?result.cached.durationMs??null:result.durationMs??null,
      reference,
      original,
      collectionName,
      candidate:null,
      localId:null,
      binding:reference?'same':'direct',
      source:kugouSourceLabel(platform),
      format:null,
      returnedBitrateKbps:null,
      verifiedBitrateKbps:null,
      qualityCode:null,
      fromCache:result.kind==='cache',
      sourceKind:'kugou',
      downloadable:true,
      catalogDurationMs:meta.catalogDurationMs??original?.durationMs??null
    }
    if(result.kind==='cache'){
      const cached=result.cached
      return{
        now:{...baseNow,format:cached.format,returnedBitrateKbps:cached.bitrate,verifiedBitrateKbps:cached.verifiedBitrate??null,qualityCode:cached.qualityCode},
        stream:{kind:'file',filename:cached.filename,size:cached.size,mtime:cached.mtime,mime:cached.mime,cacheIdentity:cached.identity},
        kugouSnapshot:snapshot
      }
    }
    return{
      now:{...baseNow,format:result.format,returnedBitrateKbps:result.bitrateKbps,qualityCode:result.qualityCode},
      stream:{kind:'remote',url:result.url,cacheMetadata:{identity:result.cacheIdentity,format:result.format,bitrate:result.bitrateKbps,qualityCode:result.qualityCode,durationMs:result.durationMs}},
      kugouSnapshot:snapshot
    }
  }
  async resolve(target:PlaybackTarget,options:ResolveOptions):Promise<ResolvedPlayback>{
    const quality=options.quality??320
    let reference:TrackReference|null=null,original:Track|null=null,collectionName:string|null=null
    let localId:string|null=target.kind==='local'?target.localId:null,candidate:SourceCandidate|null=null,binding:PlaybackNow['binding']='direct'
    if(target.kind==='original'){
      reference=target.reference
      const value=this.db.getOriginal(reference),collection=this.db.getCollection(reference.collectionId),signature=this.db.originalSignature(reference)
      if(value&&collection){
        original=publicOriginal(value);collectionName=collection.collection.name
      }else if(!options.kugouSnapshot){
        throw new PlayerError('TRACK_NOT_FOUND')
      }
      // 1) One-time preview override (GD candidate)
      if(options.override&&value){
        candidate=options.override;binding=compareCandidate(value,candidate).decision==='matched'?'same':'alternative'
      }else{
        const saved=value?this.db.getBinding(reference):null
        // 2) Local binding
        if(saved?.target.kind==='local'){
          localId=saved.target.localId;binding='local'
        // 3) Manual user choice (chosen_by_user = 1)
        }else if(saved?.target.kind==='candidate'&&saved.selected&&value){
          candidate=this.candidate(saved.target.candidate,saved.candidate);binding=compareCandidate(value,candidate).decision==='matched'?'same':'alternative'
        }else{
          // 4) Kugou direct (cache first even logged out, then /v5/url if authenticated)
          if(!options.skipKugou){
            const snap=options.kugouSnapshot
            const meta:KugouAudioMeta|null=snap
              ?{hash:snap.hash,albumId:snap.albumId,albumAudioId:snap.albumAudioId,catalogDurationMs:snap.catalogDurationMs}
              :value?this.db.getOriginalKugouMeta(reference):null
            if(meta){
              const kg=await this.resolveKugouStream(meta,quality,{force:options.force,recovery:options.recovery,isCurrent:options.isCurrent})
              if(options.isCurrent&&!options.isCurrent())throw new PlayerError('PLAYBACK_CANCELLED')
              if(kg.ok){
                return this.kugouResolvedToPlayback(meta,kg.result,reference,original,collectionName,snap?.platform??null)
              }
            }
          }
          // 5) GD fallback (never mutates p3_bindings when Kugou is attempted)
          if(!value)throw new PlayerError('MEDIA_UNAVAILABLE')
          if(saved?.target.kind==='candidate'){
            candidate=this.candidate(saved.target.candidate,saved.candidate);binding=compareCandidate(value,candidate).decision==='matched'?'same':'alternative'
          }else{
            const match=await this.music.match(reference,options.force)
            if(options.isCurrent&&!options.isCurrent())throw new PlayerError('PLAYBACK_CANCELLED')
            if(signature!==this.db.originalSignature(reference))throw new PlayerError('TRACK_CHANGED')
            const latest=this.db.getBinding(reference)
            if(latest?.target.kind==='local'){localId=latest.target.localId;binding='local'}
            else if(latest?.target.kind==='candidate'){candidate=this.candidate(latest.target.candidate,latest.candidate);binding=compareCandidate(value,candidate).decision==='matched'?'same':'alternative'}
            else{
              candidate=match.candidates.find(item=>candidateKey(item.candidate)===match.automaticCandidate)?.candidate??null
              if(!candidate)throw new PlayerError(match.status==='not_found'?'NO_ORIGINAL':'NEEDS_VERSION',true)
              binding='same';this.db.saveBinding(reference,'original',{target:{kind:'candidate',candidate:{providerId:candidate.providerId,sourceId:candidate.sourceId,trackId:candidate.trackId}},candidate},false)
            }
          }
        }
      }
    }else if(target.kind==='kugou_search'){
      const rec=this.music.getKugouSearchRecord(target.id)
      const snap=options.kugouSnapshot??rec?.snapshot??null
      if(!snap)throw new PlayerError('MEDIA_UNAVAILABLE')
      const display:Track={
        position:0,
        title:rec?.title??'未知曲目',
        filename:null,
        artist:rec?.artists.join('、')||null,
        album:rec?.album??null,
        durationMs:rec?.durationMs??snap.catalogDurationMs??null,
        version:null
      }
      const meta:KugouAudioMeta={hash:snap.hash,albumId:snap.albumId,albumAudioId:snap.albumAudioId,catalogDurationMs:snap.catalogDurationMs??display.durationMs}
      const kg=await this.resolveKugouStream(meta,quality,{force:options.force,recovery:options.recovery,isCurrent:options.isCurrent})
      if(options.isCurrent&&!options.isCurrent())throw new PlayerError('PLAYBACK_CANCELLED')
      if(kg.ok)return this.kugouResolvedToPlayback(meta,kg.result,null,display,null,snap.platform??null)
      throw new PlayerError(kg.failure.code==='SESSION_INVALID'?'MEDIA_UNAVAILABLE':'NO_ORIGINAL',false)
    }else if(target.kind==='candidate')candidate=this.candidate(target.candidate)
    if(localId){
      const local=this.db.getLocal(localId);if(!local||local.missing)throw new PlayerError('LOCAL_FILE_MISSING')
      return{stream:{kind:'file',filename:local.filename,size:local.size,mtime:local.mtime,mime:local.format==='MP3'?'audio/mpeg':local.format==='FLAC'?'audio/flac':'audio/wav'},
        now:{title:local.name,artist:null,album:null,version:null,expectedDurationMs:local.durationMs,reference,original,collectionName,candidate:null,localId,binding:reference?'local':'direct',source:'本地文件',localStamp:local.size+':'+local.mtime,format:local.format,returnedBitrateKbps:null,verifiedBitrateKbps:local.bitrateKbps,qualityCode:null,fromCache:false,sourceKind:'local',downloadable:true,catalogDurationMs:original?.durationMs??local.durationMs??null},
        kugouSnapshot:null}
    }
    if(!candidate)throw new PlayerError('MEDIA_UNAVAILABLE')
    const identity=candidateKey(candidate),cached=options.force||options.recovery?null:this.cache.lookup(identity,quality)
    const now:PlaybackNow={title:candidate.title,artist:candidate.artists.join('、')||null,album:candidate.album,version:candidateVersion(candidate.title),expectedDurationMs:candidate.durationMs,reference,original,collectionName,candidate,localId:null,binding,source:'GD 音乐台 · 网易云',format:null,returnedBitrateKbps:null,verifiedBitrateKbps:null,qualityCode:null,fromCache:Boolean(cached),sourceKind:'gd',downloadable:true,catalogDurationMs:original?.durationMs??candidate.durationMs??null}
    if(cached)return{now:{...now,format:cached.format,returnedBitrateKbps:cached.bitrate,verifiedBitrateKbps:cached.verifiedBitrate??null,qualityCode:cached.qualityCode},stream:{kind:'file',filename:cached.filename,size:cached.size,mtime:cached.mtime,mime:cached.mime,cacheIdentity:identity},kugouSnapshot:null}
    const address=await this.adapter.resolvePlayback(candidate,{attempts:options.attempts,quality,recovery:options.recovery,force:options.force||options.recovery})
    const actual=inferAudioQuality({qualityCode:address.qualityCode,bitrate:address.bitrate}),fallbackCache=options.force||options.recovery||actual===null?null:this.cache.lookup(identity,actual)
    if(fallbackCache)return{now:{...now,fromCache:true,format:fallbackCache.format,returnedBitrateKbps:fallbackCache.bitrate,verifiedBitrateKbps:fallbackCache.verifiedBitrate??null,qualityCode:fallbackCache.qualityCode},stream:{kind:'file',filename:fallbackCache.filename,size:fallbackCache.size,mtime:fallbackCache.mtime,mime:fallbackCache.mime,cacheIdentity:identity},kugouSnapshot:null}
    return{now:{...now,returnedBitrateKbps:address.bitrate,qualityCode:address.qualityCode},stream:{kind:'remote',url:address.url,cacheMetadata:{identity,format:null,bitrate:address.bitrate,qualityCode:address.qualityCode,durationMs:candidate.durationMs}},kugouSnapshot:null}
  }
  invalidate(candidate:SourceCandidate|null):void{if(candidate)this.cache.invalidate(candidateKey(candidate))}
  invalidateKey(identity:string):void{this.cache.invalidate(identity)}
}
