import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, protocol, safeStorage, session, Tray } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { MusicDatabase } from './database.ts'
import { CredentialVault } from './vault.ts'
import type { EncryptionCodec } from './vault.ts'
import { NeteaseHttpTransport } from './account/netease-protocol.ts'
import { LocalLog } from './logging.ts'
import { APP_URL, DEVELOPMENT_URL, PRODUCTION_CSP, assetPath, isTrustedPage, safeCode } from './security.ts'
import { CHANNELS, validateKugouPlatform, validatePreferencesPatch } from '../shared/contracts.ts'
import type { AppState, Result } from '../shared/contracts.ts'
import { GdRequestBudget } from './music/budget.ts'
import { GdNeteaseAdapter } from './music/gd.ts'
import { MusicSourceService } from './music/service.ts'
import { DailyRecommendationService } from './music/daily.ts'
import { SourceError, sourceMessage } from './music/errors.ts'
import { validateCandidateId, validateOnlineSearchRequest, validateQuery, validateTrackReference } from '../shared/music.ts'
import { PublicHttpClient } from './music/http.ts'
import { KugouShareImporter } from './music/share.ts'
import { p1MockHttp, runP1Smoke } from './import-smoke.ts'
import { CollectionCoverCache } from './music/covers.ts'
import { TrackMetadataService } from './music/metadata.ts'
import { currentMetadataIdentity } from '../shared/metadata.ts'
import { AccountController, accountMessage } from './account/controller.ts'
import { KugouHttpTransport } from './account/protocol.ts'
import {P2SmokeTransport,NeteaseSmokeTransport,runP2Smoke} from './account-smoke.ts'
import {recordP2State} from './p2-observer.ts'
import {SongCache} from './player/cache.ts'
import {MediaRegistry} from './player/media.ts'
import {PlaybackSources} from './player/source.ts'
import {PlayerController} from './player/controller.ts'
import {PlayerError,playerMessage} from './player/errors.ts'
import {registerLocalFile} from './player/local.ts'
import {validateAudioCacheLimit,validateMediaEvent,validatePlayerCommand} from '../shared/playback.ts'
import type {PlaybackLibrary} from '../shared/playback.ts'
import {p3MockAudio,p3MockHttp,runP3Smoke,seedP3Smoke} from './playback-smoke.ts'
import {realAudioFetch,runRealAudio,seedRealControl} from './p3-real-audio.ts'
import {p4MockFetch,p4MockHttp,P4Transport,runP4Smoke,seedP4Smoke} from './layout-smoke.ts'
import { UpdateError, UpdateService, updateMessage, type Distribution } from './update.ts'
import { BackgroundPlayback } from './background.ts'
import { metadataSmokeResponse } from './metadata-smoke.ts'
import { AudioDownloadService } from './player/download.ts'
import { validateDownloadId, validateDownloadRequest, validateDownloadSave } from '../shared/download.ts'

protocol.registerSchemesAsPrivileged([{ scheme: 'su-music', privileges: { standard: true, secure: true, supportFetchAPI: true, stream:true } }])
app.setName('Su Music')
const normalUserData=app.getPath('userData')
const portableDirectoryValue=process.env.PORTABLE_EXECUTABLE_DIR,portableFileValue=process.env.PORTABLE_EXECUTABLE_FILE
const portableDirectoryCandidate=portableDirectoryValue&&path.isAbsolute(portableDirectoryValue)?path.resolve(portableDirectoryValue):null
const portableFileCandidate=portableFileValue&&path.isAbsolute(portableFileValue)&&/\.exe$/i.test(portableFileValue)?path.resolve(portableFileValue):null
const portableDirectory=app.isPackaged&&process.platform==='win32'&&portableDirectoryCandidate&&portableFileCandidate&&
  path.dirname(portableFileCandidate).toLocaleLowerCase()===portableDirectoryCandidate.toLocaleLowerCase()?portableDirectoryCandidate:null
