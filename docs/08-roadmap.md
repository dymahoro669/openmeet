# 08 · 实施路线图

> 原则：每阶段独立可验证、可运行。先骨架后血肉，先契约后功能。
> 栈：Electron + TypeScript + npm workspaces
> 环境：Node v24.13.0 / npm 11.6.2 / Windows 11 / D 盘剩余 29 GB

---

## Phase 0 — 工程地基（半天）✅ 已完成（2026-10-14）

**目标**：能 `npm run dev` 打出一个空白 Electron 窗口。

- [x] `rebuild/` monorepo 脚手架（npm workspaces + tsconfig + vitest）
- [x] `packages/shell`：Electron 主进程 + 一个空 `BrowserWindow`
- [x] `packages/shell/src/preload.ts`：`contextBridge` 打通一个 `native.ping()`
- [x] TypeScript 严格模式，`tsc -b` 通过
- [x] Vitest 跑通冒烟测试

**验证**：`npm run dev` 起窗口；`window.native.ping()` 返回 `pong`（CDP 实测）。
环境：electron 33.4.11 / typescript 5.9.3 / vitest 2.1.9 / zod 4.6.7

---

## Phase 1 — 模块系统骨架（1–2 天）✅ 已完成（2026-10-14）

**目标**：manifest 驱动的模块加载、激活、scheme 路由全部打通。

- [x] `packages/kernel/src/manifest`：schema 类型 + zod 校验 + 扫描器
- [x] `packages/kernel/src/module`：`Module` 接口 + `loadModule()` + `bootstrapModule()`
- [x] `packages/kernel/src/router`：`SchemeRouter`（前缀 + 精确 + exported 校验）
- [x] `apps/desktop/modules/`：按 `<group>/<name>/` 布局的模块目录（manifest + index.ts + page.html 同目录，构建时拷贝资源到 dist）
- [x] 2 个最小模块：`home/welcome`、`core/about`
- [x] 自定义 protocol `openmeet://` 注册 + 模块静态资源服务
- [x] 启动链路：扫描 → 激活 → 分发 `openmeet://page/welcome`

**验证**（25/25 单测 + CDP 端到端实测）：
- 单测：manifest 校验（非法 path/未知平台/多余顶层键/缺 schemes 均被拒）
- 单测：路由前缀/精确/exported/未找到/非 openmeet URL 五种分支
- 端到端：两模块加载成功（loaded=2 failed=0）；welcome 页渲染且 `native.ping()`=`pong`；
  从 renderer 经 `openmeet://page/about` 跨模块导航成功

**与设计的偏差**（如实记录）：
1. group 包（`activate()/deactivate()` 一组一包）暂未实现 —— 模块按目录分组直接加载，
   group 间接层推迟到 Phase 2
2. 模块入口用 CJS `require`（经 `createRequire`）而非动态 `import()` ——
   kernel 编译为 CommonJS，tsc 会把 `import(url)` 转译成 `require("file://…")` 并失败；
   模块改用 ESM 时需回看（loader.ts 内已注释）
3. `exported` 只约束精确路由；前缀（catch-all）注册视为路由级声明不受限 ——
   与 WeMeet 根模块注册 `wemeet://page/` 的用法一致（docs 03 §3）

---

## Phase 2 — 扩展点与懒加载（1 天）✅ 已完成（2026-10-14）

**目标**：VS Code 式 DI 与按需激活。

- [x] `packages/kernel/src/di`：`ExtensionPointRegistry`（declare/contribute/get/onChange/onAnyChange，platform+support 过滤）
- [x] `packages/kernel/src/events`：`EventBus`（on/emit/emitAsync，先注册先执行，异步顺序 await）
- [x] `packages/kernel/src/module/activation`：`ActivationEngine`（eager/lazy 判定、触发订阅、平台过滤、失败隔离、幂等激活、dispose）
- [x] 演示：`inmeeting/quick_actions` 模块向 `contributes:app.toolbar` 贡献按钮，
      welcome 页渲染工具栏并随贡献变化刷新
- [x] 懒加载：`quick_actions` 声明 `activation_events: ["scene:home_tab_init"]`，
      触发前不 `import()`，触发后才加载并贡献

**验证**（49/49 单测 + CDP 端到端实测）：
- 单测：扩展点注册/查询/变更通知/平台过滤（8）；事件总线 5；activation 10
- 端到端：启动日志 `loaded=2 pending=[quick_actions]`（懒模块未 import）→
  页面触发 `scene:home_tab_init` → 日志 `quick_actions contributed to
  contributes:app.toolbar` → 工具栏渲染 `["share"]`

**设计决策**：eager 判定 = 无 `activation_events` 或有 `auto_load`；
WeMeet 的真实拆分静态不可判定（docs 99-unknowns.md #1.7），此为本项目自定策略。
`ModuleContext` 新增 `events` 与 `extensions` 两个注入接口。

---

## Phase 3 — 服务宿主与多进程（1–2 天）✅ 已完成（2026-10-15）

**目标**：`services.json` 调度 + utilityProcess + 命名管道。

