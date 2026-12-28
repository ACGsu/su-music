# Su Music 0.6.2 设计与实施计划：网易云官方扫码登录与三源动态优先级

> **状态**：实施完成（2026-12-27）：首次实施的真实协议探针、全量检查、隔离回退、发行回归与包审计通过；人工核验后的 VIP 领取按钮修正已接入，本次更新包按用户要求交由人工继续验收。真实私密读取按用户确认跳过并保留未覆盖说明。
> **目标版本**：`0.6.2`（发行目录 `release/0.6.2/`，保留 `release/0.6.1/` 及更早版本）
> **参考原理**：[nya-owo/cloudy](https://github.com/nya-owo/cloudy) / `cloudy-netease` 架构思路；**协议实现采用公开网易云客户端接口规范独立编写，不复制 `cloudy-netease` 的 AGPL-3.0 源码**。

---

## 一、已锁定产品决策

| # | 决策项 | 锁定结论 |
| --- | --- | --- |
| 1 | 网易云账号模型 | 保留单一网易云槽位，**同时支持「官方扫码登录」与「公开 UID 只读连接」**；扫码会话优先，退出官方登录保留本地曲库与历史。 |
| 2 | 跨库自动回退匹配 | **严格同录音匹配**（标题/歌手/版本标签一致且时长差 ≤ 2 秒）；命中仅缓存用于自动解析，**绝不覆盖 `chosen_by_user=1`**，无匹配则直接进入下一优先级。 |
| 3 | 回退触发条件 | 仅在**无地址、无版权、仅试听片段（VIP 限制）、格式不支持/流失败、超时/5xx、登录失效或风控**时回退下一音源；完整但低音质音轨直接播放并提示音质回退；**用户取消或过期请求立即终止，不回退**。 |
| 4 | 官方会话使用范围 | 扫码登录、`eapi` 直连音源、VIP 状态查询、**带 Cookie 的歌单同步**（支持私密歌单、零 GD 额度）及 **官方 `cloudsearch` 搜索**（零 GD 额度）。 |
| 5 | 搜索/平台与分享规则 | 全局搜索与版本对照跟随当前曲库（网易云曲库优先网易云官方，酷狗曲库优先酷狗）；优先规则对已登录酷狗概念版/标准版均生效（保留标准版 VIP 提示）；分享歌单按其原来源平台决定首选。 |
| 6 | 凭据、缓存与下载 | 独立加密文件 `netease-credentials.bin`（不动酷狗 `credentials.bin`）；缓存身份独立为 `netease:<songId>`（退出登录后完整缓存仍可离线播）；下载固定打开面板时的音源快照，**禁止静默跨源回退**。 |
| 7 | UI 与发布范围 | 账号中心与侧栏展示网易云官方 VIP 状态（沿用酷狗昼夜配色风格）；升级至 `0.6.2` 并打包到 `release/0.6.2/`，按 [TESTING.md](TESTING.md) 执行单元/类型/构建、桌面发行回归与包审计，不改动历史 release 目录。 |

---

## 二、协议设计与状态机边界

### 2.1 网易云官方协议模块（新建 `src/main/account/netease-protocol.ts`）

基于 Node 内置 `node:crypto`，零新增第三方依赖，不嵌入本地 Express/代理服务。统一锁定请求方式与加密通道（在**阶段 1 真实协议探针**中逐项实测确认载荷细节与响应字段）：

| 能力 | 锁定路径与通道 | 载荷与响应要点 |
| --- | --- | --- |
| 生成扫码 Key | `POST https://interface3.music.163.com/eapi/login/qrcode/unikey`（探针核对 `type=1`） | 签名路径 `/api/login/qrcode/unikey`；返回 `unikey`，使用项目已有 `src/vendor/qrcode/` 本地生成二维码（零外链图片）。 |
| 轮询扫码状态 | `POST https://interface3.music.163.com/eapi/login/qrcode/client/login` | 签名路径 `/api/login/qrcode/client/login`；参数 `{ key, type: 1 }`；状态码：`800` 过期 / `801` 待扫 / `802` 待确认 / `803` 成功并从 `Set-Cookie` 提取 `MUSIC_U`（及 `__csrf` / `os` / `deviceId`）。 |
| 身份校验 | `POST https://interface3.music.163.com/eapi/nuser/account/get` | 签名路径 `/api/nuser/account/get`；校验 UID（1–18 位纯数字）与昵称，`code === 301` 或无 `account.id` 置 `session_invalid`。 |
| VIP 状态 | `POST https://interface3.music.163.com/eapi/music-vip-membership/front/vip/info` | 签名路径 `/api/music-vip-membership/front/vip/info`；只读解析黑胶 VIP / 有效期等非敏感摘要，缓存至 `app_settings`（`netease-vip-status:<uid>`）。 |
| 直连播放 URL | `POST https://interface3.music.163.com/eapi/song/enhance/player/url/v1` | 签名路径 `/api/song/enhance/player/url/v1`；`eapi`（`AES-128-ECB`, key `e82ckenh8dichen8`, `MD5("nobody"+path+"use"+json+"md5forencrypt")`, `params=<UPPERCASE_HEX>`）；参数 `{ ids: JSON.stringify([Number(songId)]), level, encodeType: 'flac' }`（`level` 映射见 §3.4）。 |
| 歌单目录与曲目 | `POST /eapi/user/playlist` + `/eapi/v6/playlist/detail` + `/eapi/v3/song/detail` | 携带 `MUSIC_U`，支持私密歌单、我喜欢的音乐与 >1000 首分批补全；单次响应上限 32 MiB，零 GD 额度。 |
| 官方搜索 | `POST https://interface3.music.163.com/eapi/cloudsearch/pc` | 参数 `{ s, type: 1, limit, offset }`；零 GD 额度，供全局搜索、版本匹配及跨源严格匹配复用。 |

> [!IMPORTANT]
> **阶段 1 前置真实验证**：若 `interface3` 对扫码接口要求 `weapi` 或特定设备头（`os`/`appver`/`channel`），必须在阶段 1 探针中实测锁定唯一实现后再进入阶段 2，不在生产代码保留未验证的双协议猜测分支。

**合规与安全红线**：
- 绝不向 GD（`music-api.gdstudio.xyz`）发送任何网易云或酷狗凭据/Cookie。
- 绝不向渲染器 DTO 或日志暴露 `MUSIC_U`、原始 Cookie、签名密钥、`kugouHash` 或原始音频直链。
- 不绕过 VIP/付费限制或风控验证码；遇风控/无权限/试听直接进入合法的下一优先级音源或提示用户。
- `checkedPublicUrl`（`src/main/music/http.ts`）补充放行 `interface.music.163.com`、`interface3.music.163.com`（强制 HTTPS、禁内网地址、禁重定向逃逸）。
- 请求队列：仿照 `KugouHttpTransport` 为网易云官方请求设置双通道串行优先级队列（`highQueue`: 播放/扫码/VIP/身份；`normalQueue`: 歌单同步），最小间隔 + 单次超时。

### 2.2 扫码与账号状态机边界（`AccountController`）

使用递增 `neteaseGeneration` 代际令牌与独立 `AbortController` 防御并发竞态：

- **取消扫码**：`generation++`、`abort()`、清二维码、停止轮询；状态回到此前安全态（已有官方会话则保留，有 UID 连接则保持 UID 只读态，否则 `cancelled`）。
- **连续刷新二维码**：先使旧代际失效并中止旧轮询，再创建新 `unikey`；旧轮询的响应或错误一律丢弃。
- **退出 / 取消后迟到的 `803`**：在写入 `neteaseVault` 前后双检 `generation === this.neteaseGeneration && !this.stopped`，不匹配则直接丢弃，**绝不恢复已退出会话**。
- **扫码账号与原公开 UID 不同**：在 `identity` 校验通过前**不修改**当前连接与 `active-account-key`；通过后按 `ne:<newUid>` 隔离切换并原子写入 `neteaseVault`，原 UID 的本地曲库保留在其自身 `ne:<oldUid>` 分区下，不混合、不删除。
- **官方会话失效 (`301`)**：置 `phase = 'session_invalid'`、`account = null`、清除内存 Cookie，保留已有曲库与缓存；UI 提示重新扫码。

### 2.3 授权范围与防删歌单保护（`replaceNeteaseLibrary`）

现有 `src/main/database.ts:555-558` 的 `replaceNeteaseLibrary` 会删除新目录中缺失的旧歌单；`src/main/account/controller.ts:908-921` 在单歌单失败且无缓存时会写入空列表 `[]`。必须增加明确同步模式：

- **`syncScope: 'authenticated'`**：仅当本次官方目录完整校验通过且 `directoryVerified === true` 时，才按新目录差异删除旧歌单。
- **`syncScope: 'public_uid'`（公开 UID 或授权缩小回退）**：**只做 upsert（新增/更新可见歌单），绝不删除本地已有但本次不可见的歌单**（保护私密歌单）。
- **单歌单曲目获取失败**：若有旧缓存则保留缓存；若无旧缓存，**跳过替换该歌单曲目（保留数据库中现有曲目）** 并记录警告，禁止用空列表 `[]` 覆盖旧数据。
- **官方同步失败后的回退策略**：默认仅保留上次成功曲库并提示重试，**不自动降级到 UID 同步触发删除**；用户如明确切换为公开 UID 模式刷新，则走 `public_uid` 只增改模式。

### 2.4 独立加密存储

- `CredentialVault`（`src/main/vault.ts`）构造函数新增可选文件名参数（默认 `'credentials.bin'`，完全兼容酷狗）。
- 主进程新增第二实例：`neteaseVault = new CredentialVault(userDataDir, codec, 'netease-credentials.bin')`。
- SQLite schema 保持 **v8** 不变。

---

## 三、候选模型、优先级、失败矩阵与缓存

### 3.1 搜索、版本对照与候选数据模型（闭合选版链路）

**关键取舍（兼容且不破坏 `0.6.1`）**：
- **网易云曲目（官方 `cloudsearch` 与 GD 搜索共用同一网易云数字 `trackId`）**：继续沿用现有 `CandidateId = { providerId: 'gd', sourceId: 'netease', trackId }` 标识歌曲录音本身，**不引入破坏性的 `providerId: 'netease_official'`**！`OnlineSearchResult` 增加可选来源标注字段 `searchOrigin?: 'netease_official' | 'gd' | 'kugou'`（仅展示用）。
  - 好处：现有 `validateCandidateId`、选版命令 `choose`（`chosen_by_user=1`）、`checkResource`、`p3_bindings`、`findPlaybackPosition` 及 `0.6.1` 回滚全部无缝兼容；播放时再按 §3.2 优先走网易云官方 `eapi`。
- **酷狗曲目（搜索 / 版本对照）**：维持现有不透明 `kgs_<16hex>` ID（渲染器绝不接触原始 `hash`）。
  - `VersionPanel` / `match()` 跟随当前曲库：
    - 网易云曲库：`match()` 优先走官方 `cloudsearch`（失败且未取消时回退 GD），候选仍为标准网易云 `CandidateId`，支持试听（`once`）、记住选版（`remember`）、资源检查（按 §3.6 路由）、历史重播。
    - 酷狗曲库：版本面板优先展示酷狗 `song_search_v2` 候选（不透明 `kgs_<16hex>`）；
      - **试听**：通过 `play` `{ kind: 'kugou_search', id }`；
      - **记住选版**：新增受限命令 `{ type: 'choose_kugou', reference: TrackReference, id: string /* kgs_<16hex> */, persistence: 'once' | 'remember' }`（在 `validatePlayerCommand()` 中严格校验 `id` 格式，绝不接受原始 `hash`）。当 `persistence === 'remember'` 时，主进程通过 `getKugouSearchRecord(id)` 解析并在 `p3_bindings`（`slot: 'alternative'`，`chosen_by_user: 1`）写入**自包含**绑定 JSON（不依赖会过期的搜索记录）：
        ```json
        {
          "target": { "kind": "kugou_search", "id": "kgs_..." },
          "kugouSnapshot": { "kind": "kugou", "hash": "...", "albumId": "...", "albumAudioId": "...", "catalogDurationMs": 203000, "platform": "concept" },
          "display": { "title": "...", "artist": "...", "album": "...", "durationMs": 203000 }
        }
        ```
        渲染器仅读取 `display` 字段，`presentTrack()` 与 `PlaybackSources.resolve()` 的手动绑定分支直接消费 `binding.kugouSnapshot`（搜索缓存过期或重启后仍有效）；`0.6.1` 的 `validatePlaybackTarget` 已接受 `kugou_search`，但不会读取 `binding.kugouSnapshot`，阶段 4 将实测 `0.6.1` 打开含该绑定数据库时不崩溃。
      - **资源检查**：仅针对网易云 `CandidateId`，酷狗项提示以实际播放校验为准。
  - 若当前曲库主源搜索失败且未取消，自动兜底到 GD 搜索并在结果上标注实际 `searchOrigin`。

### 3.2 统一音源解析顺序（`PlaybackSources.resolve()`）

**核心原则：历史快照优先于曲库动态优先级！**

1. **历史重播入口（存在 `historySnapshot`）**：
   - **优先直接解析历史保存的实际快照**（`InternalNeteaseSnapshot` / `InternalKugouSnapshot` / 历史 `candidate` / 历史 `localId`），**不按原曲所属平台重排，也不读取歌单最新绑定**。
   - 若该快照播放失败且允许回退，则以**快照记录的录音元数据（标题/歌手/专辑/时长）**为匹配基准按顺序尝试其他源。
2. **常规曲目入口**：
   1. 一次性试听覆盖（`override`）
   2. 本地文件绑定（`local`）
   3. 手动选版（`chosen_by_user = 1`）— 若是网易云候选，播放时仍遵循「已扫码则网易云官方优先 → GD 兜底」（若酷狗已登录且需要跨源，按 §3.2 严格匹配逻辑仅作为不可播时的回退）
   4. **自动多源解析链**（按曲目所属 `provider` 决定首选；分享歌单按其原 `provider`）：
      - **网易云曲库 / 网易云分享歌单**（`provider === 'netease'`）：
        1. 网易云官方缓存 `netease:<songId>`（离线可播）→ 已扫码登录则调用 `eapi` 直链
        2. 酷狗缓存 `kugou:<hash>`（通过持久化映射/跨源匹配缓存）→ 已登录酷狗则调用 `/v5/url`
        3. GD 音乐台兜底（复用现有 `chosen_by_user=0` / `gd:netease:<songId>`）
      - **酷狗曲库 / 酷狗分享歌单**（`provider === 'kugou'`）：
        1. 酷狗缓存 `kugou:<hash>`（离线可播）→ 已登录酷狗则调用 `/v5/url`
        2. 网易云官方缓存 `netease:<matchedSongId>`（通过已有绑定/持久化映射/严格匹配）→ 已扫码登录网易云则调用 `eapi` 直链
        3. GD 音乐台兜底（复用现有 `chosen_by_user=0` 或 `music.match()`）

> [!NOTE]
> 自动跨源命中写入独立 `cross-match` 映射（**不写 `p3_bindings`**）。常规 TTL（如 7 天）到期后，**只要对应的 `netease:<songId>` 或 `kugou:<hash>` 完整音频缓存文件仍存在，就不清理该条映射（或通过旁车缓存索引反查）**，确保离线时仍能命中已有完整缓存。

### 3.3 失败、降级、跨源回退与取消矩阵

整条播放解析链建立统一的绝对截止时间 **`deadline = now + 25_000`（25 秒）**：排队等待、跨源匹配、各源 URL 解析共享同一剩余时间预算，**禁止在解析链内触发 GD 的 5 分钟自动 `429` 睡眠等待**。用户主动取消或 `epoch !== this.generation` 必须**立即终止，绝不继续回退**。

| 错误 / 状态 | 同源降级 | 跨源回退 | 终止 / 重置 |
| --- | --- | --- | --- |
| `CANCELLED` / 过期 epoch | 否 | 否 | **立即终止** |
| `SESSION_INVALID` (`301` / `20018`) | 否 | 是（置该账号 `session_invalid`） | 不重试当前源 |
| `RISK_BLOCKED` (`20028` / 风控校验) | 否 | 是 | 不重试当前源 |
| `NO_PERMISSION` / `url: null` / 无版权灰歌 | 否 | 是 | `fatalForTrack: true` |
| `TRIAL_ONLY`（`freeTrialInfo != null` 或 `dur<=65s && catalog>90s`） | 否 | 是 | `fatalForTrack: true` |
| `ENCRYPTED_OR_UNSUPPORTED`（非 `mp3\|flac\|wav`） | 否 | 是 | `fatalForTrack: true` |
| **完整但低音质**（如选 `999` 返回完整 `128` MP3） | 否 | **否** | 直接播放并提示音质回退 |
| 单档音质不可用（非上述致命错） | 是（同源下一档） | 同源全部失败后回退 | 按音质计划去重 |
| `TIMEOUT` / `5xx` / 网络错误 | 否 | 是（计入总时限） | 单源最多 1 次，不无限重试 |
| `429` 限流 | 否 | **网易云/酷狗官方**直接回退下一源；**GD**若尚有剩余备选源则回退，否则仅当 `retryAt <= deadline` 时等待，超出直接停止并提示手动重试 | 遵循各自预算与 25s 总截止时间 |
| `STREAM_ERROR` / 解码错误 / 时长校验异常 | 是（先失效旧缓存） | 单源最多刷新直链 **1 次**，再失败则跨源 | 防死循环标记 `skipNetease` / `skipKugou` |

- **短期恢复计数 vs 单队列项累计恢复预算**：
  - `skipNetease` / `skipKugou` 与**单队列项累计恢复预算**（单源最多 2 次、单队列项跨源合计最多 4 次）：仅在 `begin()`（切歌/手动播放）、`retry`、用户切换音质时重置；**绝不**因进入 `playing`、暂停、进度事件或元数据更新被清零，防止 `playing → error → 刷新 → playing` 抖动流无限刷新同源。
  - 短期单次尝试状态仅用于当前一次解析/流建立，不突破累计预算上限。

### 3.4 音质映射（`src/shared/audio-quality.ts`）

新增 `neteaseQualityPlan(requested: AudioQuality)`：
- `128` → `['standard']`
- `192` / `320` → `['exhigh', 'higher', 'standard']`（按实际返回码率归档为 `320`/`192`/`128`）
- `740` → `['lossless', 'exhigh', 'standard']`
- `999` → `['hires', 'lossless', 'exhigh', 'standard']`（普通 FLAC 恒标 `740`，仅实际 Hi-Res 标 `999`）

### 3.5 缓存、元数据失效与下载固定快照

- **`SongCache`（`src/main/player/cache.ts`）**：
  - 将 `entries()` 身份校验正则从 `/^(?:gd:netease:[1-9]\d{0,17}|kugou:[a-f0-9]{32})$/` 扩展为 `/^(?:gd:netease:[1-9]\d{0,17}|netease:[1-9]\d{0,17}|kugou:[a-f0-9]{32})$/`。
  - 容量统计（`snapshot()`）、淘汰（`prune()`）、失效（`invalidate()`）、清理（`clear()`）与重启读取全部自动覆盖 `netease:<songId>`。
- **跨歌单定位（`src/main/database.ts`）**：
  - `findPlaybackPosition()` / `originalPlaybackKey()` 识别 `netease:<songId>` 对应 `collection_tracks.hash === 'ne:<songId>'`。
- **元数据按实际曲目身份失效（`src/shared/metadata.ts` + `src/main/music/metadata.ts`）**：
  - `currentMetadataIdentity(player)` 新增 `now.sourceKind` 与非敏感实际来源键 `now.sourceIdentityKey`（如 `kg:1` / `ne:186016` / `gd:186016`，酷狗绝不暴露 `hash`，改为使用 `player.now.sourceRevision` 或不透明短摘要），确保跨源切换（例如酷狗 → 网易云、网易云 → 酷狗）**必然触发元数据失效与重拉**，避免显示上一音源的歌词或封面。
  - `TrackMetadataService` 新增 `neteaseSnapshotProvider()`，与 `kugouSnapshotProvider()` 并列：
    - `sourceKind === 'kugou'` → 使用 `kugouSnapshot` 走 `krcs.kugou.com` 与酷狗封面；
    - `sourceKind === 'netease'` → **直接使用 `neteaseSnapshot.songId`** 走 `music.163.com/api/song/lyric` 与网易云封面（不被旧绑定带偏）；
    - `sourceKind === 'gd'` → 维持现有 GD/网易云候选链路。
- **历史快照结构与持久化（`src/main/database.ts` + `src/main/player/controller.ts`）**：
  - 定义 `InternalNeteaseSnapshot`：
    ```ts
    export interface InternalNeteaseSnapshot {
      kind: 'netease'
      songId: string // 1–18 位纯数字
      title: string
      artist: string | null
      album: string | null
      version: string | null
      catalogDurationMs: number | null
      level: 'standard' | 'higher' | 'exhigh' | 'lossless' | 'hires' | null
    }
    ```
  - `parseInternalNeteaseSnapshot()` 严格校验字段类型与 `songId` 格式；
  - `addHistory()` 支持保存 `_neteaseSnapshot` 与 `_kugouSnapshot`（缺省时保留同条记录原有内部快照，避免进度刷新覆盖丢失）；
  - `getInternalHistoryEntry()` 同时还原并校验 `kugouSnapshot` 与 `neteaseSnapshot`；
  - `stripHistoryEntry()` 必须**同时剥离 `_kugouSnapshot` 与 `_neteaseSnapshot`**，绝不泄漏到渲染器公共历史 DTO；
  - `SavedSession` 增加 `currentNetease`、`queueNetease`（与现有 `currentKugou` / `queueKugou` 对称），确保重启与原歌单删除后仍能按实际快照重播。
- **下载固定快照（`src/main/player/download.ts`）**：
  - `AudioDownloadService` 新增 `netease` 分支，固定打开面板时的 `InternalNeteaseSnapshot`，调用 `sources.resolveNeteaseStream()`；失败直接报错，**禁止静默跨源回退到酷狗或 GD**。

### 3.6 `checkResource` 实际音源路由与缓存隔离

现有 `src/main/music/service.ts:105` 的 `checkResource()` 固定调用 GD，会导致官方已登录时误判可用性并污染缓存。改造要求：
- **路由规则**：已扫码登录网易云时，`checkResource()` 优先探测网易云官方 `/eapi/song/enhance/player/url/v1`（`Range: bytes=0-65535` + 头部校验 + `freeTrialInfo`/无版权判定）；未扫码或需回退检查时再走 GD。
- **来源标注**：`ResourceCheck` 增加可选展示字段 `checkedSource?: 'netease_official' | 'gd'`。
- **缓存键隔离**：按 `(source, authScope)` 隔离缓存（如 `resource_check:ne:auth:<uid>:<trackId>` vs `resource_check:gd:<trackId>`），确保 GD 的不可用/匿名结果绝不误判或覆盖已登录官方账号的检查结果，退出登录后立即失效对授权态缓存键的读取。

---

## 四、文件改动清单

### 4.1 共享类型与安全边界
- `src/shared/account.ts`：扩展 `NeteaseAccountState`（`authMode: 'qr' | 'uid' | 'none'`、`phase`、`hasStoredSession`、`qrImage`、`qrDeadline`、`qrPolling`、`qrChecks`、`vip`）。
- `src/shared/playback.ts`：`PlaybackNow` 扩展 `sourceKind?: 'netease' | 'kugou' | 'gd' | 'local'` 与安全字段 `sourceIdentityKey?: string`（不含 `hash`/Cookie/URL）；`PlayerCommand` 新增受限命令 `choose_kugou`（仅接受 `kgs_<16hex>`）。
- `src/shared/metadata.ts`：`currentMetadataIdentity()` 纳入 `sourceKind` 与 `sourceIdentityKey`。
- `src/shared/music.ts`：`OnlineSearchResult` 增加可选 `searchOrigin?: 'netease_official' | 'gd' | 'kugou'`；`ResourceCheck` 增加可选 `checkedSource?: 'netease_official' | 'gd'`；保持 `CandidateId` 结构兼容。
- `src/shared/audio-quality.ts`：增加 `neteaseQualityPlan()`。
- `src/shared/contracts.ts`：新增受限 IPC 通道 `startNeteaseLogin`、`cancelNeteaseLogin`、`refreshNeteaseVip`。
- `src/preload/index.ts` & `src/main/desktop-security.ts`：同步暴露上述 3 个方法并补充负向参数校验断言；维持 `contextIsolation=true`、`sandbox=true`、`nodeIntegration=false`。
- `src/main/logging.ts`：补充网易云官方安全错误码至 allowlist。

### 4.2 主进程核心
- `src/main/vault.ts`：构造函数支持可选文件名（默认 `'credentials.bin'`）。
- `src/main/account/netease-protocol.ts`（**新增**）：`eapi` 加解密、扫码、身份、VIP、直链 URL、歌单、`cloudsearch`、优先级队列与错误解析。
- `src/main/account/controller.ts`：双保险代际令牌状态机、接入 `neteaseVault`、`syncScope` 防删私密歌单、VIP 查询。
- `src/main/database.ts`：`replaceNeteaseLibrary` 支持 `syncScope: 'authenticated' | 'public_uid'`；`findPlaybackPosition` / `originalPlaybackKey` 识别 `netease:<songId>`；持久化/保留跨源缓存映射；定义 `InternalNeteaseSnapshot`，更新 `addHistory()` / `getInternalHistoryEntry()` / `stripHistoryEntry()`（同时剥离 `_kugouSnapshot` 与 `_neteaseSnapshot`）；`p3_bindings` 与 `presentTrack()` 支持自包含酷狗选版绑定（`kugouSnapshot` + `display`）。
- `src/main/music/http.ts`：放行 `interface.music.163.com`、`interface3.music.163.com`。
- `src/main/music/cross-match.ts`（**新增**）：严格同录音跨源匹配（复用 `compareCandidate()`，零 GD 预算，持久化与缓存生命期联动）。
- `src/main/music/service.ts`：全局搜索与 `match()` 跟随当前曲库，主源失败时兜底 GD，标注 `searchOrigin`；`checkResource()` 按登录状态路由官方/GD 并按 `(source, authScope)` 隔离缓存键。
- `src/main/music/metadata.ts`：注入 `neteaseSnapshotProvider()`，按实际音源快照拉取歌词与封面。
- `src/main/player/cache.ts`：`entries()` 正则与全链路支持 `netease:<songId>`。
- `src/main/player/source.ts`：实现 `resolveNeteaseStream()`、历史快照优先、`choose_kugou` 自包含绑定解析与 §3.2 三源动态优先级。
- `src/main/player/controller.ts`：管理 `currentNetease` / `queueNetease` 会话快照、失败矩阵、统一 25s 绝对截止时间（禁止 GD 5 分钟自动等待）、累计恢复预算（不被 `playing` 清零）与 `skipNetease`/`skipKugou` 重置规则。
- `src/main/player/download.ts`：新增 `netease` 固定快照下载，禁静默跨源回退。
- `src/main/index.ts`：实例化 `neteaseVault` / `neteaseTransport`，绑定 IPC、下载与元数据快照提供器。

### 4.3 渲染器 UI、文档与版本
- `src/renderer/components/AccountPanel.vue`：网易云卡片增加「扫码登录」入口（保留「公开 UID 只读连接」）、二维码/状态/VIP 卡与退出按钮。
- `src/renderer/App.vue`：侧栏网易云 VIP 徽章（复用酷狗昼夜配色）；设置页动态展示生效在线音源（`网易云官方` / `酷狗概念版` / `GD 音乐台`）与当前曲库优先级说明。
- `src/renderer/components/SourceSearch.vue`、`VersionPanel.vue`、`PlayerBar.vue`：显示实际来源标签（`网易云官方` / `酷狗概念版` / `GD 音乐台 · 网易云` / `本地文件`），不暴露敏感标识。
- `package.json`（`0.6.2`）、`README.md`、`docs/AGENT.md`、`docs/KNOWN_LIMITATIONS.md`。

---

## 五、分阶段实施与验证计划

1. **阶段 1 — 协议实现、前置真实探针与离线单测**
   - 实现 `src/main/account/netease-protocol.ts`、`src/main/vault.ts` 多文件支持与 `neteaseQualityPlan()`。
   - **前置真实协议验证（隔离目录 `.tmp/manual/netease-probe/`，不碰真实 `%APPDATA%\Su Music\`）**：锁定扫码（`unikey` / `801/802/803`）、`identity`、VIP、`eapi` 播放 URL、`freeTrialInfo` 判定与私密歌单只读读取。
   - 编写并跑通本机 `tests/netease-official.test.ts`（含代际取消、迟到 `803`、异 UID 切换）。
2. **阶段 2 — 账号控制、防删保护、缓存/元数据与三源播放链**
   - 实施 `AccountController`、`database.ts`（`syncScope` + 定位）、`cache.ts`（`netease:<songId>`）、`cross-match.ts`、`service.ts`、`metadata.ts`、`source.ts`、`controller.ts`、`download.ts` 与 `index.ts`。
   - 编写并跑通本机 `tests/priority-routing.test.ts`：
     - 网易云曲库 + 酷狗已登录：`netease → kugou → gd` 全链路与试听跳过；
     - 酷狗曲库 + 网易云已登录：`kugou → netease → gd` 全链路与严格同录音匹配；
     - 历史快照优先（酷狗曲目回退网易云后重播仍先走网易云快照）；
     - 数据库重开 + 原歌单删除后历史重播仍解析实际 `InternalNeteaseSnapshot` / `InternalKugouSnapshot`，且公共历史 DTO 已剥离 `_neteaseSnapshot` / `_kugouSnapshot`；
     - `choose_kugou` 记住选版在搜索缓存过期与重启后仍播放所选版本，且渲染器无 `hash`；
     - 授权缩小（`public_uid`）不删私密歌单、单歌单失败不写 `[]`；
     - `netease:<songId>` 缓存退出登录后离线可播、容量统计/清理/重开有效、跨源 TTL 到期仍命中已有完整缓存；
     - 跨源切换触发 `currentMetadataIdentity()` 变更；
     - `playing → error → 刷新 → playing` 抖动流不突破单队列项累计恢复预算，能自动回退下一音源；
     - 统一 25s 绝对截止时间（含排队/跨源匹配/URL 解析），GD `429` 不再触发 5 分钟自动等待；
     - `checkResource()` 按登录状态路由官方/GD，缓存键隔离不相互污染；
     - 完整低音质不跨源回退、取消立即终止；
     - 下载固定快照禁静默跨源回退；
     - IPC 负向安全校验（`desktop-security.ts`，含 `choose_kugou` 参数校验）。
3. **阶段 3 — UI、设置与文档**
   - 更新前端组件、`package.json` (`0.6.2`)、`README.md`、`docs/AGENT.md`、`docs/KNOWN_LIMITATIONS.md`。
4. **阶段 4 — 完整构建、回滚实测与发行验收**
   - 执行 `node scripts/check.mjs`（全量单元测试 + main/vue 类型 + 构建）。
   - **回滚兼容性实测（隔离目录）**：用 `0.6.2` 写入包含 `netease` 历史快照、会话与缓存的数据后，使用 `release/0.6.1/win-unpacked/Su Music.exe` 启动读取，确认不崩溃、酷狗会话与旧 `p3_bindings` 可用。
   - 执行 `node scripts/package.mjs` 输出到 `release/0.6.2/`（保留 `release/0.6.1/`）。
   - 按 [TESTING.md](TESTING.md) 执行 `node scripts/test.mjs --desktop --packaged`，再执行 `node scripts/audit-package.mjs --smoke`。
   - 交付 `release/0.6.2/` 供人工核验（未授权前不自行提交 Git、不推送、不发 Release）。

---

## 六、已知风险与回滚说明

- **协议风控与变动风险**：网易云官方 `eapi` 参数或设备头策略可能随官方客户端更新调整；保留公开 UID 模式（只增改）与 GD 兜底，官方失败严格隔离不影响本地曲库。
- **跨源匹配覆盖率**：严格同录音匹配（时长差 ≤ 2s + 标题/歌手/版本一致）优先避免播错歌；Live、翻唱或跨平台命名差异较大的曲目安全回退 GD。
- **回滚兼容性边界**：保持 SQLite schema v8、不改酷狗 `credentials.bin` 及复用标准网易云 `CandidateId`；已通过 `0.6.2` 写入 → `0.6.1` 读取的两组隔离实测。旧版可恢复酷狗会话并保留新增资料，不能使用新增网易云官方会话／来源功能。

---

## 七、首次实施与验收记录（2026-12-27）

| 范围 | 最终结果 |
| --- | --- |
| 独立官方协议与账号 | 真实扫码观察到 `801 → 802 → 803`，身份、VIP 查询、6 项歌单目录、31 首普通歌单曲目和完整播放 URL 解析通过。补充公开探针取得 65,536 字节 MP3 音频头（128 kbps），正确拒绝明确的试听标记。 |
| 核心与安全检查 | `node scripts/check.mjs`：223 项测试全部通过，main／Vue 类型检查与构建通过；覆盖三源顺序、历史快照、下载固定来源、累计恢复、账号隔离、取消竞态及受限 IPC。 |
| 实际桌面界面 | 最终发行程序完成 10 次启动，导入／安全、账号、播放和 100%／125%／150% 布局通过。实际点击网易云扫码／取消、酷狗领取与两种选版按钮；Windows 加密、昼夜 VIP、所选版本解码和跨进程恢复通过。 |
| 0.6.1 回退 | 最终 0.6.2 写入两组隔离合成资料后，0.6.1 启动读取成功；酷狗加密会话、旧绑定、新增自包含绑定、网易云历史与私密合成资料保留，完整缓存与独立网易云凭据未变，历史 EXE／ASAR 哈希未变。 |
| 发行与审计 | `release/0.6.2/` 已生成 NSIS、Portable 与目录版；`node scripts/audit-package.mjs --smoke` 通过，核对同一 ASAR 的完整回归、构建与文档一致性、私人测试资料排除，并生成两个 EXE 的 `.sha256`。 |

本机证据分别保存在 `.tmp/checks/report.json`、`.tmp/manual/netease-probe/`、`.tmp/tests/latest-packaged.json`、`.tmp/tests/latest-netease-rollback.json` 和 `.tmp/audit/package.json`，均不提交 Git。当前账号没有私密歌单，用户已明确确认本轮跳过真实私密读取；固定样本与桌面合成资料验证不代替真实私密歌单实测。公开音频头验证也不代表全部曲目的自然整曲播放。

**酷狗概念版 VIP 徽章修复**：原侧栏先判断“今日待领”，可将已经生效的权益误显示为 `VIP 待领`；刷新又可能根据权益开始日期覆盖本机已确认的领取结果。0.6.2 优先显示有效 `VIP`，按北京时间当日保留确认回执（含刷新／重启），确认领取而权益尚未核实时显示 `VIP 已领`。升级后在账号与设置中刷新 VIP 状态即可，无需删除数据库或音频缓存。

**人工核验后的按钮修正**：VIP 权益已生效或领取已确认时，领取按钮统一显示「已领取VIP」，保留原主按钮样式，仅通过禁用透明度变暗并禁用点击，点击处理也拦截重复领取，同时隐藏此前的领取结果待确认提示。本次按用户要求直接重新打包，由人工继续验收；首次实施的桌面报告不作为本次更新包的回归证据。