const portableExecutable=portableDirectory?portableFileCandidate:null
const distribution:Distribution=!app.isPackaged?'development':portableDirectory?'portable':'installed'
const p1Smoke = process.argv.includes('--p1-smoke') || process.env.SU_MUSIC_TEST_SUITE==='import'
const p3Smoke=process.argv.includes('--p3-smoke')
const p4Smoke=process.argv.includes('--p4-smoke')
const p4Scale=Number(process.argv.find(value=>value.startsWith('--force-device-scale-factor='))?.split('=')[1]??1)
if(p4Smoke&&![1,1.25,1.5].includes(p4Scale))throw new Error('P4_SCALE_INVALID')
const p3RealAudio=process.argv.includes('--p3-real-audio')
const p2Smoke=process.argv.includes('--p2-smoke'),p2Live=process.argv.includes('--p2-live')
if(process.argv.includes('--p0-smoke')||(process.env.SU_MUSIC_SMOKE_ROOT&&!p1Smoke))throw new Error('USE_UNIFIED_DESKTOP_RUNNER')
const smoke = p4Smoke || p3RealAudio || p3Smoke || p2Smoke || p1Smoke
if(portableDirectory&&!smoke&&!p2Live){const data=path.join(portableDirectory,'Data');fs.mkdirSync(data,{recursive:true});app.setPath('userData',data);app.setPath('sessionData',data)}
let p2Root:string|null=null
const phase = process.argv.find(value => value.startsWith('--smoke-phase='))?.slice(14) ?? process.env.SU_MUSIC_SMOKE_PHASE ?? 'first'
if (smoke) {
  const argument = process.argv.find(value => value.startsWith('--smoke-root='))?.slice(13) ?? process.env.SU_MUSIC_SMOKE_ROOT
  if (!argument) throw new Error('SMOKE_ROOT_REQUIRED')
  const root = path.resolve(argument), allowed = path.resolve(process.cwd(), p3RealAudio?'.tmp/manual/real-audio':'.tmp/tests')
  if (!root.startsWith(allowed + path.sep)) throw new Error('SMOKE_ROOT_OUTSIDE_WORKSPACE')
  if (!fs.realpathSync(root).startsWith(fs.realpathSync(allowed) + path.sep)) throw new Error('SMOKE_ROOT_OUTSIDE_WORKSPACE')
  const data = path.join(root, 'user-data'); fs.mkdirSync(data, { recursive: true }); app.setPath('userData', data); app.setPath('sessionData', data)
}
if(p2Live){
  const value=process.argv.find(value=>value.startsWith('--p2-root='))?.slice(10);if(!value)throw new Error('P2_PROFILE_REQUIRED')
  const root=path.resolve(value),allowed=path.resolve(process.cwd(),'.tmp/manual/login');fs.mkdirSync(root,{recursive:true})
  if(!root.startsWith(allowed+path.sep)||!fs.realpathSync(root).startsWith(fs.realpathSync(allowed)+path.sep))throw new Error('P2_PROFILE_OUTSIDE_WORKSPACE')
  p2Root=root;fs.mkdirSync(path.join(root,'user-data'),{recursive:true});app.setPath('userData',path.join(root,'user-data'));app.setPath('sessionData',path.join(root,'user-data'))
}
let window: BrowserWindow | null = null
let database: MusicDatabase | null = null
let vault: CredentialVault | null = null
let log: LocalLog | null = null
let budget: GdRequestBudget | null = null
let music: MusicSourceService | null = null
let daily: DailyRecommendationService | null = null
let covers: CollectionCoverCache | null = null
let trackMetadata: TrackMetadataService | null = null
let account: AccountController | null = null
let audioCache:SongCache|null=null,mediaRegistry:MediaRegistry|null=null,playbackSources:PlaybackSources|null=null,player:PlayerController|null=null
let coverRefresh:Promise<void>|null=null,lastCoverSync:string|null=null,lastNeteaseCoverSync:string|null=null
let updater:UpdateService|null=null
let background:BackgroundPlayback|null=null
let downloads:AudioDownloadService|null=null
let neteaseSmokeContext:Parameters<typeof runP2Smoke>[5]
let expectedURL = APP_URL
const singleInstance=smoke||p2Live||app.requestSingleInstanceLock()
if(!singleInstance)app.quit()
app.on('second-instance',()=>background?.showWindow())
function requestQuit():void { background?.prepareQuit(); app.quit() }
function shutdown():void {
  background?.close()
  downloads?.close();downloads=null
  trackMetadata?.close();trackMetadata=null
  player?.close();player=null;mediaRegistry?.close();mediaRegistry=null;audioCache?.close();audioCache=null;account?.close();account=null
  log?.event('shutdown');log=null;budget?.close();budget=null;database?.close();database=null;music=null;daily=null
}
function currentState(): AppState {
  if (!database || !vault) throw new Error('APPLICATION_NOT_READY')
  const preferences = database.getPreferences(), collections = database.getCollections().map(item=>({...item,coverUrl:covers?.url(item.id)??null}))
  return {
    app: { name: 'Su Music', version: app.getVersion(), packaged: app.isPackaged, testProfile: smoke, distribution },
    preferences, effectiveTheme: preferences.theme === 'system' ? nativeTheme.shouldUseDarkColors ? 'night' : 'day' : preferences.theme,
    library: { collections, positionCount: collections.filter(row => row.kind !== 'shared').reduce((sum, row) => sum + row.positionCount, 0) },
    security: { credentialProtectionAvailable: vault.available() },
    environment: { electron: process.versions.electron, node: process.versions.node, sqlite: database.sqliteVersion(), platform: process.platform }
    ,account:account?.snapshot()
  }
}
function updateTheme(): void {
  if (!window || window.isDestroyed()) return
  player?.accountChanged()
  downloads?.accountChanged()
  syncNativeTheme()
  const state = currentState(), day = state.effectiveTheme === 'day'
  window.setBackgroundColor(day ? '#F2F0ED' : '#0B0C0E')
  if (process.platform === 'win32') window.setTitleBarOverlay({ color: day ? '#EAEAE6' : '#121316', symbolColor: day ? '#1A1A18' : '#F0F2F5', height: 42 })
  window.webContents.send(CHANNELS.changed, state)
  if(p2Root&&database)try{recordP2State(p2Root,state,database)}catch{}
  if(!smoke&&state.account?.sync.phase==='completed'&&state.account.sync.lastSuccessAt!==lastCoverSync){lastCoverSync=state.account.sync.lastSuccessAt;refreshCoverCache()}
  if(!smoke&&state.account?.netease.sync.phase==='completed'&&state.account.netease.sync.lastSuccessAt!==lastNeteaseCoverSync){lastNeteaseCoverSync=state.account.netease.sync.lastSuccessAt;refreshCoverCache()}
}
function refreshCoverCache(): void {
  if (coverRefresh || !database || !covers) return
  coverRefresh = (async () => {
    try {
      const ids = database!.getAllCollectionIds()
      for (const id of ids) {
        if (!database || !covers) return
        const had = covers.url(id)
        await covers.refresh(id)
        if (!had && covers.url(id)) updateTheme()
      }
    } finally {
      coverRefresh = null
      updateTheme()
    }
  })()
}
function syncNativeTheme(): void {
  const preference = database!.getPreferences().theme
  const source = preference === 'system' ? 'system' : preference === 'day' ? 'light' : 'dark'
  if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source
}
function playbackLibrary():PlaybackLibrary{return{local:database!.getLocalTracks(),history:database!.getHistory(),issues:database!.getIssues(),cache:audioCache!.snapshot()}}
function localId(value:unknown):string{if(typeof value!=='string'||!/^[-\w]{1,128}$/.test(value))throw new Error('INVALID_REQUEST');return value}
function registerIPC(target: BrowserWindow): void {
  const protect = (channel: string, handler: (...args: unknown[]) => unknown) => async (event: Electron.IpcMainInvokeEvent, ...args: unknown[]): Promise<Result<unknown>> => {
    if (target.isDestroyed() || target.webContents.isDestroyed()) return { ok: false, error: { code: 'IPC_SENDER_DENIED', message: '此请求无法执行。' } }
    const frame = event.senderFrame, main = target.webContents.mainFrame
    if (event.sender !== target.webContents || !frame || frame.processId !== main.processId || frame.routingId !== main.routingId || !isTrustedPage(frame.url, expectedURL)) {
      log?.event('ipc_rejected', { code: 'IPC_SENDER_DENIED', channel })
      return { ok: false, error: { code: 'IPC_SENDER_DENIED', message: '此请求无法执行。' } }
    }
    try { return { ok: true, value: await handler(...args) } }
    catch (error) {
      const code = safeCode(error)
      log?.event('error', { code, channel })
      const message = code === 'TRAY_UNAVAILABLE'
        ? '系统托盘暂不可用，窗口将保持显示，请稍后重试。'
        : code === 'INVALID_PLATFORM'
          ? '不支持的酷狗版本选项。'
          : code === 'INVALID_REQUEST'
            ? '请求参数无效。'
            : error instanceof UpdateError
              ? updateMessage(error)
              : error instanceof PlayerError
                ? playerMessage(error)
                : error instanceof SourceError
                  ? sourceMessage(error)
                  : accountMessage(error) ?? sourceMessage(error)
      return { ok: false, error: { code, message } }
    }
  }
  const force = (args: unknown[]): boolean => {
    if (args.length < 1 || args.length > 2 || args[1] !== undefined && typeof args[1] !== 'boolean') throw new Error('INVALID_REQUEST')
    return args[1] === true
  }
  const handlers = {
    [CHANNELS.download]: (...args: unknown[]) => { if (args.length) throw new Error('INVALID_REQUEST'); downloads!.accountChanged(); return downloads!.snapshot() },
    [CHANNELS.prepareDownload]: (...args: unknown[]) => { if (args.length !== 1) throw new Error('INVALID_REQUEST'); return downloads!.prepare(validateDownloadRequest(args[0])) },
    [CHANNELS.saveDownload]: (...args: unknown[]) => { if (args.length !== 1) throw new Error('INVALID_REQUEST'); const value = validateDownloadSave(args[0]); return downloads!.save(value.id, value.confirmed) },
    [CHANNELS.cancelDownload]: (...args: unknown[]) => { if (args.length !== 1) throw new Error('INVALID_REQUEST'); return downloads!.cancel(validateDownloadId(args[0])) },
    [CHANNELS.trackArtwork]: async (...args: unknown[]) => {
      if (args.length !== 1) throw new Error('INVALID_REQUEST')
      const reference = validateTrackReference(args[0]), accountKey = database!.currentAccountKey()
      const source = database!.getTrackArtworkSource(reference)
      if (!source) return null
      const url = await trackMetadata!.artwork(source)
      if (!database || database.currentAccountKey() !== accountKey || JSON.stringify(database.getTrackArtworkSource(reference)) !== JSON.stringify(source)) return null
      return { identity: createHash('sha256').update(source.identity).digest('hex'), url }
    },
    [CHANNELS.currentTrackMetadata]: async (...args: unknown[]) => {
      if (args.length !== 1) throw new Error('INVALID_REQUEST')
      const id = localId(args[0]), snapshot = player!.snapshot(), accountKey = database!.currentAccountKey()
      if (snapshot.currentId !== id || !snapshot.now) return null
      const identity = currentMetadataIdentity(snapshot), result = await trackMetadata!.current(snapshot)
      if (!database || !player || database.currentAccountKey() !== accountKey || currentMetadataIdentity(player.snapshot()) !== identity) return null
      return result
    },
    [CHANNELS.state]: (...args: unknown[]) => { if (args.length) throw new Error('INVALID_REQUEST'); return currentState() },
    [CHANNELS.preferences]: (...args: unknown[]) => {
      if (args.length !== 1) throw new Error('INVALID_REQUEST')
      const patch=validatePreferencesPatch(args[0]), previous=database!.getPreferences().backgroundPlayback
      if(patch.backgroundPlayback!==undefined)background?.setEnabled(patch.backgroundPlayback)
      try{database!.setPreferences(patch)}catch(error){background?.setEnabled(previous);throw error}
      updateTheme();log?.event('preferences_saved', { theme: database!.getPreferences().theme });return currentState()
    },
    [CHANNELS.collection]: (...args: unknown[]) => {
      if (args.length !== 1 || typeof args[0] !== 'string' || args[0].length > 128) throw new Error('INVALID_REQUEST')
      const result = database!.getCollection(args[0])
      if (result) {
        database!.markOpened(result.collection.id)
        if (covers && !covers.url(result.collection.id)) {
          void covers.refresh(result.collection.id).then(() => updateTheme())
        }
        updateTheme()
      }
      return result ? { ...result, collection: { ...result.collection, coverUrl: covers?.url(result.collection.id) ?? null } } : null
    },
    [CHANNELS.notices]: (...args: unknown[]) => { if (args.length) throw new Error('INVALID_REQUEST'); return fs.readFileSync(path.join(app.getAppPath(), 'licenses', 'THIRD_PARTY_NOTICES.md'), 'utf8') },
    [CHANNELS.importShare]: async (...args: unknown[]) => {
      if (args.length !== 2 || typeof args[0] !== 'string' || typeof args[1] !== 'string') throw new Error('INVALID_REQUEST')
      const imported = await music!.importShare(args[0], args[1]);
      if(imported)await covers!.refresh(imported.collection.id)
      updateTheme();return imported?{...imported,collection:{...imported.collection,coverUrl:covers?.url(imported.collection.id)??null}}:imported
    },
    [CHANNELS.onlineSearch]: (...args: unknown[]) => {
      if (typeof args[0] === 'object' && args[0] !== null) {
        return music!.search(validateOnlineSearchRequest(args[0]))
      }
      const refresh = force(args)
      return music!.search(validateQuery(args[0]), refresh)
    },
    [CHANNELS.matchTrack]: (...args: unknown[]) => { const refresh = force(args); return music!.match(validateTrackReference(args[0]), refresh) },
    [CHANNELS.checkResource]: (...args: unknown[]) => { const refresh = force(args); return music!.checkResource(validateCandidateId(args[0]), refresh) },
    [CHANNELS.login]: async (...args: unknown[]) => {
      if (args.length > 1) throw new Error('INVALID_REQUEST')
      await account!.startLogin(validateKugouPlatform(args[0]))
      return currentState()
    },
    [CHANNELS.cancelLogin]:(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');account!.cancelLogin();return currentState()},
    [CHANNELS.logout]:async(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');await account!.logout();return currentState()},
    [CHANNELS.sync]:(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');void account!.sync().catch(()=>{});return currentState()},
    [CHANNELS.cancelSync]:(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');account!.cancelSync();return currentState()},
    [CHANNELS.refreshKugouVip]: async (...args: unknown[]) => {
      if (args.length > 0 && args.some(v => v !== undefined)) throw new Error('INVALID_REQUEST')
      await account!.refreshKugouVip()
      return currentState()
    },
    [CHANNELS.claimDailyVip]: async (...args: unknown[]) => {
      if (args.length > 0 && args.some(v => v !== undefined)) throw new Error('INVALID_REQUEST')
      await account!.claimDailyVip()
      return currentState()
    },
    [CHANNELS.neteaseConnect]: async (...args: unknown[]) => { if (args.length !== 1 || typeof args[0] !== 'string') throw new Error('INVALID_REQUEST'); await account!.connectNetease(args[0]); return currentState() },
    [CHANNELS.startNeteaseLogin]: async (...args: unknown[]) => { if (args.length) throw new Error('INVALID_REQUEST'); await account!.startNeteaseLogin(); return currentState() },
    [CHANNELS.cancelNeteaseLogin]: (...args: unknown[]) => { if (args.length) throw new Error('INVALID_REQUEST'); account!.cancelNeteaseLogin(); return currentState() },
    [CHANNELS.refreshNeteaseVip]: async (...args: unknown[]) => { if (args.length) throw new Error('INVALID_REQUEST'); await account!.refreshNeteaseVip(); return currentState() },
    [CHANNELS.neteaseRefresh]: async (...args: unknown[]) => { if (args.length) throw new Error('INVALID_REQUEST'); await account!.refreshNetease(); return currentState() },
    [CHANNELS.neteaseCancel]: (...args: unknown[]) => { if (args.length) throw new Error('INVALID_REQUEST'); account!.cancelNeteaseSync(); return currentState() },
    [CHANNELS.neteaseLogout]: async (...args: unknown[]) => { if (args.length) throw new Error('INVALID_REQUEST'); await account!.logoutNetease(); return currentState() },
    [CHANNELS.switchAccount]: (...args: unknown[]) => { if (args.length !== 1 || (args[0] !== 'kugou' && args[0] !== 'netease')) throw new Error('INVALID_REQUEST'); account!.switchAccount(args[0]); return currentState() },
    [CHANNELS.searchHistory]: (...args: unknown[]) => { if (args.length) throw new Error('INVALID_REQUEST'); return database!.getSearchHistory() },
    [CHANNELS.addSearchHistory]: (...args: unknown[]) => { if (args.length !== 1 || typeof args[0] !== 'string') throw new Error('INVALID_REQUEST'); return database!.addSearchHistory(args[0]) },
    [CHANNELS.removeSearchHistory]: (...args: unknown[]) => { if (args.length !== 1 || typeof args[0] !== 'string') throw new Error('INVALID_REQUEST'); return database!.removeSearchHistory(args[0]) },
    [CHANNELS.clearSearchHistory]: (...args: unknown[]) => { if (args.length) throw new Error('INVALID_REQUEST'); return database!.clearSearchHistory() },
    [CHANNELS.pin]:(...args:unknown[])=>{if(args.length!==2||typeof args[0]!=='string'||args[0].length>128||typeof args[1]!=='boolean')throw new Error('INVALID_REQUEST');database!.setPinned(args[0],args[1]);updateTheme();return currentState()},
    [CHANNELS.player]:(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');return player!.snapshot()},
    [CHANNELS.playerCommand]:(...args:unknown[])=>{if(args.length!==1)throw new Error('INVALID_REQUEST');return player!.command(validatePlayerCommand(args[0]))},
    [CHANNELS.mediaEvent]:(...args:unknown[])=>{if(args.length!==1)throw new Error('INVALID_REQUEST');player!.event(validateMediaEvent(args[0]));return null},
    [CHANNELS.playbackLibrary]:(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');return playbackLibrary()},
    [CHANNELS.locateCurrentTrack]:(...args:unknown[])=>{if(args.length!==1)throw new Error('INVALID_REQUEST');return player!.locateCurrentTrack(validateTrackReference({collectionId:args[0],position:1}).collectionId)},
    [CHANNELS.importLocal]:async(...args:unknown[])=>{
      if(args.length>1)throw new Error('INVALID_REQUEST')
      const reference=args[0]===undefined?undefined:validateTrackReference(args[0]),signature=reference?database!.originalSignature(reference):null
      if(reference&&!signature)throw new PlayerError('TRACK_NOT_FOUND')
      const result=await dialog.showOpenDialog(target,{title:reference?'关联本地音频':'添加本地音乐',properties:reference?['openFile']:['openFile','multiSelections'],filters:[{name:'音频文件',extensions:['mp3','flac','wav']}]})
      if(result.canceled)return[]
      const files=result.filePaths.slice(0,100).map(filename=>registerLocalFile(database!,filename))
      if(reference&&files[0]){if(signature!==database!.originalSignature(reference))throw new PlayerError('TRACK_CHANGED');playbackSources!.linkLocal(reference,files[0].id)}
      player!.libraryChanged();return files
    },
    [CHANNELS.removeLocal]:(...args:unknown[])=>{if(args.length!==1)throw new Error('INVALID_REQUEST');database!.removeLocal(localId(args[0]));player!.libraryChanged();return playbackLibrary()},
    [CHANNELS.clearHistory]:(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');player!.clearHistory();return playbackLibrary()},
    [CHANNELS.playHistory]:(...args:unknown[])=>{if(args.length!==1)throw new Error('INVALID_REQUEST');return player!.playHistory(localId(args[0]))},
    [CHANNELS.enqueueHistory]:(...args:unknown[])=>{if(args.length!==1)throw new Error('INVALID_REQUEST');return player!.enqueueHistory(localId(args[0]))},
    [CHANNELS.chooseCache]:async(...args:unknown[])=>{
      if(args.length)throw new Error('INVALID_REQUEST')
      const result=await dialog.showOpenDialog(target,{title:'选择歌曲缓存位置',properties:['openDirectory','createDirectory'],defaultPath:audioCache!.snapshot().directory})
      if(result.canceled||!result.filePaths[0])return audioCache!.snapshot()
      try{return audioCache!.choose(result.filePaths[0])}catch{throw new PlayerError('CACHE_DIRECTORY_UNWRITABLE')}
    },
    [CHANNELS.resetCache]:(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');try{return audioCache!.reset()}catch{throw new PlayerError('CACHE_DIRECTORY_UNWRITABLE')}},
    [CHANNELS.clearCache]:(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');return audioCache!.clear(mediaRegistry!.protectedFiles())},
    [CHANNELS.setCacheLimit]:(...args:unknown[])=>{
      if(args.length!==1)throw new Error('INVALID_REQUEST')
      let limit:number
      try{limit=validateAudioCacheLimit(args[0])}catch{throw new PlayerError('INVALID_CACHE_LIMIT')}
      try{return audioCache!.setLimit(limit)}catch{throw new PlayerError('CACHE_LIMIT_SAVE_FAILED')}
    },
    [CHANNELS.checkUpdate]:(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');return updater!.check()},
    [CHANNELS.applyUpdate]:async(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');const result=await updater!.stageAndLaunch();setTimeout(requestQuit,250);return result},
    [CHANNELS.dailyRecommendations]:(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');return daily!.get()},
    [CHANNELS.refreshDailyRecommendations]:(...args:unknown[])=>{if(args.length)throw new Error('INVALID_REQUEST');return daily!.refresh()}
  }
  for (const [channel, handler] of Object.entries(handlers)) { ipcMain.removeHandler(channel); ipcMain.handle(channel, protect(channel, handler)) }
}
async function createWindow(): Promise<void> {
  syncNativeTheme()
  const state = currentState(), day = state.effectiveTheme === 'day'
  const saved = database!.getSetting<{ width: number; height: number }>('window-bounds', { width: 1280, height: 820 })
  const width = Number.isFinite(saved.width) ? Math.max(960, Math.min(2560, saved.width)) : 1280
  const height = Number.isFinite(saved.height) ? Math.max(640, Math.min(1600, saved.height)) : 820
  const target = new BrowserWindow({
    width, height, minWidth: 960, minHeight: 640, show: false, title: p2Live?'Su Music · P2 账号验证':'Su Music', autoHideMenuBar: true,
    backgroundColor: day ? '#F2F0ED' : '#0B0C0E', titleBarStyle: 'hidden',
    titleBarOverlay: { color: day ? '#EAEAE6' : '#121316', symbolColor: day ? '#1A1A18' : '#F0F2F5', height: 42 },
    icon: path.join(app.getAppPath(), 'build', 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, '../preload/index.cjs'), sandbox: true, nodeIntegration: false, contextIsolation: true,
      webSecurity: true, allowRunningInsecureContent: false, spellcheck: false, backgroundThrottling: false,autoplayPolicy:'no-user-gesture-required' }
  })
  window = target
  const development = !app.isPackaged && Boolean(process.env.ELECTRON_RENDERER_URL)
  expectedURL = development ? DEVELOPMENT_URL : APP_URL
  if (development && !isTrustedPage(process.env.ELECTRON_RENDERER_URL!, DEVELOPMENT_URL)) throw new Error('DEVELOPMENT_ORIGIN_DENIED')
  registerIPC(target)
  target.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  target.webContents.on('will-navigate', (event, url) => { if (!isTrustedPage(url, expectedURL)) event.preventDefault() })
  target.on('close', event => { const bounds = target.getBounds(); database?.setSetting('window-bounds', { width: bounds.width, height: bounds.height });background?.handleClose(event) })
  target.on('query-session-end',()=>background?.prepareQuit())
  target.on('session-end',shutdown)
  target.on('closed', () => { window = null })
  if (development) await target.loadURL(expectedURL)
  else await target.loadURL(APP_URL)
  if (smoke) {
    target.showInactive()
    try { if(p4Smoke)await runP4Smoke(target,database!,player!,phase,p4Scale);else if(p3RealAudio)await runRealAudio(target,database!,player!,audioCache!,mediaRegistry!);else if(p3Smoke)await runP3Smoke(target,database!,player!,audioCache!,mediaRegistry!,phase,background!);else if(p2Smoke)await runP2Smoke(target,database!,account!,vault!,phase,neteaseSmokeContext);else if (p1Smoke) await runP1Smoke(target,database!,phase); background?.prepareQuit();target.close() }
    catch (error) { console.error(JSON.stringify({ smokePassed: false, code: safeCode(error) })); app.exit(1) }
  } else target.show()
}
app.whenReady().then(async () => {
  if(!singleInstance)return
  updater=new UpdateService({currentVersion:app.getVersion(),distribution,userData:app.getPath('userData'),executable:process.execPath,portableExecutable,fetcher:(input,init)=>fetch(input,init)})
  log = new LocalLog(path.join(app.getPath('userData'), 'logs'))
  database = new MusicDatabase(path.join(app.getPath('userData'), 'library.sqlite'))
  budget = new GdRequestBudget(path.join(p3RealAudio?normalUserData:app.getPath('userData'), 'gd-budget.sqlite'))
  const smokeRoot=path.dirname(app.getPath('userData'))
  const liveFetch=p4Smoke?p4MockFetch(smokeRoot):p3RealAudio?realAudioFetch():fetch
  const http = p4Smoke?p4MockHttp(smokeRoot):p3Smoke?p3MockHttp(smokeRoot):p1Smoke ? p1MockHttp(smokeRoot) : p2Smoke ? new PublicHttpClient(async input => { const result=metadataSmokeResponse(new URL(String(input)));if(!result)throw new Error('ACCOUNT_SMOKE_EXTERNAL_REQUEST');return result }) : new PublicHttpClient(liveFetch)
  const adapter=new GdNeteaseAdapter(database,budget,http)
  music = new MusicSourceService(database, adapter, new KugouShareImporter(http), http)
  daily = new DailyRecommendationService(database)
  audioCache=new SongCache(database,app.getPath('userData'))
  mediaRegistry=new MediaRegistry(p3Smoke?p3MockAudio(path.dirname(app.getPath('userData'))):liveFetch,audioCache)
  playbackSources=new PlaybackSources(database,music,adapter,audioCache)
  player=new PlayerController(database,playbackSources,mediaRegistry,value=>{downloads?.accountChanged();background?.refreshMenu(value);if(window&&!window.isDestroyed())window.webContents.send(CHANNELS.playerChanged,value)})
  downloads=new AudioDownloadService({
    player:()=>player!.snapshot(),account:()=>database!.currentAccountKey()+'|kg:'+(account?.kugouUid()??'')+':'+(account?.kugouPlatform()??'')+'|ne:'+(account?.neteaseUid()??''),adapter,cache:audioCache,http:new PublicHttpClient(p3Smoke?p3MockAudio(smokeRoot):liveFetch),
    sources:playbackSources,kugouSnapshot:()=>player!.currentKugouSnapshot(),neteaseSnapshot:()=>player!.currentNeteaseSnapshot(),
    choosePath:async(filename,format)=>{
      if(p4Smoke){const directory=path.join(smokeRoot,'downloads');fs.mkdirSync(directory,{recursive:true});return path.join(directory,filename)}
      const result=await dialog.showSaveDialog(window!,{title:'保存歌曲',defaultPath:path.join(app.getPath('downloads'),filename),filters:[{name:format+' 音频',extensions:[format.toLowerCase()]}],properties:['showOverwriteConfirmation']})
      return result.canceled?null:result.filePath??null
    },
    changed:value=>{if(window&&!window.isDestroyed())window.webContents.send(CHANNELS.downloadChanged,value)}
  })
  downloads.setLocalResolver(id=>{
    const local=database!.getLocal(id);if(!local||local.missing)throw new PlayerError('LOCAL_FILE_MISSING')
    return{kind:'file',filename:local.filename,size:local.size,mtime:local.mtime}
  })
  background=new BackgroundPlayback({
    window:()=>window,player:()=>player?.snapshot()??null,
    createTray:()=>{const icon=nativeImage.createFromPath(path.join(app.getAppPath(),'build','icon.ico'));if(icon.isEmpty())throw new Error('TRAY_UNAVAILABLE');return new Tray(icon)},
    createMenu:items=>Menu.buildFromTemplate(items),command:action=>{player?.command({type:'control',action})},quit:requestQuit,
    error:error=>{log?.event('error',{code:safeCode(error)});dialog.showErrorBox('播放未能完成',playerMessage(error))}
  })
  database.onCatalogChanged(changes=>player?.catalogChanged(changes))
  if(p3Smoke)seedP3Smoke(database,phase)
  if(p4Smoke)seedP4Smoke(database,smokeRoot,phase)
  if(p3RealAudio)seedRealControl(database)
  const sanitizeCover = (maximum: number) => (input: Buffer): Buffer => {
    const image=nativeImage.createFromBuffer(input),size=image.getSize()
    if(image.isEmpty()||size.width<=0||size.height<=0||size.width>4096||size.height>4096)throw new Error('COVER_INVALID')
    const scale = Math.min(1, maximum / size.width, maximum / size.height)
    return image.resize({width:Math.max(1,Math.round(size.width*scale)),height:Math.max(1,Math.round(size.height*scale)),quality:'good'}).toJPEG(85)
  }
  covers = new CollectionCoverCache(database,path.join(app.getPath('userData'),'covers'),sanitizeCover(500),http)
  trackMetadata = new TrackMetadataService(database,adapter,path.join(app.getPath('userData'),'track-artwork'),sanitizeCover(800),http)
  const protectionAvailable = await safeStorage.isAsyncEncryptionAvailable()
  const credentialCodec:EncryptionCodec = {
    available: () => protectionAvailable,
    encrypt: value => safeStorage.encryptStringAsync(value),
    decrypt: async value => { const decoded = await safeStorage.decryptStringAsync(value); return { value: decoded.result, reencrypt: decoded.shouldReEncrypt } }
  }
  vault = new CredentialVault(path.join(app.getPath('userData'), 'private'), credentialCodec)
  const neteaseVault = new CredentialVault(path.join(app.getPath('userData'), 'private'), credentialCodec, 'netease-credentials.bin')
  account=new AccountController(database,vault,p4Smoke?new P4Transport(smokeRoot):p2Smoke?new P2SmokeTransport(smokeRoot):new KugouHttpTransport(),updateTheme,p2Smoke?{firstPollMs:30,pollMs:100}:undefined,adapter)
  account.setDiagnosticLogger(event=>log?.event('source_fallback',event))
  playbackSources.setDiagnosticLogger(event=>log?.event('source_fallback',event))
  const neteaseTransport=p2Smoke?new NeteaseSmokeTransport():new NeteaseHttpTransport()
  account.setNeteaseServices(neteaseVault,neteaseTransport)
  if(neteaseTransport instanceof NeteaseSmokeTransport)neteaseSmokeContext={vault:neteaseVault,transport:neteaseTransport}
  const neteaseResolver={hasSession:()=>account!.hasNeteaseSession(),uid:()=>account!.neteaseUid(),search:(query:string,page:number,pageSize:number,signal?:AbortSignal)=>account!.searchNetease(query,page,pageSize,signal),resolve:(meta:{songId:string;catalogDurationMs:number|null},level:import('../shared/audio-quality.ts').NeteaseLevel,signal?:AbortSignal)=>account!.resolveNeteaseSong(meta,level,signal)}
  music.setNeteaseResolver(neteaseResolver);playbackSources.setNeteaseResolver(neteaseResolver)
  music.setKugouSessionChecker(()=>({active:account!.hasKugouSession(),platform:account!.kugouPlatform()}))
  playbackSources.setKugouResolver({
    hasSession:()=>account!.hasKugouSession(),
    platform:()=>account!.kugouPlatform(),
    resolve:(meta,param,signal)=>account!.resolveKugouAudio(meta,param,signal)
  })
  trackMetadata.setKugouSnapshotProvider(()=>player!.currentKugouSnapshot())
  trackMetadata.setNeteaseSnapshotProvider(()=>player!.currentNeteaseSnapshot())
  if(p2Live)database.setPreferences({currentPage:'settings'})
  log.event('startup', { schemaVersion: database.schemaVersion(), protectionAvailable })
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  const rendererRoot = path.resolve(__dirname, '../renderer')
  protocol.handle('su-music', async request => {
    if(request.url.startsWith('su-music://media/'))return mediaRegistry!.respond(request)
    if (request.method !== 'GET') return new Response('Forbidden', { status: 403 })
    const imageRequest=/^su-music:\/\/app\/cover\/([a-f0-9]{64})\.jpg$/.exec(request.url)
    if(imageRequest){const bytes=covers?.read(imageRequest[1]!);return bytes?new Response(new Uint8Array(bytes),{headers:{'Content-Type':'image/jpeg','X-Content-Type-Options':'nosniff','Cache-Control':'private, max-age=86400'}}):new Response('Not found',{status:404})}
    const artworkRequest=/^su-music:\/\/app\/artwork\/([a-f0-9]{64})\.jpg$/.exec(request.url)
    if(artworkRequest){const bytes=trackMetadata?.readArtwork(artworkRequest[1]!);return bytes?new Response(new Uint8Array(bytes),{headers:{'Content-Type':'image/jpeg','X-Content-Type-Options':'nosniff','Cache-Control':'private, max-age=86400'}}):new Response('Not found',{status:404})}
    const file = assetPath(rendererRoot, request.url)
    if (!file) return new Response('Forbidden', { status: 403 })
    try {
      const real = fs.realpathSync(file), root = fs.realpathSync(rendererRoot)
      if (!real.startsWith(root + path.sep) || !fs.statSync(real).isFile()) return new Response('Forbidden', { status: 403 })
      const response = await net.fetch(pathToFileURL(real).href), headers = new Headers(response.headers)
      headers.set('Content-Security-Policy', PRODUCTION_CSP); headers.set('X-Content-Type-Options', 'nosniff'); headers.set('Cache-Control', 'no-store')
      return new Response(response.body, { status: response.status, headers })
    } catch { return new Response('Not found', { status: 404 }) }
  })
  nativeTheme.on('updated', updateTheme)
  try{background.setEnabled(database.getPreferences().backgroundPlayback)}catch{if(!smoke)dialog.showErrorBox('系统托盘暂不可用','窗口将保持显示，请在设置中重试开启后台播放。')}
  await createWindow()
  if(!smoke)void account.restore()
  if(!smoke&&!p2Live)refreshCoverCache()
  app.on('activate', () => { if (!window) void createWindow();else background?.showWindow() })
}).catch(error => {
  const code = safeCode(error)
  log?.event('error', { code })
  if (smoke) console.error(JSON.stringify({ smokePassed: false, code }))
  else dialog.showErrorBox('Su Music 暂时无法启动', '本地资料未能读取。请重新启动应用，或查看验证报告。\n错误编号：' + code)
  app.exit(1)
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('before-quit',()=>background?.prepareQuit())
app.on('will-quit',shutdown)