- [x] `apps/desktop/resources/services.json`（`module_name`/`host_name`/`run_type`/`services` 四字段契约）
- [x] `packages/kernel/src/services`：`ServiceHost`（声明式调度 + 可插拔 transport + single-flight 连接 + 崩溃后重连）
- [x] `packages/kernel/src/ipc`：长度前缀 JSON 帧协议 + `RpcConnection`（请求/响应、超时、断线、关闭回调）
- [x] `packages/shell/src/services/transport.ts`：`UtilityProcessTransport`
      （`utilityProcess.fork` 子进程 + `\\.\pipe\<name>` 命名管道）
- [x] `packages/shell/src/service-host.ts`：服务子进程入口（纯 Node，不 import electron）
- [x] 真实服务 `system_open`：`openHome` / `openPath`（校验存在性）/
      `openExternal`（仅 http/https，经 explorer.exe 打开，避免 shell 注入）
- [x] `OnProcessCreated` / `OnProcessExit` 等价日志

**验证**（68/68 单测 + 实机端到端）：
- 单测：帧编解码（含跨 chunk 重组、超长帧拒绝）9；RpcConnection（并发交错、超时、
  断线、onClose）5；services 配置校验 4；调度决策（instant/lazy/single-flight/
  路由/崩溃重连/shutdown）7
- 实机：服务子进程随主进程启动（`services up: utility[system_open]`，进程数 4→5）；
  `callService("system_open","openHome")` → `{"ok":true}`，explorer 实际打开用户目录；
  非法路径被服务子进程拒绝并回传错误
- **崩溃恢复实测**：`taskkill` 杀掉服务子进程（pid 36924）→ 日志
  `OnProcessExit host=utility code=1`、`servicePid` 返回 null → 下次调用自动
  重建新管道与新子进程（pid 49116）并成功返回

**实现要点/坑**：
- 子进程入口必须与 electron 完全解耦（`service-host.ts` 不 import electron），
  否则 utilityProcess 内 require 失败
- `proc.pid` 在 fork 后立即读为 undefined，需在连接建立后读取（`pidOf`）
- 命名管道名带 pid+时间戳，避免上次残留

---

## Phase 4 — 桥与安全（1 天）✅ 已完成（2026-10-15）

**目标**：完整的 JS↔Native 桥 + 白名单。

- [x] `packages/bridge`：`BridgeRegistry`（域插件 + 按 origin 的 API 白名单，
      支持 `domain.*` / `*` 通配；`BridgeDeniedError` 先于域查询发生，不泄漏探测）
- [x] `packages/bridge/src/security.ts`：origin 判定（`isTrustedAppOrigin` /
      `originOf`）+ `UrlGuard`（scheme + origin 白名单，`UnlawfulUrlError`）
- [x] 域插件：`app`(ping/getInfo)、`device`(platform/arch)、`window`(close)、
      `navigate`(open/list) —— 对应 WeMeet 24 个 `com.wemeet.jsbridge.*` 的子集
- [x] **收紧特权通道**：`assertFirstParty()` 对 `navigate`/`events:fire`/
      `extensions:get`/`service:call`/`service:pid`/`demo:openGuest` 校验发送方
      origin，非第一方一律拒绝（纵深防御）
- [x] 双 preload：`preload.js`（第一方全量 API）/ `preload-remote.js`
      （远程页**只有** `native.call`）
- [x] URL 策略接入 `will-navigate` + `setWindowOpenHandler('deny')`
- [x] 远程页演示：本地回环 `http://127.0.0.1:<ephemeral>/guest.html`（独立 origin，
      受限 preload，窄白名单）

**验证**（83/83 单测 + 实机端到端）：
- 单测：白名单放行/拒绝/通配/撤销/域缺失/方法缺失/拒绝先于探测 8；
  origin 判定 2；UrlGuard 3 —— 共 15 个新增
- 第一方页面 `native.call('app','getInfo')` → 返回 electron/chrome/node 版本
- 远程页实测（origin `http://127.0.0.1:12045`）：
  `app.ping` ✅ 放行、`device.platform` ✅ 放行、
  `app.getInfo` / `navigate.open` / `window.close` ⛔ 全部 `BridgeDeniedError`

**实现要点**：
- 白名单粒度是 **origin → `domain.method`**，不是"按页面类型"；第一方 origin
  (`openmeet://app`) 视为可信，其余一律走白名单
- 远程页必须用独立 preload：否则它能用 `ipcRenderer.invoke` 直接打
  `service:call` 等特权通道，绕过整个桥层

---

## Phase 5 — 资源系统（1 天）✅ 已完成（2026-10-15）

**目标**：i18n + 限定符资源。

- [x] `packages/resources/src/i18n.ts`：JSON i18n 加载 + `{placeholder}` 插值
      （未知占位符保留不抛错），候选链 = 精确 → WeMeet 别名 → 基础语言 →
      同基础语言的任意 bundle → fallback
- [x] `packages/resources/src/qualifiers.ts`：`res.json` 索引 + 匹配器
      （lang / dark / density）
- [x] `packages/resources/src/scan.ts`：扫描模块目录的 `i18n/*.json` 与 `assets/res.json`
- [x] 迁移 2 个模块：`home/welcome`（3 语言 + 4 限定符 SVG）、`core/about`（3 语言）
- [x] 深色模式跟随 `nativeTheme`（变更时推送 `resources:theme`），语言跟随
      `app.getLocale()`，密度由 `screen.getPrimaryDisplay().scaleFactor` 分桶

