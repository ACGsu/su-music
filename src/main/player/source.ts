import type {InternalKugouSnapshot,InternalNeteaseSnapshot,MusicDatabase,PlaybackIdentity} from '../database.ts'
import {createHash} from 'node:crypto'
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
import {compareCandidate,matchCandidates} from '../music/matching.ts'
import {CrossSourceMatcher} from '../music/cross-match.ts'
import type {KugouSearchRecord} from '../music/kugou-search.ts'
import type {NeteaseSongMeta,NeteaseSongResult,NeteaseSongFailure} from '../account/netease-protocol.ts'
import {candidateVersion} from '../music/catalog.ts'
import {PlayerError} from './errors.ts'
import {SourceError} from '../music/errors.ts'
import {publicTrack,withoutAudioExtension} from '../../shared/track-name.ts'
import type {AudioQuality,NeteaseLevel} from '../../shared/audio-quality.ts'
import {inferAudioQuality,kugouQualityPlan,neteaseQualityPlan} from '../../shared/audio-quality.ts'

export interface KugouAudioResolver {
  hasSession(): boolean
  platform(): KugouPlatform | null
  resolve(meta: KugouAudioMeta, kugouParam: '128' | '320' | 'flac', signal?: AbortSignal): Promise<KugouSongUrlResult>
}
export interface NeteaseAudioResolver {
  hasSession(): boolean
  resolve(meta: NeteaseSongMeta, level: NeteaseLevel, signal?: AbortSignal): Promise<NeteaseSongResult>
}
export type ResolvedStreamResult =
  | { kind: 'cache'; cached: CachedAudio; sourceKind: 'netease' | 'kugou' | 'gd' }
  | {
      kind: 'remote'
      url: string
      format: 'MP3' | 'FLAC' | 'WAV' | null
      bitrateKbps: number | null
      qualityCode: number | null
      durationMs: number | null
      cacheIdentity: string
      sourceKind: 'netease' | 'kugou' | 'gd'
    }
