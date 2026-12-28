# Su Music 后续开发说明

本文是后续 agent 的项目入口。开始修改前阅读本文、[README.md](../README.md) 和相关源码；需求与约束以当前实现和用户最新指令为准。更新功能时同步维护本文及面向用户的说明。下文代码路径和命令均以项目根目录为基准。

## 当前基线

- 0.6.2：网易云官方扫码与公开 UID 双模式；独立 `private/netease-credentials.bin`，默认酷狗文件保持不变。官方 `eapi` 协议独立实现，无新增依赖、无本地代理。账号代际取消、加密完成后提交校验及 SQLite 账号事务防止迟到登录与 UID 混合；公开 UID 同步仅 upsert，单歌单失败保留已有曲目，官方同步前后验证身份。
- 三源解析随曲目原平台，历史实际快照优先；严格跨源匹配不写手动绑定。`netease:<songId>` 完整缓存离线可用，映射生命期与完整文件联动；下载固定音源。解析共享 25 秒截止时间，流恢复按单源／队列项累计预算限制，正常暂停不会清零，错误态继续按手动重试处理。
- 全局搜索与版本对照跟随当前曲库；`choose_kugou` 只收不透明 ID，在主进程保存自包含绑定。元数据使用实际音源身份；官方资源检查按账号授权隔离缓存。VIP 侧栏先显示生效权益，领取确认按北京时间当日保留。已生效权益或确认领取时，按钮显示「已领取VIP」，保留原 `button primary` 样式，仅通过禁用透明度变暗，点击处理同时拦截重复请求，并隐藏此前 `ambiguous` 阶段的领取结果待确认提示。旧版不自动将扫码资料当作公开 UID 同步；新增快照和绑定功能在 0.6.1 不可用，回滚需要隔离实测。


- 0.6.1：接入酷狗双平台账号原曲 `hash` 直连音频播放、缓存、下载与公开 LRC 歌词（Option A，保留 SQLite schema v8 与既有 `p3_bindings`）：
  - **酷狗直连 `/v5/url`：** 通过 `buildKugouRequest('song_url', ...)` 请求 `GET gateway.kugou.com/v5/url`（`x-router: trackercdn.kugou.com`、`pid=2`、`pidversion=3001`、`cmd=26`、`behavior=play`、会话自有平台 `appid`/`salt`、`key = md5(hash + salt + appid + mid + userid)`）；`kugouAudioHost` 仅放行窄白名单酷狗音频 CDN 并强制升级为 HTTPS。`kugouQualityPlan()` 将 `128→[128]`、`192/320→[320,128]`、`740/999→[740/flac,320,128]`（明文 FLAC 恒为 `740`，绝不使用 `999`）。`parseKugouSongUrl()` 对 `20018`/`20028`/`fail_process`（字符串或数组 `pkg`/`buy`）/非 `mp3|flac|wav`/`free_part=1`/短试听（`<=65s` 且目录时长 `>90s`）标记 `fatalForTrack: true` 立即终止降级重试；正常时长差（如 `203s` vs `223s`）允许播放。`KugouHttpTransport` 使用双通道串行优先级队列（`highQueue`: `song_url`/`vip_info`/`youth_day_vip`/`qr_key`/`qr_check`/`identity`；`normalQueue`: `directory`/`tracks`），保持 650ms 最小请求间隔。
  - **共享解析与严格优先级：** `PlaybackSources`（`src/main/player/source.ts`）统一供播放与下载复用 `resolveKugouStream()`（缓存优先、离线可读、12s 超时、不占 GD 预算、不写 `p3_bindings`）。播放顺序：`override` > `local` > 手动 `chosen_by_user=1` > 酷狗缓存／`/v5/url` > GD 回退（复用既有 `chosen_by_user=0` 绑定）。播放器与下载分别持有内部 `kugouSnapshot`（不暴露 `kugouHash`/原始 URL/凭据到渲染器，`PlaybackNow` 仅增加安全字段 `sourceKind`、`downloadable`、`catalogDurationMs`），并将快照写入主进程会话与历史记录（公共历史 DTO 剥离 `_kugouSnapshot`）。`PlayerController` 针对酷狗放宽目录时长比较并保留试听／资源时长异常校验与有界恢复（重试酷狗 1 次后 `skipKugou=true` 回退 GD）。下载任务固定快照，禁止酷狗失败时静默跨源回退 GD；`PlayerBar.vue` 下载按钮按 `downloadable` 启用。
  - **按音源匹配歌词：** 酷狗直连播放时使用原始封面（不受旧自动 GD 绑定影响）并经公开 `https://krcs.kugou.com`（无凭据、不占 GD 预算）拉取 `fmt=lrc` 原文歌词（按时长匹配最接近候选，当前版本不含译文，经 `parseKugouLyrics()` 解析并缓存于 `kugou-lyrics`）；GD 播放维持网易云歌词链路。
  - **兼容边界：** 保留 SQLite schema v8 与既有 `p3_bindings`；新增内部历史/会话字段被旧版 `0.6.0-rc.2` 读取的兼容性需另行核验。