**验证**（102/102 单测 + 实机端到端）：
- 单测（新增 19）：插值 3、locale 候选链 6、限定符打分 3、解析 6、密度分桶 1
- 实机：`resources: about(en/tc/zh-CN) welcome(en/tc/zh-CN)`；
  welcome 页 title=「欢迎 · OpenMeet」、greeting=「Ada，欢迎来到 OpenMeet」、
  env=「环境：zh-CN · 浅色 · mdpi」、图标解析为 `icon-share.svg` 且**实际加载成功**
  （`naturalWidth>0`，经 `openmeet://` 协议）；about 页同步本地化

**关键设计决策（与初稿设计文档的偏差，已修正）**：
1. **限定符不匹配 = 直接淘汰**（Android 规则，docs 04 §4），而非"扣分"；
   优先级 **lang(9/7) > night(4) > density(2) > 无限定(基线)**。
   初稿写的"dark > lang"已更正为 Android 的"locale 先于 night"
2. **沿用 WeMeet 的 `tc` 语言码**表示繁体中文（docs 04 §1），
   `zh-TW/zh-HK/zh-MO → tc` 别名链

---

## Phase 6 — 会议 Demo（2–3 天）✅ 已完成（2026-10-15）

**目标**：可运行的会议 demo（架构完整性的证明）。

- [x] `inmeeting/join`：加入会议页（会议号校验 + `meeting.start` 写记录）
- [x] `inmeeting/room`：会中界面 —— `getUserMedia` 采集 + 本地预览 +
      **真实 RTCPeerConnection 回环**（offer/answer/ICE 页内互换，`ontrack` 收到远端轨）
- [x] 成员列表、静音/摄像头开关（经 `meeting.setState` 同步到宿主会话镜像）
- [x] 共享屏幕：`getDisplayMedia` + `replaceTrack` 切换发送轨；采集源枚举走
      主进程 `desktopCapturer`（桥 `device.getDisplaySources`）
- [x] `meetlog/records`：会议记录模块，数据落 **SQLite**（sql.js/WASM，
      `userData/meetlog.sqlite`，魔数 `SQLite format 3` 已验证）
- [x] 媒体权限：`setPermissionRequestHandler` 仅放行第一方 origin 的
      media/display-capture；`setDisplayMediaRequestHandler` 走系统选择器
- [x] 新增桥域 `meeting` / `meetlog`，`device` 增加 `getDisplaySources`

**验证**（102/102 单测 + `tools/phase6-e2e.mjs` 全流程实测，
Electron 假摄像头参数 `--use-fake-device-for-media-stream`）：

| 步骤 | 结果 |
|---|---|
| 启动 | `pending=[join, quick_actions, records, room]` —— 4 个懒模块排队未加载 |
| 进入 join | `scene:home_tab_init` 触发 → join 模块加载 → 路由可用 |
| 会议号 <6 位 | ✅ 被拒：「会议号至少 6 位」 |
| 会议号 123456789 | ✅ 创建记录 #2 → 触发 `scene:in_meeting` → **room 懒加载** → 路由注册 → 会中页打开 |
| WebRTC | ✅ 本地流 true；PC `connected / 回环 connected`；`ontrack` 收到远端轨 true |
| 静音/关摄像头 | ✅ 会话镜像 `{muted:true, cameraOn:false}` |
| 采集源枚举 | ✅ 主进程返回 16 个源（首个「屏幕 1」） |
| 离开会议 | ✅ `meeting.end` 关闭记录（ended_at 落库） |
| 会议记录页 | ✅ 读出 2 条记录，最新一条已结束，更早一条仍「进行中」（首次流程中断所致，符合预期） |

**实现要点/坑**：
- Electron 33 内置 Node 20，**无 `node:sqlite`**；且原生模块需按 Electron ABI
  重编译。故选 sql.js（WASM），代价是每次变更整库落盘（demo 量级可接受）
- `session`（electron 模块）与会议状态变量同名会互相遮蔽 —— 状态改名为
  `meetingSession`
- 懒加载会真实地"挡住"路由：若没人触发 `scene:in_meeting`，room 的
  `openmeet://page/inmeeting` 路由根本不存在（第一次跑就撞上了）

---

## Phase 7 — 打磨 ✅ 已完成（2026-10-15）

- [x] 版本化运行时 + 瘦启动器（`tools/make-runtime.mjs` → `runtime/<version>/{app,shell,runtime.json}` + `active.json`；`tools/launch.mjs` 读 active.json 选 Electron 二进制 spawn，注入 `OPENMEET_ROOT/OPENMEET_VERSION`，支持 `--flag=value` 形式参数）
- [x] `exclude_build` 构建期过滤脚本（`tools/stage-modules.mjs`：读 manifest 应用 channel/platform 排除，--dry 模式，自动清理被排除模块的 dist）
- [x] 打包：electron-builder → win-unpacked 验证通过（`dist-package/win-unpacked/OpenMeet.exe`，269MB）；NSIS 安装包脚本就位（`npm run pack:installer`）
- [x] 签名与自动更新 —— **明确不做**：本地学习构建无需证书；electron-builder.yml 已注明 CSC_LINK 环境变量 opt-in
- [x] 补齐 `built_in_apps` 组 2 个模块：`tool_box_timer`（倒计时 + 工具栏贡献）、`caption`（commands 声明 + 占位页，无 ASR）

**验证记录**：