export interface KugouStreamOptions {
  force?: boolean
  recovery?: boolean
  signal?: AbortSignal
  allowCache?: boolean
  isCurrent?: () => boolean
}
export interface ResolvedPlayback {now:PlaybackNow;stream:StreamSource;kugouSnapshot?:InternalKugouSnapshot|null;neteaseSnapshot?:InternalNeteaseSnapshot|null}
export interface ResolveOptions {
  attempts:PlaybackAttempts
  quality?:AudioQuality
  force?:boolean
  recovery?:boolean
  override?:SourceCandidate
  isCurrent?:()=>boolean
  skipKugou?:boolean
  skipNetease?:boolean
  skipGd?:boolean
  signal?:AbortSignal
  deadline?:number
  historyKind?:PlaybackNow['sourceKind']
  preferredKind?:'netease'|'kugou'
  historyNow?:PlaybackNow|null
  kugouOverride?:KugouSearchRecord|null
  neteaseSnapshot?:InternalNeteaseSnapshot|null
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
  private netease:NeteaseAudioResolver|null=null
  private diagLog:((event:{source:'kugou'|'netease'|'gd';stage:'song_url'|'cross_match';code:string;fatal?:boolean;quality?:number})=>void)|null=null
  private cross:CrossSourceMatcher
  constructor(db:MusicDatabase,music:MusicSourceService,adapter:GdNeteaseAdapter,cache:SongCache){this.db=db;this.music=music;this.adapter=adapter;this.cache=cache;this.cross=new CrossSourceMatcher(db,music,cache)}
  setKugouResolver(resolver:KugouAudioResolver|null):void{this.kugou=resolver}
  setNeteaseResolver(resolver:NeteaseAudioResolver|null):void{this.netease=resolver}
  setDiagnosticLogger(logger:((event:{source:'kugou'|'netease'|'gd';stage:'song_url'|'cross_match';code:string;fatal?:boolean;quality?:number})=>void)|null):void{this.diagLog=logger}
  candidate(id:CandidateId,snapshot?:SourceCandidate):SourceCandidate{
    const item=snapshot??this.db.getSourceCache<SourceCandidate>('candidate',candidateKey(id))
    if(!item||candidateKey(item)!==candidateKey(id))throw new SourceError('CANDIDATE_NOT_FOUND')
    return item
  }
  rememberSnapshot(candidate:SourceCandidate):void{this.db.setSourceCache('candidate',candidateKey(candidate),candidate,86400000)}
  localMatches(now:PlaybackNow):boolean{const local=now.localId?this.db.getLocal(now.localId):null;return Boolean(local&&!local.missing&&(!now.localStamp||now.localStamp===local.size+':'+local.mtime))}
  identity(target:PlaybackTarget,now:PlaybackNow|null,override?:SourceCandidate,kugouSnapshot?:InternalKugouSnapshot|null,neteaseSnapshot?:InternalNeteaseSnapshot|null):PlaybackIdentity{
    if(now?.localId)return{local:{id:now.localId,stamp:now.localStamp}}
    if(now?.sourceKind==='netease'&&neteaseSnapshot)return{originalKey:'netease:'+neteaseSnapshot.songId,candidateKey:'gd:netease:'+neteaseSnapshot.songId}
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
  chooseKugou(reference:TrackReference,id:string,persistence:'once'|'remember'):KugouSearchRecord{
    if(!this.db.getOriginal(reference))throw new PlayerError('TRACK_NOT_FOUND')
    const record=this.music.getKugouSearchRecord(id)
    if(!record)throw new SourceError('CANDIDATE_NOT_FOUND')
    if(persistence==='remember')this.db.saveBinding(reference,'alternative',{target:{kind:'kugou_search',id},kugouSnapshot:record.snapshot,display:{title:record.title,artist:record.artists.join('、')||null,album:record.album,durationMs:record.durationMs}})
    return record
  }
  private guard(options:ResolveOptions):void{
    if(options.isCurrent&&!options.isCurrent())throw new PlayerError('PLAYBACK_CANCELLED')
    if(options.deadline!==undefined&&Date.now()>=options.deadline)throw new PlayerError('MEDIA_UNAVAILABLE')
    if(options.signal?.aborted)throw new PlayerError('PLAYBACK_CANCELLED')
  }
  private async bounded<T>(promise:Promise<T>,options:ResolveOptions):Promise<T>{
    this.guard(options)
    const signal=options.signal
    if(!signal)return promise
    return new Promise<T>((resolve,reject)=>{
      const abort=()=>{try{this.guard(options)}catch(error){reject(error)}}
      signal.addEventListener('abort',abort,{once:true})
      promise.then(value=>{signal.removeEventListener('abort',abort);try{this.guard(options);resolve(value)}catch(error){reject(error)}},error=>{signal.removeEventListener('abort',abort);reject(error)})
      if(signal.aborted)abort()
    })
  }
  private candidateFromNetease(snapshot:InternalNeteaseSnapshot):SourceCandidate{
    const candidate:SourceCandidate={providerId:'gd',sourceId:'netease',trackId:snapshot.songId,title:snapshot.title,artists:snapshot.artist?.split('、').filter(Boolean)??[],album:snapshot.album,aliases:[],durationMs:snapshot.catalogDurationMs,metadataComplete:Boolean(snapshot.catalogDurationMs&&snapshot.artist)}
    this.rememberSnapshot(candidate);return candidate
  }
  private snapshotFromCandidate(candidate:SourceCandidate):InternalNeteaseSnapshot{return{kind:'netease',songId:candidate.trackId,title:candidate.title,artist:candidate.artists.join('、')||null,album:candidate.album,version:candidateVersion(candidate.title),catalogDurationMs:candidate.durationMs,level:null}}
  private recordingFromSnapshot(snapshot:InternalNeteaseSnapshot):Track{return{position:0,title:snapshot.title,filename:null,artist:snapshot.artist,album:snapshot.album,version:snapshot.version,durationMs:snapshot.catalogDurationMs}}
  private async gdMatchRecording(recording:Track,options:ResolveOptions):Promise<SourceCandidate>{
    const found=await this.bounded(this.adapter.search(((recording.title??recording.filename??'')+' '+(recording.artist??'')).trim().slice(0,200),Boolean(options.force),options.signal),options)
    const matched=matchCandidates(recording,found.candidates)
    const candidate=matched.candidates.find(item=>candidateKey(item.candidate)===matched.automaticCandidate)?.candidate
    if(!candidate)throw new PlayerError('NO_ORIGINAL',true)
    this.rememberSnapshot(candidate);return candidate
  }
  async resolveNeteaseStream(meta:NeteaseSongMeta,quality:AudioQuality,options:KugouStreamOptions={}):Promise<{ok:true;result:ResolvedStreamResult}|{ok:false;failure:NeteaseSongFailure}>{
    const plan=neteaseQualityPlan(quality),identity='netease:'+meta.songId
    if(options.allowCache!==false&&!options.force&&!options.recovery){const cached=this.cache.lookupAny(identity,plan.map(step=>step.cacheQuality));if(cached)return{ok:true,result:{kind:'cache',cached,sourceKind:'netease'}}}
    if(!this.netease?.hasSession())return{ok:false,failure:{ok:false,code:'SESSION_INVALID',fatalForTrack:true,message:'未登录网易云官方账号。'}}
    const timeout=AbortSignal.timeout(12_000),signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout
    let failure:NeteaseSongFailure={ok:false,code:'URL_UNAVAILABLE',fatalForTrack:false,message:'网易云未返回播放地址。'}
    for(const step of plan){
      if(options.isCurrent&&!options.isCurrent()||signal.aborted)return{ok:false,failure:{ok:false,code:options.signal?.aborted?'CANCELLED':'TIMEOUT',fatalForTrack:true,message:'网易云解析已终止。'}}
      try{
        const response=await this.netease.resolve(meta,step.level,signal)
        if(response.ok)return{ok:true,result:{kind:'remote',url:response.url,format:response.format,bitrateKbps:response.bitrateKbps,qualityCode:response.qualityCode,durationMs:response.durationMs,cacheIdentity:identity,sourceKind:'netease'}}
        failure=response
        if(response.fatalForTrack||['TIMEOUT','NETWORK_ERROR','HTTP_ERROR','RATE_LIMITED'].includes(response.code))break
      }catch{failure={ok:false,code:signal.aborted?'TIMEOUT':'NETWORK_ERROR',fatalForTrack:true,message:'网易云解析未能完成。'};break}
    }
    return{ok:false,failure}
  }
  private neteaseResolvedToPlayback(snapshot:InternalNeteaseSnapshot,result:ResolvedStreamResult,reference:TrackReference|null,original:Track|null,collectionName:string|null):ResolvedPlayback{
    const candidate=this.candidateFromNetease(snapshot)
    const now:PlaybackNow={title:snapshot.title,artist:snapshot.artist,album:snapshot.album,version:snapshot.version,expectedDurationMs:result.kind==='cache'?result.cached.durationMs:result.durationMs,reference,original,collectionName,candidate,localId:null,binding:reference?'same':'direct',source:'网易云官方',sourceKind:'netease',sourceIdentityKey:'ne:'+snapshot.songId,downloadable:true,catalogDurationMs:snapshot.catalogDurationMs,format:null,returnedBitrateKbps:null,verifiedBitrateKbps:null,qualityCode:null,fromCache:result.kind==='cache'}
    if(result.kind==='cache'){const cached=result.cached;return{now:{...now,format:cached.format,returnedBitrateKbps:cached.bitrate,verifiedBitrateKbps:cached.verifiedBitrate??null,qualityCode:cached.qualityCode},stream:{kind:'file',filename:cached.filename,size:cached.size,mtime:cached.mtime,mime:cached.mime,cacheIdentity:cached.identity},neteaseSnapshot:snapshot,kugouSnapshot:null}}
    const level: NeteaseLevel=result.qualityCode===999?'hires':result.qualityCode===740?'lossless':result.qualityCode===320?'exhigh':result.qualityCode===192?'higher':'standard'
    return{now:{...now,format:result.format,returnedBitrateKbps:result.bitrateKbps,qualityCode:result.qualityCode},stream:{kind:'remote',url:result.url,cacheMetadata:{identity:result.cacheIdentity,format:result.format,bitrate:result.bitrateKbps,qualityCode:result.qualityCode,durationMs:result.durationMs}},neteaseSnapshot:{...snapshot,level},kugouSnapshot:null}
  }
  private async officialChain(recording:Track,preferred:'netease'|'kugou',netease:InternalNeteaseSnapshot|null,kugou:InternalKugouSnapshot|null,reference:TrackReference|null,original:Track|null,collectionName:string|null,quality:AudioQuality,options:ResolveOptions):Promise<{resolved:ResolvedPlayback|null;netease:InternalNeteaseSnapshot|null}>{
    for(const kind of preferred==='netease'?['netease','kugou'] as const:['kugou','netease'] as const){
      this.guard(options)
      try{
        if(kind==='netease'&&!options.skipNetease){
          netease??=await this.bounded(this.cross.netease(kugou?.hash??reference?.collectionId??recording.title??'recording',recording,Boolean(this.netease?.hasSession()),options.signal),options)
          if(netease){const ne=await this.bounded(this.resolveNeteaseStream(netease,quality,{...options}),options);if(ne.ok)return{resolved:this.neteaseResolvedToPlayback(netease,ne.result,reference,original,collectionName),netease};this.diagLog?.({source:'netease',stage:'song_url',code:ne.failure.code,fatal:ne.failure.fatalForTrack,quality})}
        }
        if(kind==='kugou'&&!options.skipKugou){
          if(!kugou){const record=await this.bounded(this.cross.kugou(netease?.songId??reference?.collectionId??recording.title??'recording',recording,Boolean(this.kugou?.hasSession()),options.signal),options);kugou=record?.snapshot??null}
          if(kugou){const kg=await this.bounded(this.resolveKugouStream(kugou,quality,{...options}),options);if(kg.ok){const resolved=this.kugouResolvedToPlayback(kugou,kg.result,reference,recording,collectionName,kugou.platform);resolved.now.original=original;resolved.now.version=recording.version;return{resolved,netease}};this.diagLog?.({source:'kugou',stage:'song_url',code:kg.failure.code,fatal:kg.failure.fatalForTrack,quality})}
        }
      }catch(error){this.guard(options);if(error instanceof PlayerError&&error.code==='PLAYBACK_CANCELLED')throw error;this.diagLog?.({source:kind,stage:'cross_match',code:error instanceof SourceError?error.code:'INTERNAL_ERROR',quality})}
    }
    return{resolved:null,netease}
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
      sourceIdentityKey:'kg:'+createHash('sha256').update(meta.hash.toLowerCase()).digest('hex').slice(0,16),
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
    const deadline=options.deadline??Date.now()+25_000
    const timeout=AbortSignal.timeout(Math.max(1,deadline-Date.now()))
    options={...options,deadline,signal:options.signal?AbortSignal.any([options.signal,timeout]):timeout}
    this.guard(options)
    const quality=options.quality??320
    if(options.historyKind==='gd'&&options.historyNow?.candidate&&!options.skipGd){
      try{return await this.gdPlayback(options.historyNow.candidate,options.historyNow.reference,options.historyNow.original,options.historyNow.collectionName,options.historyNow.binding,quality,options)}catch{this.guard(options);options={...options,skipGd:true}}
    }
    if(options.historyKind&&(options.neteaseSnapshot||options.kugouSnapshot)){
      const snapshot=options.neteaseSnapshot
      const recording:Track=options.historyNow?.original??(snapshot?this.recordingFromSnapshot(snapshot):{position:0,title:options.historyNow?.title??'历史曲目',filename:null,artist:options.historyNow?.artist??null,album:options.historyNow?.album??null,durationMs:options.kugouSnapshot?.catalogDurationMs??null,version:options.historyNow?.version??null})
      const actual={...recording,title:options.historyNow?.title??recording.title,artist:options.historyNow?.artist??recording.artist,album:options.historyNow?.album??recording.album,version:options.historyNow?.version??recording.version,durationMs:options.historyNow?.expectedDurationMs??recording.durationMs}
      const chain=await this.officialChain(actual,options.historyKind==='kugou'?'kugou':'netease',snapshot??null,options.kugouSnapshot??null,options.historyNow?.reference??null,options.historyNow?.original??null,options.historyNow?.collectionName??null,quality,options)
      if(chain.resolved)return chain.resolved
      const candidate=chain.netease?this.candidateFromNetease(chain.netease):await this.gdMatchRecording(actual,options)
      return this.gdPlayback(candidate,options.historyNow?.reference??null,options.historyNow?.original??null,options.historyNow?.collectionName??null,options.historyNow?.binding??'direct',quality,options)
    }
    let reference:TrackReference|null=null,original:Track|null=null,collectionName:string|null=null
    let localId:string|null=target.kind==='local'?target.localId:null,candidate:SourceCandidate|null=null,binding:PlaybackNow['binding']='direct'
    if(target.kind==='original'){
      reference=target.reference
      const value=this.db.getOriginal(reference),collection=this.db.getCollection(reference.collectionId),signature=this.db.originalSignature(reference)
      if(value&&collection){
        original=publicOriginal(value);collectionName=collection.collection.name
      }else if(!options.kugouSnapshot&&!options.neteaseSnapshot){
        throw new PlayerError('TRACK_NOT_FOUND')
      }
      // 1) One-time preview override (GD candidate)
      if(options.kugouOverride&&value){
        const record=options.kugouOverride,recording:Track={position:0,title:record.title,filename:null,artist:record.artists.join('、')||null,album:record.album,durationMs:record.durationMs,version:candidateVersion(record.title)}
        const chain=await this.officialChain(recording,'kugou',null,record.snapshot,reference,original,collectionName,quality,options)
        if(chain.resolved){chain.resolved.now.binding='alternative';return chain.resolved}
        candidate=chain.netease?this.candidateFromNetease(chain.netease):await this.gdMatchRecording(recording,options);binding='alternative';options={...options,skipNetease:true,skipKugou:true}
      }else if(options.override&&value){
        candidate=options.override;binding=compareCandidate(value,candidate).decision==='matched'?'same':'alternative';options={...options,skipKugou:true}
      }else{
        const saved=value?this.db.getBinding(reference):null
        // 2) Local binding
        if(saved?.target.kind==='local'){
          localId=saved.target.localId;binding='local'
        }else if(saved?.target.kind==='kugou_search'&&saved.selected&&saved.kugouSnapshot&&saved.display){
          const recording:Track={position:0,title:saved.display.title,filename:null,artist:saved.display.artist,album:saved.display.album,durationMs:saved.display.durationMs,version:candidateVersion(saved.display.title)}
          const chain=await this.officialChain(recording,'kugou',null,saved.kugouSnapshot,reference,original,collectionName,quality,options)
          if(chain.resolved){chain.resolved.now.binding='alternative';return chain.resolved}
          candidate=chain.netease?this.candidateFromNetease(chain.netease):await this.gdMatchRecording(recording,options);binding='alternative';options={...options,skipNetease:true,skipKugou:true}
        // 3) Manual user choice (chosen_by_user = 1)
        }else if(saved?.target.kind==='candidate'&&saved.selected&&value){
          candidate=this.candidate(saved.target.candidate,saved.candidate);binding=compareCandidate(value,candidate).decision==='matched'?'same':'alternative';options={...options,skipKugou:true}
        }else{
          const meta=value?this.db.getOriginalKugouMeta(reference):null
          const kg=options.kugouSnapshot??(meta?{kind:'kugou' as const,...meta,platform:this.kugou?.platform()??null}:null)
          const ne=options.neteaseSnapshot??(value?this.db.getOriginalNeteaseSnapshot(reference):null)
          const chain=await this.officialChain(original??(ne?this.recordingFromSnapshot(ne):options.historyNow?.original??{position:0,title:'历史曲目',filename:null,artist:null,album:null,durationMs:kg?.catalogDurationMs??null,version:null}),options.preferredKind??(collection?.collection.provider==='netease'?'netease':'kugou'),ne,kg,reference,original,collectionName,quality,options)
          if(chain.resolved)return chain.resolved
          options={...options,skipNetease:true,skipKugou:true}
          // 5) GD fallback (never mutates p3_bindings when Kugou is attempted)
          if(!value)throw new PlayerError('MEDIA_UNAVAILABLE')
          if(saved?.target.kind==='candidate'){
            candidate=this.candidate(saved.target.candidate,saved.candidate);binding=compareCandidate(value,candidate).decision==='matched'?'same':'alternative'
          }else if(chain.netease){candidate=this.candidateFromNetease(chain.netease);binding='same'}else{
            const match=await this.bounded(this.music.match(reference,options.force,options.signal),options)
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
      const chain=await this.officialChain(display,'kugou',null,{...snap,...meta},null,display,null,quality,options)
      if(chain.resolved)return chain.resolved
      candidate=chain.netease?this.candidateFromNetease(chain.netease):await this.gdMatchRecording(display,options)
      options={...options,skipNetease:true,skipKugou:true}
    }else if(target.kind==='candidate')candidate=this.candidate(target.candidate)
    if(localId){
      const local=this.db.getLocal(localId);if(!local||local.missing)throw new PlayerError('LOCAL_FILE_MISSING')
      return{stream:{kind:'file',filename:local.filename,size:local.size,mtime:local.mtime,mime:local.format==='MP3'?'audio/mpeg':local.format==='FLAC'?'audio/flac':'audio/wav'},
        now:{title:local.name,artist:null,album:null,version:null,expectedDurationMs:local.durationMs,reference,original,collectionName,candidate:null,localId,binding:reference?'local':'direct',source:'本地文件',localStamp:local.size+':'+local.mtime,format:local.format,returnedBitrateKbps:null,verifiedBitrateKbps:local.bitrateKbps,qualityCode:null,fromCache:false,sourceKind:'local',downloadable:true,catalogDurationMs:original?.durationMs??local.durationMs??null},
        kugouSnapshot:null}
    }
    if(!candidate)throw new PlayerError('MEDIA_UNAVAILABLE')
    if(options.historyKind==='gd'&&!options.skipGd){
      try{return await this.gdPlayback(candidate,reference,original,collectionName,binding,quality,options)}catch{this.guard(options);options={...options,skipGd:true}}
    }
    if(!options.skipNetease||!options.skipKugou){
      const snapshot=this.snapshotFromCandidate(candidate)
      const chain=await this.officialChain(this.recordingFromSnapshot(snapshot),'netease',snapshot,null,reference,original,collectionName,quality,options)
      if(chain.resolved){chain.resolved.now.binding=binding;return chain.resolved}
    }
    if(options.skipGd)throw new PlayerError('MEDIA_UNAVAILABLE')
    return this.gdPlayback(candidate,reference,original,collectionName,binding,quality,options)
  }
  private async gdPlayback(candidate:SourceCandidate,reference:TrackReference|null,original:Track|null,collectionName:string|null,binding:PlaybackNow['binding'],quality:AudioQuality,options:ResolveOptions):Promise<ResolvedPlayback>{
    this.guard(options);if(options.skipGd)throw new PlayerError('MEDIA_UNAVAILABLE')
    const identity=candidateKey(candidate),cached=options.force||options.recovery?null:this.cache.lookup(identity,quality)
    const now:PlaybackNow={title:candidate.title,artist:candidate.artists.join('、')||null,album:candidate.album,version:candidateVersion(candidate.title),expectedDurationMs:candidate.durationMs,reference,original,collectionName,candidate,localId:null,binding,source:'GD 音乐台 · 网易云',format:null,returnedBitrateKbps:null,verifiedBitrateKbps:null,qualityCode:null,fromCache:Boolean(cached),sourceKind:'gd',sourceIdentityKey:'gd:'+candidate.trackId,downloadable:true,catalogDurationMs:original?.durationMs??candidate.durationMs??null}
    if(cached)return{now:{...now,format:cached.format,returnedBitrateKbps:cached.bitrate,verifiedBitrateKbps:cached.verifiedBitrate??null,qualityCode:cached.qualityCode},stream:{kind:'file',filename:cached.filename,size:cached.size,mtime:cached.mtime,mime:cached.mime,cacheIdentity:identity},kugouSnapshot:null}
    const address=await this.bounded(this.adapter.resolvePlayback(candidate,{attempts:options.attempts,quality,recovery:options.recovery,force:options.force||options.recovery,signal:options.signal}),options)
    const actual=inferAudioQuality({qualityCode:address.qualityCode,bitrate:address.bitrate}),fallbackCache=options.force||options.recovery||actual===null?null:this.cache.lookup(identity,actual)
    if(fallbackCache)return{now:{...now,fromCache:true,format:fallbackCache.format,returnedBitrateKbps:fallbackCache.bitrate,verifiedBitrateKbps:fallbackCache.verifiedBitrate??null,qualityCode:fallbackCache.qualityCode},stream:{kind:'file',filename:fallbackCache.filename,size:fallbackCache.size,mtime:fallbackCache.mtime,mime:fallbackCache.mime,cacheIdentity:identity},kugouSnapshot:null}
    return{now:{...now,returnedBitrateKbps:address.bitrate,qualityCode:address.qualityCode},stream:{kind:'remote',url:address.url,cacheMetadata:{identity,format:null,bitrate:address.bitrate,qualityCode:address.qualityCode,durationMs:candidate.durationMs}},kugouSnapshot:null}
  }
  invalidate(candidate:SourceCandidate|null):void{if(candidate)this.cache.invalidate(candidateKey(candidate))}
  invalidateKey(identity:string):void{this.cache.invalidate(identity)}
}