- 0.6.0-rc.2：新增 Endfield 混合范式「主页」（侧栏 `01`，新用户默认启动页 `home`，老用户沿用既有 `currentPage`），首屏展示中性色宽体双轨字标 **SU MUSIC**、45° 切角装饰与日推入口（无日推预览），下部保留「曲库总览」（待处理使用黄块墨线警示）与「常用置顶歌单」（无最近播放）。新增本地纯 TS 复刻 Embeat 思路的多路召回日推引擎（`src/main/music/daily.ts`，4 路召回 + 同曲去重 + 单歌手上限 2 首 + 来源标签），按 `(account_key, YYYY-MM-DD)` 存 `app_settings`（schema 仍为 8），每日 30 首并支持「换一批」；新增极简日推列表视图（封面、歌名、歌手、推荐标签、播放/暂停、下一首）与受限 `play_references` 批量入队命令，零额外外部请求与 GD 预算消耗。

- 0.5.2-rc.2：歌曲下载、音质选择、搜索下一首和队列文字优化归属本版本；0.5.1-rc.2 保留原提交 `113139f` 的暂停续播修复。用户已人工核验新增功能，发行版本号和文件名同步更正。
- 搜索结果只显示播放与下一首播放，三角加号 SVG 统一用于下一首操作；队列标题和副信息各一行省略并提供完整提示。新增 `AudioQuality`（128/192/320/740/999）与 `defaultPlaybackQuality` 偏好，初始 320；播放栏按队列项保存本次会话的音质选择，重载保留进度、暂停意图和同一历史记录。地址按请求音质缓存，完整音频按实际音质匹配；所选→320→128 去重有限尝试，流恢复继续下一档。
- 新增受限 `getDownload/prepareDownload/saveDownload/cancelDownload` 和独立 `onDownloadChanged`；主进程固定实际候选／本地快照，下载先识别格式和音质，降级须在界面确认后打开原生保存对话框。优先复制完整同音质缓存，否则流式写入独立 `.part`，完整字节和头部核验后原子落盘；单任务、单音质、单曲 512 MB。缓存文件准备期间 pin，切歌不改任务，账号切换或退出取消任务。本地文件仅另存原格式。schema 仍为 8。

- 0.5.1-rc.2：修复歌曲长时间暂停后恢复播放无法继续、只能从头播放的问题。歌曲实际进入 `playing` 后重置流恢复尝试次数；暂停态收到流错误时静默释放失效资源并保留 `paused` 状态与原进度；未缓存远程流暂停超时（默认 10 分钟）或出错/重试恢复同曲目时保留 `positionMs` 并通过 `seekToMs` 续播，接近曲尾或切歌时正常归零；`AudioBridge` 在存在目标进度时先完成定位再起播。

- 0.5.0-rc.2 同版本界面补充：移除大封面下的 MUSIC／CACHE 状态文字；侧栏置顶歌单名一行省略并提供完整名称提示，将原左侧方框改为名称右侧的亮黄色圆点。用户人工核验已通过；回归使用统一入口与本版本实际发行程序，包审计核对最新程序哈希和测试时间。

- 0.5.0-rc.2：歌单曲名／歌手分别一行省略，加入可见区域按需加载的小封面；28px 回顶／定位按钮放在已有右侧留白，默认虚化，靠近 20px 热区或键盘聚焦时显现。主内容实际扣除侧面板宽度，保留滚动条，热区不截获点击。
- 新增受限 `getTrackArtwork`／`getCurrentTrackMetadata`：主进程按原始资料或实际候选 ID 获取图片与网易云逐行歌词。同曲请求合并、最多 3 个并发任务、当前曲目优先；歌词独立于进度广播，处理多时间标签、offset、乱序与译文对齐，缺译文保留原文。
- `NowPlaying` 隐藏主导航并释放宽度；展开纯文字队列时隐藏大封面，保留歌词。手动歌词滚动暂停跟随，切歌、拖动进度或点击跟随入口恢复居中；退出恢复原浏览位置。左下角和播放页共用当前元数据，旧响应按账号、队列项及实际版本失效。
- 歌单封面按显示版本、播放器按实际版本获取；试听不改歌单封面。图片／歌词沿用 settings 与 source cache，不参与原始签名、匹配、绑定或音频缓存身份，schema 仍为 8。歌曲图片独立上限 256 MB、按最近访问清理；歌词成功缓存复用，失败短期缓存。实际候选快照随播放会话保存以恢复展示，重启不自动播放。