| 项 | 结果 |
|---|---|
| 构建过滤 | ✅ 4 目标矩阵（channel × platform）排除结果与 manifest exclude_build 完全一致 |
| 版本化运行时 | ✅ CDP 验证瘦启动器拉起应用，窗口 title「欢迎 · OpenMeet」 |
| built_in_apps | ✅ tool_box_timer 计时器 CDP 验证 04:59 运行中；caption 占位页路由可达 |
| 打包应用 | ✅ asar 954 条目（含 shell/node_modules 868 条）；win-unpacked 启动后 CDP 列出 `openmeet://app/modules/home/welcome/page.html`，模块系统 + 协议服务在归档内全部工作 |
| 单测 | ✅ 109/109（含新增 filter.test.ts 7 个） |

**打包坑（记录备查）**：
- electron-builder 默认剔除 `node_modules` → 打包应用 require 失败、GUI 无 stdout **静默死亡无窗口**；electron-builder.yml 必须显式加 `shell/node_modules/**/*`
- sql.js 的 WASM 需 `asarUnpack: ["**/*.wasm"]`，否则归档内无法加载
- packaging/package.json 的 electron devDependency 必须**钉精确版本**（`make-package-root.mjs` 从 node_modules/electron/package.json 读取），范围形式被拒
- `-c` 配置路径相对 projectDir 解析，用绝对路径
- GitHub 下载 winCodeSign 超时 → `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`

**Phase 8 补记（媒体栈引入新依赖后新增的坑）**：
- `make-package-root.mjs` 会 `rmSync(packaging/)`，把 `electron-builder.yml` 一起删掉 → 配置源放**仓库根**，脚本重建后拷进 `packaging/`（`-c` 是相对 projectDir 解析的）
- **运行时依赖闭包必须递归**：Phase 8 引入 werift（传递依赖 9 个）。第一版闭包解析遇到 npm 嵌套副本（`werift/node_modules/debug`）就跳过，结果 `debug` 的依赖 `ms` 没进 runtime → 打包应用服务宿主启动即 `Cannot find module 'ms'`（源码模式正常，只有 asar 内解析失败）。**跳过嵌套包前必须继续走它的依赖**
- 打包 GUI 无 stdout/stderr → 服务宿主崩了什么都看不到。`utilityProcess.fork` 显式 `stdio: 'pipe'` 并把 child 输出转发进主进程日志；主进程 `log()` 同时写 `userData/main.log`（排障关键）
- 离线打包：`ELECTRON_SKIP_BINARY_DOWNLOAD=1`（electron zip 已在 `%LOCALAPPDATA%/electron/Cache`），避免每次重下 188MB
- 旧产物目录可能被杀软/Defender 长时间锁定（`EBUSY: unlink app.asar`，无进程持有、等待数分钟不释放）→ 换一个**全新输出目录**：`--config.directories.output=../<新目录>`
- `pack:dir` 指向的 `dist-package/` 目前处于锁定状态，新产物输出到 `OpenMeet-0.1.0-win-x64/`

---

## Phase 8 — 真实双人通话（按 WeMeet 媒体栈逆向结论）✅ 已完成（2026-10-15）

> 原则：方案全部来自逆向结论（docs/09），不自造架构。信令拟 IM 群组模型，媒体拟 XCast 频道模型（中心 SFU 转发，非 P2P）。

- [x] **逆向补完**：`docs/09-meeting-media-stack.md`——调用链 UI 模块 → `wemeet_platform.dll`（18041 导出）→ 三引擎 `imsdk.dll`（TIM 群组信令）/ `tquic.dll`（QUIC 业务 API）/ `xcast.dll`（25MB，频道模型媒体引擎）；`wemeet_pb::common::*` 数据模型；入会编排时序（login→joinGroup→joinChannel，信令面权威、媒体面跟随）
- [x] **mini-SFU + 群组信令服务**（`packages/shell/src/signal/`）：protocol.ts（wemeet_pb 命名形状、JSON 编码）/ rooms.ts（纯逻辑）/ server.ts（WS 信令 + werift 转发）；跑在 `signal` utilityProcess 服务宿主（services.json instant 宿主，兑现多进程模型）
- [x] **客户端**：room/page.js 重写为 login→joinGroup→joinChannel→publish→收 onSubscribeOffer→subscribe；静音/摄像头/共享改发群自定义消息（MediaControl 形状）；成员列表来自 onGroupMemberChange；join 页加昵称 + 信令服务器地址（默认从 `meeting_signal.getEndpoint` 取）
- [x] **验证**：rooms 单测 7 个 + WS 双客户端集成测试 6 个；`tools/phase8-e2e.mjs` 双实例（9222/9333，B 用独立 user-data-dir + 假摄像头）同会议号互拨 4 项断言全过

**e2e 断言（全过）**：

| # | 断言 | 结果 |
|---|---|---|
| 1 | 双方 pub+sub 均 connected | ✅ `pub connected / sub connected` 双向 |
| 2 | 双方收到经 SFU 转发的远端视频帧 | ✅ 双方 remoteVideo videoWidth=640 |
| 3 | A 静音 → B 成员列表显示「甲 · 已静音」（群自定义消息 MediaControl） | ✅ |
| 4 | 双方离开 → 群组销毁 | ✅ `stats {groups:0, connections:0}` |
| 5 | **真实双机（真摄像头 + 真局域网 + 真防火墙）** | ✅ 用户实测通过（2026-10-15，2.5GHz WLAN，主机 Windows 网络类别需为「专用网络」） |

