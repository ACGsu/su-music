import {SourceError,sourceMessage} from '../music/errors.ts'
export class PlayerError extends Error {readonly code:string;readonly review:boolean;constructor(code:string,review=false){super(code);this.code=code;this.review=review}}
const messages:Record<string,string>={
  TRACK_CHANGED:'收藏资料已更新，请重新选择这首歌。',TRACK_NOT_FOUND:'这首歌已不在当前曲库中。',
  NEEDS_VERSION:'这首歌需要先选择版本。',NO_ORIGINAL:'原版暂不可用，可选择其他版本或关联本地文件。',
  LOCAL_FILE_MISSING:'本地文件缺失或已改变，请重新关联。',LOCAL_AUDIO_INVALID:'请选择有效的 MP3、FLAC 或 WAV 文件。',
  MEDIA_ADDRESS_EXPIRED:'播放资源已失效。',MEDIA_NETWORK_ERROR:'音频读取中断。',MEDIA_UNAVAILABLE:'播放资源暂不可用。',
  MEDIA_NOT_AUDIO:'音源返回的内容无法播放。',MEDIA_RANGE_INVALID:'音频范围读取失败。',LOCAL_FILE_CHANGED:'本地文件缺失或已改变，请重新关联。',
  MEDIA_DECODE_ERROR:'这个音频暂时无法解码。',MEDIA_PLAY_BLOCKED:'播放未能开始，请点击播放重试。',MEDIA_STALLED:'音频长时间没有继续加载。',
  MEDIA_DURATION_MISMATCH:'资源时长与所选版本不一致，请对照版本。',QUEUE_LIMIT:'队列最多保留 20,000 个曲目位置。',
  CACHE_DIRECTORY_INVALID:'缓存目录无法使用，请选择其他位置。',CACHE_DIRECTORY_UNWRITABLE:'缓存目录暂不可写，请选择其他位置。',
  INVALID_CACHE_LIMIT:'缓存容量须为 512–20480 MB 的整数。',CACHE_LIMIT_SAVE_FAILED:'缓存容量未能保存，请重试。',
  INVALID_AUDIO_QUALITY:'请选择支持的音质。',LOCAL_QUALITY_FIXED:'本地文件使用原始音质，无法切换。',
  DOWNLOAD_BUSY:'已有下载任务，请完成或取消后重试。',DOWNLOAD_NOT_READY:'下载资源尚未就绪，请重试。',
  DOWNLOAD_CONFIRMATION_REQUIRED:'所选音质不可用，请确认实际音质后保存。',DOWNLOAD_TOO_LARGE:'单曲音频超过 512 MB，无法保存。',
  DOWNLOAD_INCOMPLETE:'音频未完整下载，请重试。',DOWNLOAD_FORMAT_CHANGED:'资源格式或音质已变化，请重新准备下载。',
  DOWNLOAD_WRITE_FAILED:'文件未能保存，请检查保存位置和可用空间。',
  DOWNLOAD_EXTENSION_INVALID:'请使用与实际音频格式一致的文件扩展名。'
}
export function playerMessage(error:unknown):string{
  if(error instanceof SourceError)return sourceMessage(error)
  const code=error instanceof Error?error.message:''
  return messages[code]??'播放未能完成，可重试或选择其他版本。'
}