- 0.4.3-rc.2：移除歌单左侧悬停播放按钮，右侧按当前曲目与播放意图切换暂停／继续；新增歌单常驻回顶、跨歌单当前曲目定位和队列打开时居中。定位使用实际音源／本地身份，来源歌单保留实际重复位置，其他歌单取首个同版本位置，筛选隐藏时先清空。
- 新增受限 `locateCurrentTrack` 只读接口和 `setAudioCacheLimit` 容量接口；全局 ↑／↓ 每次调整 5%，输入、弹窗和组合键避让，连续音量请求合并保存最新值。缓存容量 512 MB–20 GB，默认 2 GB，存于 `audio-cache-limit-bytes`，无数据库迁移；缩容、下载完成及资源释放触发清理，旧目录保留。

- 0.4.2-rc.2：新增默认关闭的 `backgroundPlayback` 布尔偏好和 Windows 托盘，菜单控制复用播放器命令，关闭／更新／系统会话结束统一清理；新增受限 `enqueueHistory` 接口，历史实际版本随队列 JSON 保存并在启动时恢复，无数据库迁移。
- 搜索组件接收带递增编号的关键词请求；离开搜索页清空本次状态、卸载使旧响应失效，分页使用已提交关键词，重复关键词可再次提交。搜索历史继续持久化。账号状态点及滑条填充使用强调黄，网格歌单名一行、专辑名两行省略。

- 自用 Windows x64 音乐播放器，Electron + Vue + TypeScript，当前版本 `0.6.2`，SQLite 迁移版本 **8**。
- 支持酷狗双平台扫码登录（标准版 `1005`／概念版 `3116`，共用单一酷狗槽位与 `kg:<userid>` 曲库隔离，支持概念版 VIP 状态查询与手动领取每日 VIP）和网易云公开 UID 连接，提供统一账号中心与单账号视图切换；新增在线网易云音源分页搜索、搜索历史浮层、歌单即时本地过滤以及行内内嵌操作面板。
- V0 按当前酷狗账号核心范围接受；P0–P4 已在当前 Windows 11 x64 环境收尾。用户已人工接受正式程序的登录同步、界面、播放、版本选择、本地文件与缓存目录。
- 清理前有 81 项测试、编译版／交付版／隔离安装版共 18 次桌面回归、441 次布局检查，以及独立 NSIS 安装和卸载证据。历史报告、临时资料和 V0 验证器按用户要求删除，不要依赖旧报告作为脚本输入。
- 2026-11-15 优化歌单导入与界面布局：移除了设置页中的歌曲列表密度项；歌单详情中将“置顶该歌单”按钮移动至右上操作区，歌单内搜索筛选移至与“播放歌单”同一水平线；歌单导入全面支持网易云歌单链接（移动端/网页端/短链），直接绑定 GD/网易云候选 ID 实现即时播放并受控缓存封面。
- 2026-11-16 优化网易云歌单同步：支持超过 1000 首超大歌单通过官方详情接口分批增量拉取；支持单歌单错误隔离与柔性曲目数校验（遇下架或失效歌曲不中断全局同步，以实际曲目入库并提示差异）。100 项单元测试全数通过。
- 用户最新要求：发行目录按 `package.json` 的版本号命名，当前为 `release/0.6.2/`；`release/0.6.0-rc.2/`、`release/0.5.2-rc.2/` 与 `release/0.5.1-rc.2/` 保留。目录中同时保存 NSIS 安装包、Portable EXE、`win-unpacked/Su Music.exe` 和说明。同一版本重新打包更新该目录；版本升级创建新版本目录，已有版本保留。
- 使用说明已合并至 `README.md`，源码与发行包都保留这一份说明；功能和版本变化时同步更新。
- Git 交付源码、必要工具脚本、构建配置、许可及说明；按用户要求，`tests/` 内的测试、固定样本及回归／诊断脚本仅保存在本机，不提交 Git。依赖、缓存、编译与发行产物属于本机生成内容。
- 开发说明与已知限制集中在 `docs/`，第三方声明与许可原文集中在 `licenses/`；根目录 `README.md` 提供入口。源码、应用内许可读取和发行包使用相同的文档路径，更新生成或打包脚本时不要恢复旧的根目录文档。

