import {app} from 'electron'
import type {BrowserWindow} from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import type {KugouTransport,KugouOperation} from './account/protocol.ts'
import {AccountError,beijingDateString} from './account/protocol.ts'
import type {MusicDatabase} from './database.ts'
import type {AccountController} from './account/controller.ts'
import type {CredentialVault} from './vault.ts'
import type {NeteaseTransport,NeteaseOperation,NeteaseSession,NeteaseResponse} from './account/netease-protocol.ts'
import {NeteaseError} from './account/netease-protocol.ts'
import {SongCache} from './player/cache.ts'
import {generatedWav} from './playback-smoke.ts'
import {parseKugouSearchResponse} from './music/kugou-search.ts'
import {matchCandidates} from './music/matching.ts'
export class NeteaseSmokeTransport implements NeteaseTransport{
  mode:'wait'|'confirm'|'full'='wait'
  async call(operation:NeteaseOperation,_context:NeteaseSession|null,params:Record<string,unknown>={},signal?:AbortSignal):Promise<NeteaseResponse>{
    if(signal?.aborted)throw new NeteaseError('CANCELLED')
    await delay(10,undefined,{signal})
    const reply=(body:Record<string,unknown>,cookies:Record<string,string>={}):NeteaseResponse=>({body,cookies})
    if(operation==='qr_key')return reply({code:200,data:{unikey:'netease-isolated-smoke-key'}})
    if(operation==='qr_check')return reply({code:this.mode==='wait'?801:this.mode==='confirm'?802:803},this.mode==='full'?{MUSIC_U:'netease-isolated-synthetic-cookie'}:{})
    if(operation==='identity')return reply({code:200,account:{id:9000001},profile:{nickname:'网易云验证账号'}})
    if(operation==='vip')return reply({code:200,data:{associator:{vipCode:1,expireTime:Date.parse('2099-01-01T00:00:00Z')}}})
    if(operation==='directory')return reply({code:200,more:false,playlist:[{id:700001,name:'私密验证歌单',privacy:10,trackCount:1,creator:{userId:9000001,nickname:'网易云验证账号'}},{id:700002,name:'公开验证歌单',privacy:0,trackCount:1,creator:{userId:9000001,nickname:'网易云验证账号'}}]})
    if(operation==='playlist'){const id=String(params.id)==='700001'?1001:1002;return reply({code:200,playlist:{trackIds:[{id}],tracks:[{id,name:'网易云验证曲目',ar:[{name:'验证歌手'}],al:{name:'验证专辑'},dt:42000}]}})}
    throw new NeteaseError('RESPONSE_INVALID')
  }
}
export class P2SmokeTransport implements KugouTransport{
  private root:string;private polls=0
  constructor(root:string){this.root=root}
  async call(operation:KugouOperation,_context:unknown,params:Record<string,string|number>={},signal?:AbortSignal):Promise<Record<string,unknown>>{
    if(signal?.aborted)throw new AccountError('ACCOUNT_CANCELLED')
    let mode='full';try{mode=JSON.parse(fs.readFileSync(path.join(this.root,'mode.json'),'utf8')).mode}catch{}
    if(operation==='qr_key'){this.polls=0;return{status:1,data:{qrcode:'p2-synthetic-qr'}}}
    if(operation==='qr_check'){this.polls++;return{status:1,data:{status:mode==='qr-wait'?1:mode==='confirm-wait'?2:mode==='refusal'?0:4,userid:'12345678',token:'p2-isolated-synthetic-token'}}}
    if(operation==='identity')return mode==='invalid'?{status:0}:{status:1,data:{userid:'12345678',nickname:'账号布局验证'}}
    if(operation==='vip_info'){
      const today=beijingDateString(),yesterday=beijingDateString(Date.now()-86400_000)
      const claimed=fs.existsSync(path.join(this.root,'vip-claimed.flag'))
      return{status:1,data:{is_vip:0,busi_vip:[{busi_type:'concept',is_vip:mode==='vip-empty'&&!claimed?0:1,product_type:'tvip',is_paid_vip:0,vip_begin_time:`${claimed?today:yesterday} 08:00:00`,vip_end_time:'2099-01-01 08:00:00'}]}}
    }
    if(operation==='youth_day_vip'){
      fs.writeFileSync(path.join(this.root,'vip-claimed.flag'),'1')
      return{status:1,error_code:0,data:{}}
    }
    const lists=[{listid:1,type:0,source:1,is_def:1,name:'默认收藏',count:0},{listid:2,type:0,source:1,is_def:2,name:'我喜欢',count:103},{listid:3,type:0,source:1,is_def:0,name:'窗边的音乐',count:2},...(mode==='removed'?[]:[{listid:4,type:1,source:2,is_def:0,name:'收藏原声带 · 专辑',count:3}])]
    if(operation==='directory')return{status:1,data:{userid:'12345678',list_count:lists.length,total_ver:1,info:lists}}
    if(mode==='timeout')throw new AccountError('ACCOUNT_TIMEOUT')
    const list=lists.find(item=>String(item.listid)===String(params.listid))!,page=Number(params.page),size=Number(params.pagesize),remaining=Math.max(0,Math.min(size,list.count-(page-1)*size))
    const tracks=Array.from({length:remaining},()=>({hash:'B'.repeat(32),name:'布局歌手 - 同一歌曲 (Original ver.)',singerinfo:[{name:'布局歌手'}],albuminfo:{name:'验证原声带'},timelen:42000}))
    return{status:1,data:{userid:'12345678',listid:list.listid,count:list.count,page,pagesize:size,list_ver:1,info:tracks}}
  }
}
export async function runP2Smoke(window:BrowserWindow,db:MusicDatabase,account:AccountController,vault:CredentialVault,phase:string,netease?:{vault:CredentialVault;transport:NeteaseSmokeTransport}):Promise<void>{
  window.webContents.setAudioMuted(true)
  const root=path.dirname(app.getPath('userData')),report:Record<string,unknown>={at:new Date().toISOString(),phase,testProtocol:2,suite:'account',scale:1,functional:false,packaged:app.isPackaged,network:'synthetic account transport; no external requests',schemaVersion:db.schemaVersion()}
  const evaluate=<T>(code:string):Promise<T>=>window.webContents.executeJavaScript(code,true) as Promise<T>
  const wait=async(check:()=>boolean):Promise<void>=>{const end=Date.now()+10000;while(Date.now()<end){if(check())return;await delay(30)}throw new Error('P2_SMOKE_WAIT')}
  const waitUI=async(code:string):Promise<void>=>{const end=Date.now()+10000;while(Date.now()<end){if(await evaluate<boolean>(code))return;await delay(30)}await capture('failed-ui');throw new Error('P2_SMOKE_UI_WAIT: '+code)}
  const click=async(selector:string):Promise<void>=>{await evaluate('document.querySelector('+JSON.stringify(selector)+').click()');await delay(90)}
  const set=async(value:unknown):Promise<void>=>{assert((await evaluate<{ok:boolean}>('window.suMusic.setPreferences('+JSON.stringify(value)+')')).ok);await delay(120)}
  const capture=async(name:string):Promise<void>=>{await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');await delay(150);fs.writeFileSync(path.join(root,name+'.png'),(await window.webContents.capturePage()).toPNG())}
  const mode=(value:string)=>fs.writeFileSync(path.join(root,'mode.json'),JSON.stringify({mode:value}))
  try{
    await set({currentPage:'settings',theme:'day'})
    if(phase==='resume'){
      assert(JSON.stringify(await vault.read()).includes('p2-isolated-synthetic-token'));report.encryptedSessionReadInNewProcess=true
      await account.restore();await wait(()=>account.snapshot().sync.phase==='completed');assert.equal(db.getCollections().length,4);assert.equal(db.getCollections().find(item=>item.name==='我喜欢')!.positionCount,103)
      report.storedSessionRestored=true;report.repeatedSyncNoDuplicates=true
    }else{
      const token='p2-isolated-synthetic-token'
      assert.equal(await evaluate<boolean>('Boolean(document.querySelector("[data-kugou-platform-select]"))'),true)
      report.platformSelectorVisibleLoggedOut=true
      mode('qr-wait');await click('[data-start-login]');await wait(()=>account.snapshot().phase==='waiting_scan');await capture('day-qr');assert.equal(await evaluate<boolean>('Boolean(document.querySelector("[data-login-qr]"))'),true)
      mode('refusal')
      await wait(()=>account.snapshot().phase==='invalidated');assert.equal(await evaluate<boolean>('Boolean(document.querySelector("[data-login-qr]"))'),false);assert.equal(account.snapshot().qrPolling,false);report.refusalStopsPolling=true
      mode('confirm-wait');await click('[data-start-login]');await wait(()=>account.snapshot().phase==='waiting_confirm');await capture('waiting-confirm');mode('full')
      await wait(()=>account.snapshot().sync.phase==='completed');assert.equal(db.getCollections().length,4);assert.equal(account.snapshot().sync.positionCount,108);report.loginAndCompleteSync=true
      assert(vault.available());assert(!fs.readFileSync(vault.filename).includes(token));assert(!(await evaluate<string>('window.suMusic.getState().then(value=>JSON.stringify(value))')).includes(token));report.realWindowsSessionEncryption=true
      await wait(()=>account.snapshot().vip?.status==='loaded')
      assert.equal(await evaluate<boolean>('Boolean(document.querySelector("[data-kugou-vip-section]"))'),true)
      assert.equal(await evaluate<string>('document.querySelector("[data-sidebar-vip-badge]")?.textContent?.trim()||""'),'VIP')
      assert.equal(await evaluate<boolean>('document.querySelector("[data-claim-daily-vip]")?.disabled===true'),false)
      assert.equal(await evaluate<string>('document.querySelector("[data-claim-daily-vip]")?.textContent?.trim()||""'),'续领每日 VIP')
      mode('qr-wait');await click('[data-switch-kugou-platform]')
      await wait(()=>account.snapshot().pendingPlatform==='concept'&&Boolean(account.snapshot().qrImage))
      assert.equal(account.snapshot().phase,'authenticated')
      assert.equal(account.snapshot().platform,'standard')
      assert(await evaluate<boolean>('document.body.innerText.includes("请用酷狗概念版扫码")'))
      await click('[data-cancel-login]')
      await wait(()=>account.snapshot().pendingPlatform===null&&!account.snapshot().qrImage)
      assert.equal(account.snapshot().phase,'authenticated')
      assert.equal(account.snapshot().platform,'standard')
      assert.equal((await vault.read<{platform?:string}>())?.platform,'standard')
      report.crossPlatformSwitchCancelPreservesSession=true
      mode('vip-empty');await click('[data-refresh-kugou-vip]')
      await wait(()=>!Boolean(account.snapshot().qrImage)&&account.snapshot().vip?.isVip===false&&account.snapshot().vip?.claimedToday===false)
      await click('[data-claim-daily-vip]')
      await wait(()=>account.snapshot().vip?.claimPhase==='claimed'&&account.snapshot().vip?.claimedToday===true)
      assert.equal(await evaluate<boolean>('document.querySelector("[data-claim-daily-vip]")?.disabled===true'),true)
      assert.equal(await evaluate<string>('document.querySelector("[data-claim-daily-vip]")?.textContent?.trim()||""'),'已领取VIP')
      assert.equal(await evaluate<string>('document.querySelector("[data-sidebar-vip-badge]")?.textContent?.trim()||""'),'VIP')
      assert(!(await evaluate<string>('document.body.innerText')).includes(token))
      report.vipClaimAndSidebarBadgeVerified=true
      await click('[data-nav="library"]');await delay(150);assert.equal(await evaluate<number>('document.querySelectorAll("[data-collections] .collection-card").length'),4);await capture('day-library')
      await click('[data-sidebar-vip-badge]');await delay(120)
      assert.equal(await evaluate<boolean>('Boolean(document.querySelector("[data-kugou-vip-section]"))'),true)
      report.sidebarVipBadgeNavigatesToSettings=true
      await click('[data-nav="library"]');await delay(120)
      await click('[data-collections] .collection-card:nth-child(2)');await click('[data-pin-current]');assert(db.getCollections().find(item=>item.name==='我喜欢')!.pinned);report.pinAndDetail=true
      await click('.back-button');await set({theme:'night',libraryView:'list'});await capture('night-list')
      mode('timeout');await account.sync();assert.equal(account.snapshot().sync.phase,'failed');assert.equal(db.getCollections().length,4);report.failedSyncKeepsCache=true
      mode('removed');await account.sync();assert.equal(db.getCollections().length,3);report.cancelledFavoriteRemoved=true
      mode('full');await account.sync();assert.equal(db.getCollections().length,4);report.favoriteAddedAgain=true
      mode('full');report.sessionPreparedForResume=true
      const selectedCollection=db.getCollections().find(item=>item.positionCount===103)!,reference={collectionId:selectedCollection.id,position:1},original=db.getOriginal(reference)!
      db.saveMatch(reference,db.originalSignature(reference)!,matchCandidates(original,[]))
      const hash='c'.repeat(32),title='酷狗选版验证',artist='验证歌手',query=`${original.title} ${original.artist?.split(/[、，,/]+/)[0]??''}`.trim().slice(0,180)
      const parsed=parseKugouSearchResponse({status:1,data:{total:1,lists:[{FileHash:hash,SongName:title,SingerName:artist,AlbumName:'测试选版专辑',Duration:8,AlbumID:7,MixSongID:8}]}},query,1,20,'standard')
      db.setSourceCache('kugou-search',createHash('sha256').update(`${query}|1|20`).digest('hex'),parsed.result,600000)
      db.setSourceCache('kugou-search-records',createHash('sha256').update(JSON.stringify([query,1,20,'standard'])).digest('hex'),parsed.records,600000)
      for(const item of parsed.records)db.setSourceCache('kugou-search-item',item.id,item,7*86400000)
      const fixtureCache=new SongCache(db,app.getPath('userData'))
      try{const bytes=generatedWav(8000),writer=fixtureCache.createWriter({identity:'kugou:'+hash,format:'WAV',bitrate:320,qualityCode:320,durationMs:8000},bytes.length,'audio/wav');assert(writer);writer.write(0,bytes);writer.finishRange()}finally{fixtureCache.close()}
      await set({currentPage:'library',libraryView:'grid',theme:'day'})
      await evaluate('Array.from(document.querySelectorAll("[data-collections] .collection-card")).find(item=>item.textContent.includes("103 首")).click()');await delay(120)
      await click('[data-track-position="1"]');await click('[data-edit-version]')
      await waitUI('Boolean(document.querySelector("[data-use-kugou-once]"))')
      report.kugouVersionCandidatesVisible=true
      const priorBinding=JSON.stringify(db.getBinding(reference))
      await click('[data-use-kugou-once]');await waitUI('window.suMusic.getPlayer().then(result=>result.ok&&result.value.phase==="playing"&&result.value.now.sourceKind==="kugou"&&result.value.now.title==="酷狗选版验证")')
      assert.equal(JSON.stringify(db.getBinding(reference)),priorBinding)
      assert((await evaluate<{ok:boolean}>('window.suMusic.playerCommand({type:"control",action:"pause"})')).ok)
      await click('[data-edit-version]');await waitUI('Boolean(document.querySelector("[data-use-kugou-remember]"))')
      await click('[data-use-kugou-remember]');await waitUI('window.suMusic.getPlayer().then(result=>result.ok&&result.value.phase==="playing"&&result.value.now.title==="酷狗选版验证")')
      assert(db.getBinding(reference)?.selected);assert.equal(db.getBinding(reference)?.kugouSnapshot?.hash,hash)
      assert(!(await evaluate<string>('window.suMusic.getCollection('+JSON.stringify(reference.collectionId)+').then(value=>JSON.stringify(value))')).includes(hash))
      await capture('kugou-version-remember')
      assert((await evaluate<{ok:boolean}>('window.suMusic.playerCommand({type:"control",action:"stop"})')).ok)
      report.kugouVersionOnceAndRememberViaUi=true;report.kugouChosenVersionDecodedFromCache=true
    }
    if(netease){
      if(phase==='first'){
        await set({currentPage:'settings',theme:'day'})
        netease.transport.mode='wait';await click('[data-netease-login]');await wait(()=>account.snapshot().netease.phase==='waiting_scan')
        assert(await evaluate<boolean>('Boolean(document.querySelector("[data-netease-qr] img"))'))
        await evaluate('document.querySelector("[data-netease-qr]").scrollIntoView({block:"center"})');await capture('netease-day-qr')
        await click('[data-netease-cancel-login]');assert(!account.snapshot().netease.qrImage);assert.equal(account.snapshot().kugou.phase,'authenticated')
        netease.transport.mode='confirm';await click('[data-netease-login]');await wait(()=>account.snapshot().netease.phase==='waiting_confirm')
        netease.transport.mode='full';await wait(()=>account.snapshot().netease.sync.phase==='completed'&&account.snapshot().netease.vip?.status==='loaded')
        assert.equal(account.snapshot().activeProvider,'netease');assert.equal(db.getCollections().length,2)
        const text=await evaluate<string>('window.suMusic.getState().then(value=>JSON.stringify(value))')
        assert(!text.includes('netease-isolated-synthetic-cookie'));assert(!fs.readFileSync(netease.vault.filename).includes('netease-isolated-synthetic-cookie'))
        assert.equal(await evaluate<string>('document.querySelector("[data-sidebar-vip-badge]")?.textContent?.trim()'), 'VIP')
        await evaluate('document.querySelector("[data-netease-vip]").scrollIntoView({block:"center"})');await capture('netease-day-vip')
        await set({theme:'night'});await capture('netease-night-vip')
        await click('[data-switch-kugou]');assert.equal(account.snapshot().activeProvider,'kugou')
        report.neteaseQrUiAndCancellation=true;report.neteaseEncryptedSession=true;report.neteasePrivateFixtureSync=true;report.neteaseVipBothThemes=true
      }else{
        assert.equal(account.snapshot().netease.authMode,'qr');assert.equal(account.snapshot().netease.account?.uid,'9000001')
        assert.equal((await netease.vault.read<{uid:string}>())?.uid,'9000001');assert(account.hasNeteaseSession())
        report.neteaseSessionRestoredInNewProcess=true
      }
    }
    if(phase==='resume'){
      await account.logout();assert.equal(fs.existsSync(vault.filename),false);assert.equal(db.getCollections().length,4);report.logoutKeepsCache=true
      await capture('logged-out-cache')
    }
    report.passed=true
  }catch(error){report.passed=false;report.error=error instanceof Error?error.message:'P2_SMOKE_FAILED';throw error}
  finally{fs.writeFileSync(path.join(root,'report-'+phase+'.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report))}
}