**打包产物验证**：`tools/phase8-e2e.mjs --pack <dir>` 用打包后的 `OpenMeet.exe`（非源码 electron）跑同一套双实例互拨，4 项断言同样全过 —— 这是唯一能证明 asar 依赖闭包真的完整的验证。产物：`OpenMeet-0.1.0-win-x64-new/win-unpacked/`（327MB，app.asar 57.9MB）。

**双机验证踩的坑（重要）**：首次跨机测试两侧都停在「等待对方加入」，成员列表各只有自己。根因是**加入页自动填了 `ws://127.0.0.1:9369`** —— 每台机器都会自起一个信号+SFU 服务（`services.json` instant 宿主），B 机器的 9369 是空闲的，于是它连到**自己的**服务、A 连到自己的，两人各自一个群，永远碰不上。界面没有任何地方显示"连到了哪个服务"，所以问题完全隐形。

修复（把隐形故障变成显式选择）：
- 加入页**不再猜测地址**。只有两种明确选项：点「用本机地址」= 本机主持（媒体经本机转发），或手动填主持人地址。旁列出本机可用地址供复制给对方
- 加入页新增「测试连接」按钮：真实 WS 握手 + 临时 join，直接显示"该会议已有 N 人（某某）"，入会前就能看出是不是同一个房间
- 会中页状态栏常显 `信令 <地址> ｜ 群内 N 人 ｜ <发布状态> +N 路订阅`
- e2e 断言改为匹配「群内 2 人」——这才是"两端在同一群"的真正判据

**架构决策记录**：
- **SFU 而非 P2P**：WeMeet 媒体面是 XCast 频道 + 中心服务器转发（逆向结论），不是浏览器 P2P。服务端 werift 收 A 轨、转发 B——逐连接对（subscriber×publisher）建服务端 PC
- **PLI-on-subscribe 是硬需求**：后加入者落在 GOP 中段永远解不出帧。werift 侧必须走 `transceiver.receiver.sendRtcpPLI(发布者SSRC)`（`MediaStreamTrack.writeRtcp` 只进 broadcastSource 不进网络，是假路径）；e2e 证实修后 B 端 framesDecoded 0→正常
- **PT 无需手工重写**：werift 的 sender.dispatchRtp 会按协商 codec 重写 payloadType/SSRC/序列号
- **信令权威**：WS 断开即拆媒体面并广播成员离开（拟 rejoin_channel_on_xmpp_join_success_ 的逆向语义）
- 边界不变：不对接腾讯服务端、不字节兼容、不碰国密；类型/字段名只借形状

---

## Phase 9 — 会中控制面完整化 ✅ 已完成（2026-10-15）

> 补的是 docs/09 §7 明确列出、而 Phase 8 没做的部分：WeMeet 会中控制面有十几个
> 「群自定义消息」动词，Phase 8 只实现了静音/摄像头/共享三个，且**没有任何权限模型**
> ——所有人权限完全相等。

- [x] **角色模型**（`protocol.ts`）：`MemberRole`(host/cohost/participant)、
      `MemberBizInfo`（wemeet_pb `GroupMemberBizInfo` 形状：role/hand_raised/pinned/
      share_audio/video_paused）、`MeetingSetting`（`SetWatermarkTime`）
- [x] **服务端权威权限**（`rooms.ts`）：主持人/联席主持人/参会者三级；
      首个入群者自动成为主持人；群组创建后新成员一律是参会者；
      所有特权操作先校验角色再改状态，改完返回**全量快照**
- [x] **控制面 op**（`server.ts`）：`setHandRaise`/`setSpeaking`/`setShareAudio`/
      `setVideoPaused`/`changeHost`/`setCoHost`/`kickOut`/`pinUser`/`setWatermark`
- [x] **事件**：`onMeetingStateChange`（权威快照广播）、`onKickOutNotify`（只发给被踢者，
      随后拆媒体并关连接）；`onGroupMemberChange` 一并带上 `promoted`
- [x] **主持人继任**：主持人离会且群未空时，**资历最老的联席主持人**接任，无联席则由
      **资历最老的参会者**接任（WeMeet 的继任规则属 UNKNOWN，此为本项目自定，已标注）
- [x] **客户端**（`inmeeting/room`）：角色徽章、✋举手、📌钉选、静音/摄像头/共享/暂停视频
      标签、**讲话状态**（本地 AnalyserNode 实测音量 → `UpdateSelfSpeak`）、
      水印覆盖层、主持人专属操作按钮（移交/联席/移出）、联席可钉选
- [x] 远端画面从「固定 1 个 remoteVideo」改为**按发布者动态生成宫格**（3 人会议可见）

**验证**（150/150 单测 + `tools/phase9-e2e.mjs` 三实例实测）：