- P0–P4 开发测试已按功能归并。日常入口为 `scripts/test.mjs`，执行计划与发行审计共用 `scripts/test-plan.mjs`；覆盖归属见 [TESTING.md](TESTING.md)。不要恢复阶段入口或按阶段重复跑相同断言。

## 产品约束

1. **统一账号中心与单账号视图。** 酷狗与网易云各保留一个账号配置，曲库采用单账号视图；侧栏可快速切换账号，切换时停止旧账号播放并清空队列，隔离播放历史、本地绑定与歌单置顶，公开分享歌单在两边保持共享展示。
2. **酷狗双平台账号与网易云扫码／公开 UID，歌单只读同步。** 酷狗支持标准版（`standard`，`appid=1005`／`clientver=20489`）与概念版（`concept`，`appid=3116`／`clientver=11440`）真实扫码、手机确认、会话恢复及默认／自建／收藏歌单读取。两者共用单一酷狗槽位与 `kg:<userid>` 曲库，跨平台扫码采用原子切换（新会话 `identity` 校验并写入 vault 前保留旧登录）；概念版 `/v3/get_my_info` 使用概念版专属 RSA 公钥（`publicLiteRasKey`，对应源码 `CONCEPT_PUBLIC_KEY`），`Set-Cookie` 更新的 `dfid`/`t1` 通过串行队列持久化到 `app_settings`（`kugou-device`）与 `vault.save()`，无数据库迁移（schema 仍为 **8**）。网易云扫码会话仅在主进程使用并独立加密保存 Cookie；公开模式只需 1–18 位纯数字 UID，不保存凭据。首次连接自动同步，之后仅用户手动点击刷新；歌单分类为默认（我喜欢的音乐）、自建和收藏。未知分类显式提示，不用标题、位置或私人账号硬编码分类。
3. 同步先完整读取并核对目录、分页、曲目数和身份，再事务替换。网易云单次响应上限 32 MiB，支持断点续传缓存（`netease_playlist:<id>:<updateTime>:<trackCount>`）。失败、取消、会话失效、退出登录均保留上次成功的本机曲库。不要新增云端歌单编辑或收藏增删请求。**例外说明（酷狗每日 VIP 手动领取）：** 歌单同步本身保持严格只读；`claimDailyVip`（`POST /youth/v1/recharge/receive_vip_listen_song`）是独立的用户主动触发福利操作（绝不静默或自动执行，单次点击最多发送 1 次 POST，无自动重试，`vipJob` 互斥防重入），遇 `20028` 或 `ssa-code` 立即中止；`131001` 需结合脱敏 `error_msg` 并重查 `vip_info` 判定结果。官方 `get_union_vip?busi_type=concept` 必须使用当前会话自身平台的 `appid`（跨 `appid` 如 `1005`→`3116` 会返回 `20017`），并解析 `data.busi_vip[]`（顶层 `data.is_vip` 可能为 `0`）；仅将非敏感 VIP 摘要缓存至 `app_settings`（`kugou-vip-status:<userid>`）。
4. 网易云歌曲直接绑定原曲 ID 创建 GD/网易云播放绑定，无需按标题重新搜索；同步时保留用户手动选择的其他版本、本地文件和重复位置。
5. 分享导入独立展示，支持酷狗分享与网易云歌单链接，相同全局标识可关联账号歌单。歌曲始终按**歌单与位置**保存；同曲、同 hash 的重复位置不得全局去重。网易云导入歌曲直接绑定 GD/网易云候选 ID，保证开箱即播。
6. 播放优先级：相同录音与版本 → 完整稳定播放 → 用户所选音质，默认 320 kbps；所选不可用时回退 320、128。找不到原版时提供替代选择、本地关联或明确的不可用状态。不能把搜索、元数据匹配、地址非空、局部资源读取或仅下载完整当成自然完整播放通过。
7. 末尾 `.mp3`／`.flac`／`.wav` 等扩展名由 `track-name.ts` 整理。保留原始文件名、hash、raw_json 和曲名内部标点／版本标签，不把文件后缀带入显示与音源搜索。
8. 标题、歌手、版本标签一致且时长差不超过 2 秒的候选自动尝试播放；多候选优先同专辑，再按最接近时长和稳定 ID 选择。资料不足或版本冲突才需人工对照。
9. 已匹配或已选定的歌曲行右侧显示“播放／暂停”和“下一首播放”，当前曲目通过 control 暂停／继续保留媒体、进度和队列；其他行提供版本对照。点击歌曲行直接在行下方展开内嵌操作区域（一次仅展开一行，再次点击或 Space 键折叠/展开；双击或 Enter 播放）。内嵌操作包含更换版本、恢复原版和本地关联。
10. “选定并播放”保存本机选择，歌单显示所选标题、歌手、专辑、时长与版本；“仅试听”仅改变本次播放。原收藏记录保留，同步、hash／元数据更新、重排和重启不得覆盖选择。重复位置独立对应，不把选择转给另一首歌。历史和正在播放显示实际版本。播放队列与曲目时长在程序关闭后持久化存储并在启动时以 idle 状态恢复，维持上一次播放的歌单曲目与时长而不触发自动播放。
11. **搜索与过滤。** 顶栏搜索栏支持 `Ctrl+K` 或点击唤出下拉浮层，自动聚焦输入框，保留最近 20 条搜索历史（可单条删除或一键清空）。全局搜索跟随当前曲库，已登录时优先对应官方平台，失败时使用 GD 并标注来源；每页 20 首，触底无限滚动加载，失败支持重试。歌单详情页右上角提供即时内存过滤输入框（匹配标题、文件名、歌手、专辑、版本，展示过滤数量，不修改播放队列）。
12. **歌曲缓存位置可自选。** 原生目录选择使用专用缓存子目录；切换用于后续歌曲，当前资源保持，旧目录保留。完整缓存总上限可设置为 512 MB–20 GB（整数 MB，默认 2 GB）、单曲 512 MB；只有完整字节覆盖及有效头部才能复用，部分下载不能算完整缓存。缩容按最近访问时间立即淘汰，清缓存保留正在使用的文件，并在资源释放和完整下载结束后复核当前目录上限；切换目录后旧写入可完成，但不清理旧目录，重新启用该目录时再复核容量。移出本地列表保留原音频。
13. UI 沿用已验收的工业风昼夜配色：强调色 `#FFFA00`，黄底深色文字。主按钮在暗色模式下为黄底黑色左边缘条，在白天模式下为黑底黄色左边缘条。网格封面完整显示，dock 左右边界与封面对齐，歌单名左侧、进入箭头右侧；列表用小封面横行。不要恢复独立示例页面。最小窗口 960×640；浏览、主题、队列／版本面板切换保持常驻音频与队列。
14. 后台播放默认关闭；开启后关闭窗口隐藏到托盘，托盘提供显示窗口、播放／暂停、上一首、下一首及退出。更新和系统会话结束必须正常退出。历史“下一首播放”只插入队列当前位置之后，随机／单曲循环规则保持；版本及本地文件身份使用历史快照，不能按最新歌单绑定重新选版。

