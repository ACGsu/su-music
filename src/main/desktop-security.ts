import type { BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

// The import suite owns the common bridge/protocol checks for all desktop tests.
export async function verifyDesktopSecurity(window: BrowserWindow, root: string): Promise<void> {
  const evaluate = <T>(code: string): Promise<T> => window.webContents.executeJavaScript(code, true) as Promise<T>
  const bridge = await evaluate<{ node: boolean; methods: string[]; frozen: boolean }>('({node:typeof window.require!=="undefined"||typeof window.process!=="undefined",methods:Object.keys(window.suMusic),frozen:Object.isFrozen(window.suMusic)})')
  assert.equal(bridge.node, false); assert.equal(bridge.frozen, true)
  assert.deepEqual(bridge.methods.sort(), [
    'getCollection','getNotices','getState','onStateChanged','setPreferences','importShare','searchOnline',
    'matchTrack','checkResource','startLogin','cancelLogin','logout','syncAccount','cancelSync','refreshKugouVip','claimDailyVip',
    'connectNetease','refreshNetease','cancelNeteaseSync','logoutNetease','switchAccount',
    'startNeteaseLogin','cancelNeteaseLogin','refreshNeteaseVip',
    'getSearchHistory','addSearchHistory','removeSearchHistory','clearSearchHistory',
    'setPinned','getPlayer','playerCommand','reportMediaEvent','getPlaybackLibrary','locateCurrentTrack','getTrackArtwork','getCurrentTrackMetadata','getDailyRecommendations','refreshDailyRecommendations','importLocal','removeLocal',
    'clearHistory','playHistory','enqueueHistory','chooseCacheDirectory','resetCacheDirectory','clearAudioCache','setAudioCacheLimit','getDownload','prepareDownload','saveDownload','cancelDownload','onDownloadChanged','checkUpdate','applyUpdate','onPlayerChanged'
  ].sort())
  for (const command of [
    'window.suMusic.setPreferences({filename:"C:/outside-workspace",token:"synthetic"})',
    'window.suMusic.startNeteaseLogin({url:"https://127.0.0.1/private"})',
    'window.suMusic.cancelNeteaseLogin({token:"extra"})',
    'window.suMusic.refreshNeteaseVip({cookie:"extra"})',
    'window.suMusic.playerCommand({type:"choose_kugou",reference:{collectionId:"one",position:1},id:"0123456789abcdef0123456789abcdef",persistence:"remember"})',
    'window.suMusic.searchOnline({query:"x",source:"invalid"})',
    'window.suMusic.matchTrack({collectionId:"one",position:1,token:"extra"})',
    'window.suMusic.checkResource({providerId:"gd",sourceId:"kugou",trackId:"100"})',
    'window.suMusic.playerCommand({type:"play",target:{kind:"file",filename:"C:/private"}})',
    'window.suMusic.locateCurrentTrack({collectionId:"one",filename:"C:/private"})',
    'window.suMusic.getTrackArtwork({collectionId:"one",position:1,url:"https://127.0.0.1/private"})',
    'window.suMusic.getTrackArtwork({collectionId:"one",position:0})',
    'window.suMusic.getCurrentTrackMetadata({currentId:"one",url:"https://127.0.0.1/private"})',
    'window.suMusic.getCurrentTrackMetadata("../private")',
    'window.suMusic.setAudioCacheLimit(511*1024*1024)',
    'window.suMusic.setAudioCacheLimit(21*1024*1024*1024)'
    ,'window.suMusic.prepareDownload({currentId:"one",quality:320,url:"https://127.0.0.1/private"})'
    ,'window.suMusic.saveDownload({id:"one",confirmed:true,filename:"C:/private"})'
    ,'window.suMusic.cancelDownload("../private")'
    ,'window.suMusic.playerCommand({type:"quality",currentId:"one",quality:500})'
    ,'window.suMusic.startLogin("invalid")'
    ,'window.suMusic.startLogin({platform:"concept",token:"x"})'
    ,'window.suMusic.refreshKugouVip({url:"https://127.0.0.1/private"})'
    ,'window.suMusic.claimDailyVip({url:"https://127.0.0.1/private"})'
  ]) assert.equal((await evaluate<{ok: boolean}>(command)).ok, false)
  const marker = path.join(root, 'outside-renderer-marker.txt')
  fs.writeFileSync(marker, 'synthetic-private-file')
  assert.equal(await evaluate<boolean>('fetch('+JSON.stringify(pathToFileURL(marker).href)+').then(()=>false).catch(()=>true)'), true)
  assert.equal(await evaluate<boolean>('fetch("su-music://app/..%2f..%2foutside-renderer-marker.txt").then(response=>!response.ok).catch(()=>true)'), true)
}