| # | 断言 | 结果 |
|---|---|---|
| 单测 | rooms 角色/权限 17 个（新增）、WS 控制面 11 个（新增） | ✅ 122 → 150 |
| 1 | A/B/C 三实例同会议号，互相看见「群内 3 人」且 publish connected | ✅ |
| 2 | 三方各自收到 **2 路**远端视频（videoWidth 640）——SFU 多方转发成立 | ✅ |
| 3 | 首入者为主持人，后入者为参会者 | ✅ 主持人/参会者/参会者 |
| 4 | C 举手 → A 成员列表显示「✋ 已举手」 | ✅ |
| 5 | **C 绕过自己的 UI 直接发 `kickOut` 协议 → 服务端拒绝** | ✅ `移出会议需要主持人权限（当前：参会者）` |
| 6 | A 设 B 为联席 → 双方一致 | ✅ B 徽章变「联席主持人」 |
| 7 | B（联席）钉选 C → A 显示「📌 已钉选」 | ✅ |
| 8 | A 踢 C → C 收到「你已被主持人移出会议」，其余成员列表移除 C | ✅ 群内降为 2 人 |
| 9 | A 离会 → **B 自动继任主持人** | ✅ |
| 10 | 双方离会 → 群销毁 | ✅ `{"groups":0,"connections":0}` |

**Phase 9 踩的坑（记录备查）**：
- **`applySelfState` 不能用 `Object.assign`**：类型上排除了 `role`/`pinned`，但运行时
  一个恶意客户端把 `role` 塞进 payload 就能给自己升权。改为**逐字段白名单拷贝**——
  这是所有客户端消息的收口点，必须在运行时也拦
- **被拒绝的请求必须回包**：`joinGroup`（未登录/已在群）/`quitGroup` 抛错时旧代码
  `onMessage` 直接把异常丢给 `.catch()`，客户端**永远收不到回复**，只能等自己的 15s
  超时，且无法区分「被拒」和「断线」。已在 `onMessage` 外层统一兜底回 `ok:false`
- **本地那一行也要读快照**：成员列表原先把「我」也渲染自服务端缓存，
  导致 A 静音后**自己那行仍显示「摄像头关闭」**。现在 `sendGroupCustomMessage`
  回包带全量快照，发起方拿它收敛
- **重写 `onGroupMessage` 时漏掉 MediaControl 分支**：只留了 `UpdateSelfSpeak`，
  静音广播直接静默失效（phase8 e2e 回归时抓到）。教训：这类分组消息处理函数
  重写后必须跑旧 e2e 回归，不能只跑新测试
- 控件按钮文案不能只在 click 里改，要由快照驱动（否则水印已开、按钮仍写「开启水印」）

**架构决策记录**：
- **权限只在服务端判**：客户端按角色决定「显示哪些按钮」纯属体验；
  断言 5 专门让驱动绕过 UI 直接发协议，证明服务端独立拒绝
- **快照即真相**：任何状态变更都返回全量 `GroupSnapshot` 推给全体，
  漏收一次广播的客户端下次入群/下次变更即自动收敛，不存在需要客户端自己同步的局部状态
- **`UpdateSelfSpeak` 是唯一不缓存的控制动词**：说话状态每秒变多次，
  对后加入者毫无价值，故只广播不写入快照（单测有断言守着）
- **踢人不触发继任**：被踢者不是主持人，群内仍有主持人
- 边界不变：不对接腾讯服务端、不字节兼容；字段名只借 `wemeet_pb` 的形状

---

## Phase 10 — 业务面（join_meeting 请求/响应）✅ 已完成（2026-10-15）

> 补 docs/09 §6 入会时序里整段缺失的第 2 步。Phase 8 之前客户端硬编码
> `getUserMedia({width:640,height:360})`，服务端对"该编成什么样"没有任何发言权；
> 入会只有成功/失败两态，没有等候室。

- [x] **协议**（`protocol.ts`）：`MediaConfig` / `MediaConfigAudio` / `MediaConfigVideo` /
      `MediaConfigShareScreen`、`ImConfig` / `ImHostAddr` / `ImUserAuthInfo`、
      `LocalCapability`、`AdmissionStatus` = granted｜waiting_room｜rejected、
      `JoinMeetingAdaptor`（`JoinMeetingResponseAdaptor` 形状）
- [x] **准入**（`rooms.ts`）：`requestAdmission` / 等候室队列 / 主持人开关 /
      `admitMember` / `rejectMember`；**`joinGroup` 强制校验 `media_auth_token`**
      （一次性、绑定连接、群销毁即失效）
- [x] **服务端**（`server.ts`）：`joinMeeting` + `setWaitingRoom` / `getWaitingRoom` /
      `admitMember` / `rejectMember`；事件 `onWaitingRoomChange`（主持人视角）、
      `onAdmissionUpdate`（等待者收到放行/拒绝通知，**带令牌**）
- [x] **媒体参数真的被使用**：采集约束取自 `media_config.video/audio`；
      `sender.setParameters()` 把 `max_bitrate` 压到协商值；屏幕共享取
      `media_config.share_screen`。**这些字段没有一个是摆设**
- [x] **服务端按人数下调**：≥6 人时下发 320x180@200kbps，否则 640x360@500kbps
- [x] **客户端**（`inmeeting/room`）：准入流程前置于采集；等候室 UI（开关 + 队列 +
      允许/拒绝）；等待者被放行后自动接着走完入会；状态栏显示服务端下发的参数
- [x] **`endpoints[]`**：由服务端下发候选地址（`PereStageAddrData` 形状）。
      **竞速本身留给 Phase 11**，此处只把"地址由人填"改成"服务端回答"

**验证**（176/176 单测 + `tools/phase10-e2e.mjs` 三实例实测）：