15. 歌单导航使用右侧已有留白和 28px 图标按钮，默认低透明度／轻微模糊，鼠标进入 20px 范围或键盘聚焦时显现；只有按钮接受点击，热区透传，不遮挡歌曲操作和滚动条。回顶常驻，定位仅在存在当前曲目时显示。定位保持只读、账号隔离且不发送音源请求，过期响应按歌单、队列项和实际版本失效。队列仅打开／首次数据到达时居中，进度更新不重置手动滚动。歌曲行 Space 只在行本身获焦时展开，按钮保留原生激活。
16. 歌曲封面和歌词为独立展示数据，不能添加到 `OriginalTrack` 签名或高频 `PlayerState` 广播。歌曲图片经同一受控下载和 nativeImage 校验／缩放，以内容哈希 JPEG 路由提供；原始 URL、hash 和 raw_json 不返回渲染器。网易云后台图片资料补充保留 4 个预算额度，当前图片资料／歌词保留 2 个，供播放解析使用；图片字节下载与酷狗 hash 资料不占 GD 额度。本地音频使用占位图，搜索／版本／本地列表及队列不新增图片。

## 安全与运行边界

- 凭据只在主进程，以 Windows `safeStorage` 加密；正常资料目录为 `%APPDATA%\Su Music\`。不要把真实会话、二维码、账号快照、缓存、音频或日志提交 Git，也不要为清理／测试删除真实用户资料。
- electron-builder Portable 运行时使用 `PORTABLE_EXECUTABLE_DIR`／`PORTABLE_EXECUTABLE_FILE`，资料写入 EXE 旁的 `Data/`；不要使用指向临时解压目录的 `process.execPath` 计算便携资料位置。安装版仍使用 `%APPDATA%\Su Music\`。
- 软件更新只由设置页手动触发。主进程固定访问 `ACGsu/su-music` 的 GitHub Release，按当前安装版／Portable 形态选择精确命名的资产，并在执行前核对同名 `.sha256`；渲染器不能提交 URL、文件名或命令。正式版忽略预发布，预发布版可以继续接收预发布和正式版。
- 更新助手由短时 PowerShell 引导进程通过 `Start-Process -WindowStyle Hidden` 启动，工作目录固定为资料目录下的 `updates/`；不要恢复直接 `spawn(powershell, ..., { detached: true })`，它在当前 Windows 环境会退出而不执行脚本。主进程必须在 20 秒内确认助手写入本次随机命名的就绪文件，再写入执行确认并返回给退出流程；未确认的助手不能替换程序。助手等待主进程退出后才更新，重新启动时使用目标 EXE 所在目录，并清理本次握手文件。
- `contextIsolation=true`、`sandbox=true`、`nodeIntegration=false`。只通过固定的 preload 接口通信；主进程核对发送 frame、受信任页面及 DTO 字段。不要引入任意 URL／路径／命令执行接口。酷狗双平台与 VIP 相关 IPC：`CHANNELS.login` 接收可选 `platform` 并经 `validateKugouPlatform` 严格校验（仅允许 `undefined`/`'standard'`/`'concept'`），新增无参受限通道 `CHANNELS.refreshKugouVip` 与 `CHANNELS.claimDailyVip`（拒收任何非 `undefined` 参数），同步维护 `src/main/desktop-security.ts` 桥接方法清单及负向安全断言。
- Vue 响应式对象不能直接穿过 contextBridge。播放请求使用 `validatePlayerCommand` 构造固定字段的普通对象；回归必须实际点击版本按钮，不能只直调主进程绕过界面。
- GD 搜索、元数据补充、播放地址解析共享持久化预算 **45 次／5 分钟**。实时脚本也共用正常资料目录的 `gd-budget.sqlite`，不能另开预算规避限流。
- 酷狗凭据绝不发送 GD。公网地址由主进程按允许 host、协议及重定向核查。渲染器只接收临时 `su-music://media/<token>`，本地文件也只使用注册记录。
- 资源解析按所选→320→128 去重，每档最多一次；320 默认最多两次，高音质选择最多三次，流恢复继续下一档。整条队列不可用必须停止，不能无限等待或循环。自然结束才记录完成，跳到尾部不算听完整首。
- 不因自动审批超时或拒绝换参数绕过审核。用户允许受阻的必要命令由其执行；先完成不受影响的工作，再给出具体命令和原因。
- 没有提交、推送或发布授权时，只修改与验证本机项目；不要自行提交／推送或恢复阶段性报告体系。

