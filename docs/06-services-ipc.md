# 06 · 服务宿主、进程模型与 IPC

> 样本：`resources/raw/services.config.json`、`wemeet_process.dll`、`wemeet_base.dll`、`client_extension.dll`、`libmuxer.dll`
> 标注：`OBSERVED` / `INFERRED` / `UNKNOWN`

---

## 1. 服务宿主表 `services.config.json`

`OBSERVED`（`resources/raw/services.config.json`）

```jsonc
[
  { "module_name": "cooperation", "host_name": "cooperation",
    "run_type": "instant",
    "services": ["ppt_detect"] },

  { "module_name": "utility", "...": "...",
    "services": ["screenshare_dxgi_detector", "system_open"] },

  { "module_name": "xmagic", "...": "...", "services": ["..."] },

  { "module_name": "zipper", "host_name": "app",
    "run_type": "instant",
    "services": ["zipper"] }
  // ...
]
```

### 字段语义

| 字段 | 含义 |
|---|---|
| `module_name` | 声明该服务的模块 |
| `host_name` | 服务实际运行在哪个宿主进程（模块名或 `app`） |
| `run_type` | `"instant"`（`INFERRED`：立即实例化，区别于懒实例化的其他值） |
| `services[]` | 服务名列表 |

**这是"服务归属决定进程归属"的声明式配置** —— 把"这段逻辑跑在哪个进程"从代码里挪到了数据里。

`INFERRED`：`host_name` 指向的值对应模块/进程域名（`lumos_process` 是默认域，见 02 §4.3）。结合 `wemeet_process.dll` 的 `--module <name> --process_model <model>`，可以推断服务按 `host_name` 被调度到对应模块宿主进程。

`tasks.config.json` 是桩文件（`OBSERVED`）。

## 2. 进程模型

### 2.1 模块宿主

`OBSERVED`（`wemeet_process.dll`）

**导出**：

```
CreateWMModule      DestroyWMModule
CreateWMProcess     DestroyWMProcess
```

**命令行开关**：

```
--module <name>
--process_model <model>
```

**日志词汇**（源文件 `wemeet_process_impl.cc`、`wemeet_rc_addin_process_impl.cc`）：

```
ModuleType: 
IsIsMultiProcessModel:        (sic，双 Is)
ModulePath: 
ProcessModel: 
SchemeUrl: 
check qt loop result: single process model
is only support in multi process model, but current is single process model
Module config not found: 
load module 
Module load failed: 
OnProcessCreated, pid: 
OnProcessExit, pid: 
create rc addin process success
request killprocess, not impl
```

**类**：

```
WMModuleImpl        WMProcessImpl
WMRemoteControlAddinProcessImpl
BaseProcessImpl     ProcessModule
ProcessParam        ProcessVerify
ProcessLooper       ProcessQueueForQt
ProcessMessageQueue ProcessLock
```

### 2.2 语义

`INFERRED`

- 应用是**模块宿主**：每个 UI 模块（home / inmeeting / login / …）可以
  - **in-process** 加载，或
  - **spawn 成子进程**，由 `--process_model`（single / multi）选择
- 子进程用 `--module <name> --process_model <…>` 启动，并接收它应渲染的 **scheme URL**
- `check qt loop result: single process model` 暗示：单进程模式下，Qt 事件循环被多个模块共享；多进程模式下每个模块有独立 Qt 循环
- `WMRemoteControlAddinProcessImpl` 表明存在**专用附加进程**类型（远程控制）
- `request killprocess, not impl` —— 某路径的关闭请求未实现（开发中的痕迹）

### 2.3 基础原语（`wemeet_base.dll`）

`OBSERVED`

```
base::processing::Process
CreateSubProcess(Request, Looper, …, Delegate)
OnProcessCreated / OnProcessExit
base::threading::LooperThread
InitializeLoopers(LooperName, LoopersOption)
```

## 3. IPC：libuv 命名管道

### 3.1 传输层

`OBSERVED`（`wemeet_base.dll`，offset ~3,704,000）

源文件：

```
sdk\base\core\processing\ipc_pipe_server.cc
sdk\base\core\processing\ipc_pipe_client.cc
sdk\base\core\processing\ipc_process.cc
sdk\base\core\processing\ipc_message_impl.cc
```

字面量：

```
\\.\pipe\
ipc server start:
ipc_pipe_server
uv_pipe_ is null
```

→ **基于 libuv 的 Windows 命名管道**。

### 3.2 消息协议

`OBSERVED`

`ipc_message_impl` 暴露：

```
Encode / Decode
ReadByte / ReadInt32 / ReadUInt32 / ReadUInt64 / ReadString
body_len
```

`INFERRED`：自定义二进制帧协议（类型化的 TLV/顺序编码），不是 JSON。`body_len` 暗示长度前缀帧。

### 3.3 管道名实例

`OBSERVED`