| # | 断言 | 结果 |
|---|---|---|
| 单测 | rooms 准入 18 个、WS 业务面 8 个（新增） | ✅ 150 → 176 |
| 1 | `joinMeeting` 返回 MediaConfig + endpoints + 令牌 | ✅ `640x360@500k`、`["ws://127.0.0.1:9369","ws://192.168.31.91:9369"]` |
| 2 | **采集真的按协商参数走** | ✅ `localVideo.videoWidth=640` == 服务端下发的 640 |
| 3 | 主持人开等候室 → B 被拦 | ✅ 「你正在等候室中，等待主持人允许入会…」 |
| 4 | B 等待中**不在群内**：无成员行、无令牌 | ✅ 三项全为否 |
| 5 | A 侧看到队列 | ✅ `关闭等候室 乙（等待中） 允许入会 拒绝` |
| 6 | C 被拒绝并收到理由，且拿不到令牌 | ✅ 「主持人拒绝了你的入会请求」 |
| 7 | A 放行 B → B 凭通知里的令牌入群并收到媒体 | ✅ 远端 videoWidth 640 |
| 8 | 绕过业务面直接 `joinGroup` | ✅ `joinMeeting first: media_auth_token required` |
| 9 | 伪造令牌 | ✅ `invalid media_auth_token — re-run joinMeeting` |
| 10 | 被拒者不会在队列里复活 | ✅ |
| 11 | 双方离会 → 群销毁 | ✅ `{"groups":0,"connections":0}` |
| 回归 | phase8 / phase9 两个 e2e | ✅ 全过 |

**Phase 10 踩的坑（记录备查）**：
- **令牌校验必须做在服务端、且覆盖所有入口**。第一版只在客户端流程里带令牌，
  服务端 `joinGroup` 忘了把 `params.media_auth_token` 传下去 → 校验形同虚设，
  单测却因为辅助函数走的是同一个错误路径而全绿。**任何"客户端应该会传"的字段，
  服务端都必须独立校验**
- **测试辅助函数会掩盖 bug**：`loginAndJoin` 同时被新测试和老测试复用，
  它走通不代表路径正确。定位手段是把服务端 `error` 带进断言消息
  （`expect(res.ok, \`joinGroup: ${res.error}\`)`），一步就定位到
- **e2e 断言要认「拒绝理由」而不是只认「拒绝了」**。第 9 条最初写成
  "跳业务面会被拒"，实际返回的是 `already in a group`（因为被测者已经在会里，
  撞的是另一条守卫）——断言通过但什么都没证明。换成从**未被入会**的连接发起，
  才真正验证到令牌校验
- **一次编辑把两个 `case` 挤到同一行**（`return;      case 'leaveChannel': {`），
  结果 `joinChannel` 直接落空返回，媒体面静默失效。`tsc` 不报错、`vitest` 也不报，
  是 e2e 阶段 2 的「远端拿不到画面」才暴露

**架构决策记录**：
- **顺序不可换**：采集必须等 `joinMeeting` 返回，因为约束来自它。Phase 10 之前
  页面一上来就 `getUserMedia`，那正是"服务端没有发言权"的根源
- **等候室放行是异步事件，不是轮询**：等待者收到 `onAdmissionUpdate` 后自己
  接着走完入会，不需要反复问服务端
- **群销毁时清空队列**：会议都没了，等待没有对象；`waitingOpen` 也一并清掉，
  免得后来者继承一个已经不存在的会议的等候室设置
- **放行者的令牌随通知下发**：让等待者不必重新请求就能入群，和逆向结论里
  "准入结果随响应下发"的形状一致
- 边界不变：SSO/anycast 寻址、`RefreshMediaAuth` 周期刷新、`RedirectMediaRoom`
  节点重定向均未复刻（单机自建 SFU 无对应物），已在 docs/09 §6.1 注明

---

## Phase 11 — 接入韧性（多地址竞速 + 断线自动重连）✅ 已完成（2026-10-15）

> 补 docs/09 §6 时序的第 4、8 步。Phase 10 已经把 `endpoints[]` 下发到客户端，
> 但客户端仍只用加入页手填的那一个；断线则只打一行提示就结束。

- [x] **多地址竞速**（`connectWithRace`）：按 `endpoints[]` 依次发起，相邻候选间隔
      250ms，**首个成功者胜出**并报告是哪个地址答应的；全部失败时抛出**逐个列出**
      失败原因的错误，而不是静默挂起。参数 `timeoutMs=2500` / `staggerMs=250`
- [x] **断线自动重连**（`reconnectLoop`）：退避 500/1000/2000/4000/8000ms，
      每轮都按当前 `endpoints[]` **重新竞速**（断线后不能假定上一个地址还活着）
- [x] **重入语义**：重连后**重做准入**拿新令牌（令牌一次性且绑定连接，新连接天然没有），
      再 `joinGroup` → 最后才 `joinChannel`。**信令面是权威，媒体面跟随**
      ——对应 `rejoin_channel_on_xmpp_join_success_`
- [x] **不重复采集**：重连保留本地流，只重建发布端；否则会开出第二条摄像头轨
- [x] **「离开会议」不触发重连**：`state.leaving` 标志，主动退出与被踢都关掉重连
- [x] **状态栏**：`（已断开）` 标记、胜出地址、`state.reconnects` 计数
- [x] **订阅清理**：对端重连后连接 id 变了，旧订阅 PC 若不清理会一直挂着
      （`+N 路订阅` 虚高、peer 连接泄漏）