## 目录与关键代码

| 位置 | 职责 |
| --- | --- |
| `docs/` | 后续开发说明、已知限制及验收范围。 |
| `licenses/` | 第三方声明汇总及组件许可原文；汇总由 `scripts/audit-licenses.mjs` 生成。 |
| `src/main/index.ts` | 窗口、固定 IPC、协议、safeStorage、生命周期；测试 flag 只使用隔离资料。 |
| `src/main/background.ts` | 托盘创建、菜单、窗口隐藏／恢复和明确退出状态；通过注入依赖进行离线测试。 |
| `src/main/database.ts` | 迁移、账号隔离曲库、候选缓存、版本绑定、显示覆盖、同步重排对应、历史与本地记录。 |
| `src/main/account/` | 酷狗双平台协议（`1005`／`3116`）、QR、完整分页采集、会话／Cookie 持久化、概念版 VIP 状态与手动领取及同步状态。 |
| `src/main/music/` | 分享解析、GD、预算、版本匹配、封面、资源头部、同步身份对应。 |
| `src/main/player/` | 队列控制、实际来源、临时媒体协议与范围请求、自选目录与容量的完整缓存、本地音频。 |
| `src/shared/` | 受限 DTO、校验、曲名整理及播放类型。 |
| `src/preload/index.ts` | 固定桥接接口。 |
| `src/renderer/App.vue` | 页面导航、歌单详情、选中行、设置与事件协调。 |
| `src/renderer/components/` | AudioBridge、PlayerBar、VersionPanel、QueuePanel、封面、搜索、本地／历史／待处理页。 |
| `src/renderer/style.css` | 全局主题、布局、密度及响应样式。 |
| `src/vendor/qrcode/` | 已固定的 QR 核心，保留许可证和来源；不包含网络或 CLI。 |
| `tests/` | 本机离线单元测试及公开元数据固定样本，整个目录被 Git 忽略。 |
| `tests/scripts/` | 本机桌面回归、安装验证、真实验证与诊断入口，随 `tests/` 一起忽略。 |
| `scripts/` | 依赖准备、类型与构建检查、打包、许可与发行审计，以及本机测试的统一入口。 |
| `scripts/release-paths.mjs` | 从 `package.json` 的版本号生成发行目录和可执行程序路径，供各脚本共用。 |