| 管道 | 出处 | 用途 |
|---|---|---|
| `\\.\pipe\<buz_ipc_pipe_name>` | `client_extension.dll` | 业务 IPC（名字来自配置键） |
| `\\.\pipe\bugly_%s_%s` | `client_extension.dll` | 崩溃上报通道 |
| `\\.\pipe\xcast..%s%s` | `libmuxer.dll` | 媒体/子进程通道 |
| `\\.\pipe\qt-%lX-%X` | `Qt6Core.dll` | QProcess stdio |

相关源文件/键：

```
client_extension.dll:  buz_ipc_pipe_name  --no-rate-limit  --monitor-self
libmuxer.dll:          platform_channel_open  platform_channel_win.c
```

### 3.4 明确不存在的机制

`OBSERVED`（0 命中）

- 应用与 Chromium 之间的 **Mojo**（Mojo 只在 Chromium 自己的进程树内部）
- 自定义 **WM_** 窗口消息（只有标准 `WM_DISPLAYCHANGE`/`WM_DPICHANGED`/`WM_SHOWWINDOW`/`WM_DPICHANGED_AFTERPARENT`）
- **WM_COPYDATA**

注意：`wemeet_process.dll` 调用 `ChangeWindowMessageFilter` —— 用于跨进程窗口消息的 UIPI 白名单，说明**有**跨进程窗口消息（DPI/显示变化广播），但不是协议通道。

## 4. 完整进程拓扑（推断）

```
                    wemeetapp.exe (launcher, 注入 wemeet.dll)
                              │
              ┌───────────────┼─────────────────┐
              │               │                 │
        主进程 (lumos_process)  模块宿主进程们      附加进程
              │               │                 │
     AppModule::Run()   --module X             WMRemoteControlAddinProcess
              │         --process_model multi
              │               │
     ┌────────┼────────┐       │
     │        │        │       │
  Qt6 主窗口  各模块   IPC管道   │
     │                 │       │
     │        ┌────────┴───────┴────────┐
     │        │  \\.\pipe\buz_ipc_*     │   业务
     │        │  \\.\pipe\xcast..*      │   媒体
     │        │  \\.\pipe\bugly_*_*     │   崩溃
     │        └─────────────────────────┘
     │
     └─ TBS 引擎 (WeMeetWebCore.dll, 同进程)
            ├─ Chromium renderer 子进程
            ├─ Chromium gpu 子进程
            ├─ Chromium network 子进程
            └─ crashpad-handler
```

`OBSERVED` 部分：TBS 的 Chromium 子进程开关、模块宿主机制、管道名。
`INFERRED` 部分：拓扑连线与"模块宿主进程们"的数量 —— 具体哪些模块跑在独立进程 `UNKNOWN`（由运行时配置决定）。

## 5. 辅助进程

`OBSERVED`

| 进程 | 大小 | 用途 |
|---|---|---|
| `WeMeetCrashHandler.exe` | 2,987,560 | 崩溃捕获主进程 |
| `CrashpadHandlerExtension.exe` | 343,600 | Crashpad 扩展 |
| `TranscodeBridge.exe` | 191,528 | 转码桥 |
| `WMExternal.exe` | 385,064 | 外部进程代理 |
| `XnnExternal.exe` | 418,992 | XNN 外部进程 |
| `DeltaUpgradeHelper.exe` | 8,039,444 | 增量升级 |
| `OutlookAddinUpgradeHelper.exe` | 2,629,680 | Outlook 插件升级 |
| `WeMeetRepair.exe` | 952,208 | 修复 |
| `WeMeetUninstall.exe` | 1,670,832 | 卸载 |
| `modules/cooperation/convert_tmr/ConvertTmrHelper.exe` | 333,872 | TMR 转换（唯一在子模块里的 exe） |
| `virtualaudio/Devcon.exe` | 683,056 | 驱动安装 |
| `virtualdisplay/WMVirtualDisplayInstall/Uninstall.exe` | 196,136 / 164,904 | 虚拟显示器安装 |

## 6. 复刻映射

| WeMeet | Electron 复刻 |
|---|---|
| `services.config.json` 服务宿主表 | 同形状 `services.json`：`[{module, host, runType, services[]}]` |
| `CreateWMProcess` + `--module` + `--process_model` | `utilityProcess.fork()`（Electron 官方多进程 API），子进程带 `--module` 参数 |
| single / multi process model | 主进程内联服务 vs `utilityProcess` 隔离，配置切换 |
| libuv 命名管道 `\\.\pipe\<name>` | Node `net.createServer` + `\\\\.\\pipe\\<name>`（libuv 同一套） |
| `ipc_message_impl` 自定义帧 | 结构化 `MessagePort`/`postMessage`，或 MessagePack/protobuf 帧协议 |
| `ProcessLooper` / LooperThread | Worker 线程 + 消息循环 |
| `WMRemoteControlAddinProcessImpl` 专用进程 | 独立 `utilityProcess` 类型 |
| Chromium 子进程（自动） | Electron 自动处理 |
| Crashpad | `crashReporter` API |

详见 [07-electron-design.md](07-electron-design.md)。