**验证**（182/182 单测 + `tools/phase11-e2e.mjs` 双实例实测）：

| # | 断言 | 结果 |
|---|---|---|
| 单测 | rooms 重入语义 6 个（新增） | ✅ 176 → 182 |
| 1 | 服务端下发的是**候选地址列表** | ✅ `["ws://127.0.0.1:9369","ws://192.168.31.91:9369"]` |
| 2 | 竞速跳过死地址、落在活地址上 | ✅ 首项 `127.0.0.1:59311` 超时被跳过 |
| 3 | 全部候选皆死 → 逐个列出原因，不静默 | ✅ `所有信令地址均不可用：…59311 连接超时；…59312 连接超时` |
| 4 | 强断 socket → 页面**自己恢复** | ✅ `reconnects: 1`，身份与地址保持不变 |
| 5 | 重连确实重做了准入（令牌重新签发） | ✅ `identity kept, token re-issued` |
| 6 | 媒体重建，远端画面恢复 | ✅ `remote videoWidth: 640` |
| 7 | 对端看到回归，且**没有堆积旧订阅** | ✅ `B subs: 1`（两人会议本该是 1） |
| 8 | 主动离开**不**触发重连 | ✅ A 正常导航回首页 |
| 回归 | phase8 / 9 / 10 三个 e2e | ✅ 全过 |

**Phase 11 踩的坑（记录备查）**：
- **「连接」和「采纳」必须分开**：第一版让 `connectOnce` 直接 `adoptSocket`，
  结果竞速过程中的**投机 socket 把真实连接顶替了**。症状很隐蔽——订阅数从
  `+1` 变成 `+3`（同一发布者被反复订阅），但页面看起来一切正常。
  修法：`connectOnce` 只开连接并返回原始 ws，由调用方对**胜出者**调 `adoptSocket`；
  e2e 补了「探针不得替换真实连接」的断言
- **不能靠采样「现在是断的」来断言重连**：环回重连只要 500ms，采样时早就恢复了，
  断言随机失败。改用 `state.reconnects` 计数——确定性，且证明**恢复动作真的跑过**
- **订阅 PC 必须随成员离场清理**：对端重连 = 旧连接 id 死亡 + 新 id 入群，
  客户端若只按 connId 建索引就永远留着旧的。`pruneSubscriptions()` 在每次渲染时
  按「发布者是否还在成员表里」清理；快照总是带全量成员表，所以判断是可靠的
- 令牌一次性这条约束在这里才显出价值：它让「重连必须重做准入」变成**服务端强制**，
  而不是客户端自觉

**架构决策记录**：
- **竞速与重连是两件事**：竞速治「地址不对」，重连治「连接断了」。后者不能假设
  前一个地址还有效，所以每轮重连都重新竞速
- **重入不是原地修补**：旧 socket 上的 PC 全部丢弃，重新走一遍准入→入群→建频道。
  宁可重来也不做半吊子恢复——这也是信令面权威的直接推论
- 角色按连接而非按人：重连后回到参会者。这条与 WeMeet 的实际行为未验证（属 UNKNOWN），
  但符合它「一切状态经信令面广播」的形态，已在 docs/09 §6.1 注明

---

## 里程碑与工期

| Phase | 内容 | 工期 | 累计 |
|---|---|---|---|
| 0 | 地基 | 0.5d | 0.5d |
| 1 | 模块系统 | 1.5d | 2d |
| 2 | 扩展点/懒加载 | 1d | 3d |
| 3 | 服务/多进程 | 1.5d | 4.5d |
| 4 | 桥与安全 | 1d | 5.5d |
| 5 | 资源 | 1d | 6.5d |
| 6 | 会议 Demo | 2.5d | 9d |
| 7 | 打磨 | 2d | 11d |
| 8 | 真实双人通话（媒体栈逆向映射） | 2d | 13d |
| 9 | 会中控制面完整化（角色 + 权限 + §7 全部动词） | 2d | 15d |
| 10 | 业务面（join_meeting 请求/响应 + MediaConfig 协商 + 等候室） | 2d | 17d |
| 11 | 接入韧性（多地址竞速 + 断线自动重连重入） | 1.5d | 18.5d |

> 工期按"AI 辅助、单人、每天有效 6–8 小时"估算，仅作排期参考。

## 依赖与环境注意

- **磁盘**：D 盘仅剩 **29 GB**。`npm install` Electron 约 1–1.5 GB（含 electron 二进制），加构建产物预计 3–5 GB，可容纳但要留意。建议项目放 D 盘但清理无关目录
- **网络**：Electron 二进制从 GitHub/npm 下载，国内可能需要镜像（`ELECTRON_MIRROR`）
- **原生模块**：better-sqlite3 需要 node-gyp + MSVC。本机有 VS 2019 + Win SDK 10.0.19041，理论上可用；若失败可换 `sql.js`（WASM）规避编译
- **签名**：开发阶段不需要；分发阶段需要代码签名证书

## 明确不做

- 不复刻注入/反注入守卫（商业保护，非架构）
- 不对接腾讯服务端 / 不做协议互通
- 不还原国密算法
- 不复制任何 WeMeet 资源文件、图标、文案