`collection_tracks` 保存原记录；显示通过 `presentTrack`／`getTrackPresentation` 叠加本机选择。`p3_bindings.chosen_by_user` 区分自动匹配与用户选择。`onCatalogChanged` 将对应位置通知播放器，不能在同步时重建正在使用的音频。

数据库更改新增迁移，保留 schema 7 及更早资料的升级路径；不要直接重建用户数据库。新增字段同步更新公共 DTO 与隐私过滤。

## 工具链与常用命令

固定 Node.js **24.19.0**、pnpm **11.22.0**、Electron **45.2.3**；其他精确版本见 `package.json` 与 `pnpm-lock.yaml`。不随意升级或引入依赖。

从项目根目录运行：

```powershell
pnpm install --frozen-lockfile --ignore-scripts
node scripts/prepare-electron.mjs
node scripts/audit-licenses.mjs
pnpm dev
```

安装生命周期脚本默认关闭。`prepare-electron.mjs` 使用 npm 包附带的 SHA-256 核对 Windows x64 ZIP，再解压到项目内依赖目录。`node:sqlite` 来自 Node／Electron，不另装数据库原生插件。

```powershell
node scripts/check.mjs
node scripts/package.mjs
node scripts/audit-package.mjs
```

- `scripts/check.mjs` 执行主进程类型、Vue 类型及构建；本机存在单元测试时先运行测试，缺少测试时明确记录跳过。`pnpm test`、`pnpm typecheck`、`pnpm build` 可单独使用；显式请求测试而缺少本机资料时会报错，不会误报通过。
- `pnpm smoke` 与 `pnpm smoke:desktop` 共用 `tests/scripts/desktop-smoke.mjs`，默认执行导入与安全、账号、播放、布局共 10 次启动；同一命令不重复调度套件。前三组分别首次启动／恢复；布局三档缩放首次启动、仅基准档额外检查恢复。
- `--suite=import,account,playback,layout` 选择功能，`--scale=1,1.25,1.5` 选择布局比例，`--list` 只显示计划。`--dev` 验证 Vite 开发模式的导入与安全；`--packaged` 验证重新构建的发行程序。旧程序未包含测试协议 2 时拒绝启动，不能将旧程序结果充作新测试通过。
- 测试脚本生成的临时资料和工具缓存集中在 `.tmp/`：`tests/` 为测试资料和最新摘要，`checks/` 为类型／构建日志，`cache/` 为工具缓存，`audit/` 为审计，`manual/` 为手动验证，`install/` 为隔离安装。成功的桌面运行自动清理自身资料，失败保留；`--keep-artifacts` 保留成功资料。只清理已核实处于这些目录内的生成内容，不清理正常用户资料。
- 打包输出 `release/<版本号>/`，electron-builder 使用 `release/${version}`，相关脚本使用 `release-paths.mjs`，升级时只需更新 `package.json` 版本号并同步说明。一次打包生成面向当前用户的 NSIS 和单文件 Portable，不自动发布。`audit-package.mjs` 比较编译产物／README、排除私人和测试文件，并为两种交付文件生成 SHA-256；GitHub Release 需要同时上传 EXE 与同名校验文件，`--smoke` 另外要求当前交付程序的回归结果。
- 安装检查另运行 `node tests/scripts/build-install-test.mjs`、`& '.\tests\scripts\validate-install.ps1'`。使用随机独立 appId／GUID、经检查的 `.tmp/install/installed-*` 目录，关闭快捷方式、自动运行和用户资料删除；安装后检查四次启动，卸载后核对注册项移除和测试资料保留。不要拿真实旧安装做清理测试。
- 当前开发机 Node 为 `D:\nodejs\node.exe`，pnpm 为 `D:\nodejs\node_global\pnpm.cmd`。如果 pnpm 自动检查要求重建依赖但安装条件不具备，可用 `node scripts/check.mjs` 调用现有固定依赖；不要自动清空 `node_modules`。
- Windows 沙箱 ACL 曾阻止 Chromium 读 Electron 目录。需要正常权限时走审批，不关闭 Electron sandbox、不随意改 ACL。桌面截图用生成资料检查，物理声音与原生选择界面的实际观察由用户确认。

