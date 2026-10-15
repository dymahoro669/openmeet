# 01 · 总体架构

## 1. 目标程序身份

`OBSERVED`

| 项 | 值 | 证据 |
|---|---|---|
| 产品名 | 腾讯会议 / Tencent Meeting | `wemeetapp.exe` VS_VERSION_INFO |
| 版本 | `3.45.10.411` | 同上 |
| 版权 | © Tencent Corporation. All rights reserved. | 同上 |
| 签名 | DigiCert Trusted G4 Code Signing → `Tencent Technology (Shenzhen) Company Limited`，2025 时间戳 | SECURITY 目录 @ file offset `0x145680`，10792 B |
| 架构 | x86_64 PE，10 节区 | PE header |
| 权限 | `requestedExecutionLevel level="asInvoker"`（不要求管理员） | 嵌入 manifest |
| 入口 | SHA-256 `ff22402b97992d212d34175bb6ac5075d4410bb815be33997fefdcabead7f494` | REA open_binary |

安装根目录：

```
D:\Program Files (x86)\Tencent\WeMeet\
├── wemeetapp.exe                 1,343,656 B   启动器（唯一根级 exe）
└── 3.45.10.411\                  835 MB        版本化运行时（190 个文件）
```

**设计要点**：根级只有一个启动器，真实运行时放在以版本号命名的目录里。`OBSERVED`（目录名 `3.45.10.411`）这允许：

- 多版本并存、灰度回滚
- 启动器负责选择版本 → 然后把控制权交给运行时

## 2. 运行时目录布局（835 MB / 190 文件）

`OBSERVED`

```
3.45.10.411/
├── wemeet.dll                      3.5 MB    核心模块（被注入）
├── wemeet_base.dll                 5.6 MB    基础库：进程/线程/Looper/IPC 原语
├── wemeet_process.dll              (含 CreateWMModule/DestroyWMModule/CreateWMProcess/DestroyWMProcess)
├── wemeet_framework.dll           12.6 MB    应用/运行时模块（含 app_module、wemeet_module、ienx_module）
├── wemeet_platform.dll            27.7 MB
├── wemeet_app_components.dll      34.3 MB    含 WebCoreViewModel、TmDesktopWebview、NXDesktopWebview
├── wemeet_app_sdk.dll             22.4 MB
├── wemeetlauncher.dll             —
├── WeMeetWebBroker.dll             0.5 MB    TBS 引擎的 Qt 适配层（"TBSPort"）
├── WeMeetWebCore.dll             231.9 MB    Chromium 132（TBS），重命名
├── webview\                       264 MB    Chromium 全套（pak/icu/v8/ANGLE/SwiftShader/locales）
├── DuiLib.dll                      4.9 MB    直接 UI 库（国产 Qt 扩展）
├── qt_ui_framework.dll             5.3 MB    腾讯 Qt UI 框架层
├── Qt6{Core,Gui,Widgets,OpenGL,OpenGLWidgets,Svg,Xml,StateMachine,Core5Compat}.dll
├── plugins\                                  Qt6 标准插件（platforms/imageformats/iconengines/styles）
│
├── nxui\                                    自研 "NX" UI 框架资源池（app/component/uikit）
├── resources\                               应用级资源：manifest.json / wemeet.res / raw\
│
├── modules\                       ~120 MB   ★ 8 个功能组，51 个功能模块
│   ├── built_in_apps/  home/  inmeeting/  cooperation/
│   ├── relationship/   meetlog/  meetlog_entrance/  miscx/
│   └── <group>/<group>_group.dll  ← 每组一个 DLL，静态包含全组代码
│
├── xcast.dll                      25.1 MB    媒体传输
├── XmagicDll.dll                  73.9 MB    腾讯美颜/图像 SDK
├── TNN.dll                         7.4 MB    推理引擎
├── WCDB.dll                        4.8 MB    微信系 SQLite 封装
├── imsdk.dll                      10.1 MB    IM
├── WWLink.dll                     13.1 MB    链路
├── tquic.dll                       4.6 MB    腾讯 QUIC
├── libTencentSM.dll                2.3 MB    国密 SM2/SM3/SM4
├── skia.dll                        8.3 MB
├── avcodec_wm-61 / avformat_wm-61 / avutil_wm-59 / avfilter_wm-10   FFmpeg 定制版
├── libmuxer / libr264 / libr265decoder / libt265 / xcast_codec / xcast_deepsr_subproc
├── bugly_logger.dll                2.9 MB    崩溃上报
├── WeMeetCrashHandler.exe          3.0 MB
├── CrashpadHandlerExtension.exe    0.3 MB
├── WMExternal.exe / XnnExternal.exe / TranscodeBridge.exe / DeltaUpgradeHelper.exe
├── WeMeetRepair.exe / WeMeetUninstall.exe / OutlookAddinUpgradeHelper.exe
├── virtualaudio\                             签名内核驱动（虚拟麦克风）
└── virtualdisplay\                           虚拟显示适配器
```

## 3. 一个关键认知修正：桌面端不是混合 Web 应用

`OBSERVED`（全目录扫描）

在 `modules/`、`nxui/`、`resources/` 与安装根目录下：

- `.html` / `.js` / `.css` / `.qml` / `.ts` / `.vue` 文件数 = **0**
- 44 个 `*.wres`（ZIP）里 0 处 `<html>`
- 39 个 `*.rcc`（Qt 资源）里 0 处 `<html>`

**结论**：UI 是**纯原生**的 —— Qt6 Widgets + DuiLib + 腾讯自研的 "NX"/"nxui" 声明式控件框架。那 264 MB 的 Chromium 只做一件事：**在需要时把 `meeting.tencent.com` 的远程页面渲染到一个离屏（OSR）的 Qt 控件里**。

这解释了为什么：

- scheme 路由的终点是**原生 NX 窗口**（`ModuleSchemeInfo`），不是 HTML 页面
- webview 是**可下载组件**（`wemeet_app_components.dll` 里有 `WebViewCoreDownloadView`、`tbs_download_unzip` 等下载/解压 UI）
- 资源体系里有一套 Android 风格的 `res/drawable-*` —— 因为 NX 框架是跨端的，桌面端复用了移动端的资源组织和 aapt 工具链

**复刻含义**：如果你用 Electron 复刻，你会得到"天然 web"的 UI；要保留 WeMeet 的**架构形状**，重点是模块系统/路由/IPC/资源，而不是纠结"要不要用原生控件"。

## 4. 启动链路（从双击到主界面）

`OBSERVED`（反编译） + `INFERRED`（流程串联）

```
用户双击 wemeetapp.exe
   │
   ├─ ① PE 加载，CRT 启动 (__scrt_common_main_seh)
   │
   ├─ ② 读取命令行，判定自身身份
   │     param_1[4]==2  → "this WeMeetApp.exe is lancher"（启动器身份）
   │     否则           → "this WeMeetApp.exe not lancher"（被注入目标身份）
   │
   ├─ ③ 读 4 个注册表配置，决定是否启用注入
   │     force_disable_intercept / enable_intercept /
   │     enable_force_disable_intercept / loaded_intercept_module
   │
   ├─ ④ 启用则：加载 wemeet.dll 并注入（Detours），带注入密钥 WeMeetInjectKey2025
   │
   ├─ ⑤ 注册 DLL 加载守卫（非 C:\windows\ 目录的模块全部记日志；
   │     文件名为 payload.dll 的 → 弹窗"检测到非法模块注入" + TerminateProcess）
   │
   ├─ ⑥ 加载 wemeet_process.dll
   │     GetProcAddress("CreateWMModule") → wemeet_process::WMModule*
   │     GetProcAddress("DestroyWMModule") → shared_ptr 自定义删除器
   │     失败 → "LoadWemeetModule failed"，返回 0x80070005 (E_ACCESSDENIED)
   │
   ├─ ⑦ module->vtbl+0x58() → "module process:"（默认 lumos_process）
   │     module->vtbl+0x60() → "module type:"
   │     module->vtbl+0x08() → Initialize()
   │     成功 → module->vtbl+0x68() = AppModule::Run(int,int,int)
   │
   ├─ ⑧ AppModule 内部加载 8 个 group DLL（Activate）
   │     每个 group DLL 注册它静态包含的子模块
   │     每个子模块读取 manifest.json：注册 schemes / contributes / activation_events
   │
   ├─ ⑨ scheme 路由就绪 → 首个 scheme（如 wemeet://page/main）被分发
   │     → 命中某模块 → 激活该模块（若未激活）→ 创建原生 NX 窗口
   │
   └─ ⑩ 需要 web 的页面 → 拉起 TBS 引擎（WeMeetWebCore.dll）
         → OSR 渲染到 Qt 控件
         → 注入 window.__wmJSCallNativeTemp 桥
```