## 脚本职责与保留范围

`scripts/` 中保留以下 9 个可随 Git 提交的通用入口，均不自动发布：

| 文件 | 作用 |
| --- | --- |
| `prepare-electron.mjs` | 下载固定版本 Electron、核对 SHA-256，再调用解压助手。 |
| `extract-electron.ps1` | 检查路径位于工作区后解压运行时，由准备脚本调用。 |
| `check.mjs` | 类型检查与构建，本机有单元测试时一并执行；结果写 `.tmp/checks/`。 |
| `test.mjs` | `pnpm test`、`pnpm smoke`、`pnpm smoke:desktop` 的统一入口；缺少本机测试资料时明确报错。 |
| `package.mjs` | 校验构建、许可和运行时后生成 Windows x64 NSIS 安装包及 Portable EXE。 |
| `release-paths.mjs` | 从版本号计算发行路径，供打包、审计和本机脚本共用。 |
| `test-plan.mjs` | 共用功能执行计划及结果校验，防止遗漏、重复和旧报告被发行审计接受。 |
| `audit-licenses.mjs` | 读取已安装依赖许可，生成 `licenses/THIRD_PARTY_NOTICES.md` 及本机审计结果。 |
| `audit-package.mjs` | 比对 ASAR、源码文档和构建，检查排除项，整理发行说明与许可并写 SHA-256；可附加核对回归及安装证据。 |

以下 9 个本机工具位于 `tests/scripts/`，不提交 Git：

| 文件 | 作用 |
| --- | --- |
| `desktop-smoke.mjs` | 统一调度导入与安全、账号、播放和布局；支持编译、开发、发行及隔离安装模式。 |
| `import-fixture.mjs` | 从两个固定公开样本生成导入测试输入和封面。 |
| `test-workspace.mjs` | 核对路径后清理本轮生成的测试资料。 |
| `build-install-test.mjs` | 创建独立应用标识和无快捷方式的安装测试包。 |
| `validate-install.ps1` | 安装隔离包、执行布局首次启动／恢复检查、卸载并核对注册项和测试资料。 |
| `p2-live.mjs` | 在隔离资料下手动验证真实扫码。 |
| `p3-real-audio.mjs` | 验证一首公开 Carefree 的真实完整播放，使用共享请求预算。 |
| `p3-cache-probe.mjs` | 验证真实下载完成与取消读取的缓存边界。 |
| `diagnose-playback.mjs` | 只读汇总本机播放错误和请求额度。 |

源程序中的 `import-smoke.ts`、`account-smoke.ts`、`playback-smoke.ts`、`layout-smoke.ts` 是相应桌面检查实现；公共桥接与协议检查由 `desktop-security.ts` 负责，只在导入首次启动时运行。现有内部启动参数及模拟数据标识兼容保留，不代表独立阶段测试。

## 真实验证与已知边界

真实网络检查与离线回归分开，仅在需求或新风险需要时执行。`tests/scripts/` 下的 `p2-live.mjs`、`p3-real-audio.mjs`、`p3-cache-probe.mjs` 是明确的实时入口；`diagnose-playback.mjs` 只读正常资料的近期问题，不读取凭据。执行前确认范围，结果留在忽略目录。

历史摘要：当前账号 10 项／955 个位置及取消、重新收藏核对通过；公开 22 首样本有 21 首元数据匹配、1 首存在时长冲突，19 首已有局部资源证据；Carefree 一首自然播放约 205.079 秒，并有 8,205,627 字节 MP3／320 kbps 完整缓存证据。没有全曲库、全部 VIP 或长期稳定性的证明。公开测试样本不含私人账号会话。

Windows 10、其他机器、ARM64、跨显示器移动和正式旧安装覆盖未实测。100%／125%／150% 检查采用 Chromium 设备比例，未改变系统全局设置。普通他人收藏歌单子类型、服务端二维码自然过期及长期会话仍有边界。用户免除两处 hash 变化原因复测，不恢复旧二维码老化脚本。

QQ 账号登录、云端编辑、批量下载和多设备同步不属于当前功能。更新仅由用户手动检查 GitHub Release，并在明确点击后下载和应用。完整限制见 [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md)。许可见 [第三方声明](../licenses/THIRD_PARTY_NOTICES.md)、`licenses/` 及 QR 来源记录；GD 服务出处与非商业使用条件必须保留。