## 5. 进程模型

`OBSERVED`（`wemeet_process.dll` / `wemeet_base.dll` 字符串与导出） + `INFERRED`（语义）

**模块宿主架构**：

- `wemeet_process.dll` 导出 `CreateWMModule` / `DestroyWMModule` / `CreateWMProcess` / `DestroyWMProcess`
- 子进程用 `--module <name> --process_model <model>` 启动，并接收它该渲染的 **scheme URL**
- `--process_model` 支持 `single` / `multi`：日志 `check qt loop result: single process model`、`is only support in multi process model, but current is single process model`
- 基础原语来自 `wemeet_base.dll`：`base::processing::Process`、`CreateSubProcess(...)`、`base::threading::LooperThread`、`InitializeLoopers(...)`

**命名管道 IPC**：

- `wemeet_base.dll`：`sdk\base\core\processing\ipc_pipe_server.cc`、`ipc_pipe_client.cc`、`ipc_process.cc`，`\\.\pipe\`，基于 **libuv**，自定义帧协议 `ipc_message_impl`（Encode/Decode/ReadByte/ReadInt32/.../body_len）
- 其他管道名：`\\.\pipe\xcast..%s%s`（媒体）、`\\.\pipe\bugly_%s_%s`（崩溃）、`\\.\pipe\qt-%lX-%X`（QProcess stdio）
- 配置键：`buz_ipc_pipe_name`

**注意**：应用与 Chromium 之间**没有 Mojo**（0 命中），CEF 的 Mojo 只在 Chromium 自己的进程树内部。

## 6. 服务端依赖（不可复刻的部分）

`OBSERVED`（字符串提取）

```
meeting.tencent.com            主站
conn.wemeet.tencent.com        连接层
quic.conn.wemeet.qq            QUIC 连接
open.work.weixin.qq.com        企业微信开放
type.googleapis.com/           gRPC / protobuf
```

另见：`tquic.dll`、`libTencentSM.dll`（国密）、`imsdk.dll`、`WWLink.dll`、`xcast.dll`。

**结论**：会议的信令、房间状态、成员同步、IM、账号鉴权全部在服务端。客户端是瘦壳 + 采集/编码 + 渲染。逆向客户端得不到服务端，这是"整包克隆"不可行的根本原因之一。

## 7. 与自研复刻的关系

| WeMeet 的东西 | 复刻时要不要 |
|---|---|
| 模块化 + manifest + 扩展点 + 懒加载 | **要**（这是架构核心） |
| scheme 路由（`wemeet://page/...`） | **要**（改个前缀即可） |
| 版本化运行时 + 启动器分离 | **要**（工程实践好） |
| 进程模型（single/multi）+ 命名管道 IPC | **要**（多进程隔离的通用做法） |
| 服务宿主表（services.config.json） | **要**（服务归属清晰） |
| Android 风格资源限定符 | **可选**（web 场景可简化） |
| TBS/CEF 内嵌远程页面 | **不要**（Electron 自带 Chromium） |
| 注入/反注入守卫 | **不要**（商业保护，与架构无关） |
| 国密/私有协议 | **不要**（不可复刻也不该复刻） |
