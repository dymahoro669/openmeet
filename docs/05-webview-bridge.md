# 05 · Web 引擎（TBS）与 JS 桥

> 样本：`webview/**`、`WeMeetWebCore.dll`、`WeMeetWebBroker.dll`、`wemeet_app_components.dll`
> 方法：字符串提取 + PE 导出/导入表 + RTTI 类名 + REA 反编译
> 标注：`OBSERVED` / `INFERRED` / `UNKNOWN`

---

## 1. 引擎是什么

**结论**：`WeMeetWebCore.dll`（231,867,944 B）是 **Tencent Browsing Service (TBS)** —— 腾讯自己的 CEF 分支，基于 **Chromium 132.0.6834.223**（CEF branch 6834），被重命名为 `Tencent WeMeeting WebView 3.0.0.93`。

### 1.1 版本证据

`OBSERVED`

| 来源 | 值 |
|---|---|
| `webview/chrome_elf.dll` PE 版本资源 | `ProductName="Chromium"`，`ProductVersion=132.0.6834.223` |
| `WeMeetWebCore.dll` 内嵌 UA 串 | `Chrome/132.0.6834.223`（1 处） |
| `WeMeetWebCore.dll` PE 版本资源 | `ProductName="Tencent WeMeeting WebView"`，`Version=3.0.0.93` |
| `WeMeetWebBroker.dll` 内嵌 | `3.0.0.0` @ offset 313944；nlohmann/json `3.3.0` @ 317168 |
| 所有 `.pak` 头 | `05 00 00 00 01 00 00 00` = Chromium pak format v5 |

### 1.2 Tencent 分叉证据

`OBSERVED`

- 源码路径：`..\..\wemeet\tbs\win\core\client_handler.cc`、`tbs_app_render.cc`、`tbs_js_handler.cc`、`tbs_plugin_service_impl.cc`
- 类名：`TBSRenderService`、`TBSWebViewManager`、`ITBSWebViewHandler`、`TBSWebViewHandlerBase`、`TBSOsrWebViewHandler`、`TBSLocalResHandler<T>`、`ITBSURLRequest`、`ITBSURLResponse`、`ITBSCallback`、`ITBSContextMenuHandler`、`ITBSRequestHandler`
- 供应商元数据：`TBS Technologies China`

**`INFERRED`**：这不是从零分叉 —— 是上游 Chromium 132 + 一层薄薄的腾讯 "TBS" client-handler，独立版本化。

### 1.3 webview/ 目录清单

`OBSERVED`

| 文件 | 大小 | 角色 |
|---|---|---|
| `WeMeetWebCore.dll` | 231,867,944 | 浏览器引擎本体 |
| `chrome_elf.dll` | 1,475,120 | CEF 子进程启动辅助 |
| `d3dcompiler_47.dll` | 4,927,664 | D3D HLSL 编译器 10.0.22621.3233 |
| `libEGL.dll` / `libGLESv2.dll` | 500,776 / 7,978,024 | ANGLE 2.1.1 (`0e43b64bddf6`) |
| `vk_swiftshader.dll` + `.icd.json` | 5,330,472 / 106 | SwiftShader 5.0.0 软件 Vulkan |
| `vulkan-1.dll` | 889,896 | Vulkan loader 1.3.301 |
| `resources.pak` | 8,938,056 | Chromium 资源 pak |
| `chrome_100_percent.pak` / `chrome_200_percent.pak` | 679,794 / 1,074,805 | 缩放因子 pak |
| `icudtl.dat` | 10,466,624 | ICU 数据 |
| `snapshot_blob.bin` / `v8_context_snapshot.bin` | 320,614 / 693,457 | V8 快照 |
| `locales/en-US.pak`, `locales/zh-CN.pak` | 523,195 / 529,964 | **只有两个语言** |

## 2. 桥接层 `WeMeetWebBroker.dll`（"TBSPort"）

497,704 B。Qt 适配层，把 TBS 引擎包成 Qt 控件。

### 2.1 PE 导出

`OBSERVED`（解析导出目录）

```
CreateWebHelper       CreateWrapper        DestroyWebHelper
DestroyWrapper        GetAbilityConfigBool GetKernelFileVersion
InitModule            SetAbilityConfigBool SetEnableWinhttpResolver
SetProxyServer        SetRenderCrashConfig SetSandBoxEnable
SetTbsKernelInfo
```

### 2.2 加载方式

`OBSERVED`

- **不**静态 import `WeMeetWebCore.dll`
- 由 `wemeet_app_components.dll` 用 `LoadLibraryW` 动态加载，失败日志：
  `WeMeetWebBroker.dll|LoadLibraryW failed: |; error_code: |CreateWebHelper|get func failed.`
- 导入 `Qt6Core.dll / Qt6Gui.dll / Qt6Widgets.dll` + Win32

### 2.3 内部类（RTTI `.?AV…` 名，offset ~441,768–462,032）

`OBSERVED`

```
ITbsCore / TbsCore              IWebCtrl / QbcoreWebctrl
IWebHelper / WebHelper          QtWebctrlWidget / QtWebctrlWrapper / IWebWidget
OsrRendererBase / OsrRendererQt          ← 离屏渲染进 Qt 控件
WebViewManager / IWebViewManager / WebViewManagerBase<TXBrowsingService>
ITBSWebViewHandler / TBSWebViewHandlerBase / TBSOsrWebViewHandler
ITBSResourceHandler / TBSLocalResHandler<T>
ITBSURLRequest / ITBSURLResponse / ITBSCallback
UICommonObject / ITBSContextMenuHandler / ITBSRequestHandler
WebviewSafeBroker / InitCefData / TBSWebViewDelegate
NativeEventListener / NaviteEventDelegate    (sic，原文拼写)
QAbstractNativeEventFilter 子类            ← 把原生窗口消息泵进 Qt
COM 接口: ITXBrowsingService / ITBSCookieManager / ITBSDispatch / ITBSWebViewHandler
         （COM 仅内部使用，非跨进程）
```

PDB 路径（offset 383920）：

```
D:\qci_workspace\root-workspaces\__qci-pipeline-79209-1\Output\Bin\Release_x64\WeMeetWebBroker.pdb
```

日志源：`TBSPort\common\utils\logger.cc`，tag `[WeMeetWebBroker]`

### 2.4 配置面

`OBSERVED`

| 键 | 用途 |
|---|---|
| `webview_support_gpu` | GPU 支持 |
| `webview_disable_sandbox_fallback` | 沙箱回退 |
| `webview_disable_direct_write` | DirectWrite |
| `webview_enable_page_allocator_retry` | 页分配重试 |
| `webview_enable_devtool` | DevTools 开关 |
| `webview_consume_tab` / `webview_get_init_state` | 标签页/初始化状态 |

请求头注入：`referrer_url`、`tbs_referrer_policy`、`tbs_resource_type`、`tbs_transition_type`

MIME 表含自定义类型：**`application/x-bridge-url`**、`application/x-safari-webarchive`

注册表：`Software\Tencent\Meet\Global\WebKitCache`（Web 缓存根）

### 2.5 明确不存在的东西

`OBSERVED`（0 命中）

- `cefQuery` / `wemeet://` / Mojo / 命名管道 —— 均无
- **结论**：Broker 是**本地嵌入层**，不是 IPC 端点

## 3. JS 桥（真正在 `wemeet_app_components.dll`）

桥的 API 面不在 Broker 里，而在 `wemeet_app_components.dll`。

### 3.1 调用通道

`OBSERVED`

**JS → 原生（单次调用）**，注入的全局对象：

```js
window.__wmJSCallNativeTemp.sendMessage(JSON.stringify(<json>));
```

参数键：`load_tag`、`js_data_str`

**原生 → JS（结果回调）**，在 Broker 里（offset 328839）：

```js
__tbsRecieveNativeResult__
```

`INFERRED`：CEF handler 在原生侧执行完后，通过这个全局把结果回传给 JS。异步结果走这个通道。

### 3.2 命名空间 API

`OBSERVED`（连续字符串块，`wemeet_app_components.dll` offset 20645475–20646051）

```
com.wemeet.jsbridge.common
com.wemeet.jsbridge.openappcontext
com.wemeet.jsbridge.eventmanager
com.wemeet.jsbridge.monitor
com.wemeet.jsbridge.app
com.wemeet.jsbridge.meeting
com.wemeet.jsbridge.openapi
com.wemeet.jsbridge.openapp
com.wemeet.jsbridge.openapppermission
com.wemeet.jsbridge.openmeeting
com.wemeet.jsbridge.openmeetingevent
com.wemeet.jsbridge.device
com.wemeet.jsbridge.ui
com.wemeet.jsbridge.event
com.wemeet.jsbridge.message_channel_service
com.wemeet.jsbridge.media
com.wemeet.jsbridge.embedded
com.wemeet.jsbridge.navigate
com.wemeet.jsbridge.ads.report      (DoAdClick)
com.wemeet.jsbridge.ads.jump
com.wemeet.jsbridge.adentry         (GetMeetingInfo)
com.wemeet.jsbridge.ads.common      (RegisterAdsCommonWebPlugin done)
com.wemeet.jsbridge.ads.cdblock     (GetCdLimitInfo, HandleGetCdTimeInfo)
com.wemeet.jsbridge.certification
com.wemeet.jsbridge.professional
```

**约 24 个命名空间**。注册它们的插件（源码路径 `wemeet\components\webcore\…`）：

```
ui_web_plugin.cc           navigate_web_plugin.cc
meeting_web_plugin.cc      media_web_plugin.cc
event_web_plugin.cc        common_web_plugin.cc
open_app_context_web_plugin.cc   msg_channel_web_plugin.cc
open_meeting_event_web_plugin.cc open_api_web_plugin.cc
open_app_web_plugin.cc     open_app_permission_web_plugin.cc
web_embedded_element_web_plugin.cc
web_tm_player_element.cc   web_tm_live_video_element.cc
precheck_web_interceptor.cc  js_ble_model.cc
```

### 3.3 内嵌自定义元素协议

`OBSERVED`

```
js2n play
js2n pause
js2n stop
```

自定义 HTML 元素 `<tm-player>`、`<tm-live-video>` 用 `js2n <cmd>` 把命令发给原生。

### 3.4 已弃用 API 名（仍在二进制里）

`OBSERVED`

```
kCallJsRegisterEvent or kNotificationJsEvent is deprecated in websdk,
  use WebJsUtil::NotifyJsEvent
SetPropValueByVm has deprecated
AddDelegateParams has deprecated
ShowAlertByVm has deprecated
CheckIsWeMeetUrl has deprecated
OnNavigatorToBrowser has deprecated
```

### 3.5 C++ 侧 ViewModel API

`OBSERVED`（MSVC 导出符号）

`WebCoreViewModel@wemeet` 方法：

```
HandleWebViewScheme      CheckLawfulScheme
CommonNavigate           CheckExternalUrl
GetCurrentUrl            GetRealtimeUrl
GetRouterParams          GetDelegateParams / AddDelegateParams
CheckJsApi               CheckUrlPathForLoading
DispatcherStart
ExternalActionCloseWebView
ExternalActionSetTitle
ExternalActionSetWebviewSize
ExternalActionShowLoading / ExternalActionHideLoading
ExternalActionExportFile
ExternalActionSetImageToClipboard
ExternalActionRevealFolder
InjectJsErrorScript
```

UI 类：`TmDesktopWebview`（Qt）、`NXDesktopWebview`（NX 框架），有同样的生命周期钩子。

### 3.6 模板 webview 推送通道

`OBSERVED`

```js
window.onTemplateDataUpdate && window.onTemplateDataUpdate(<...>);
```

配置键：`template_webview_cookies`

服务类（源文件名）：

```
webview_template_service.cc   ("template service pool init, load templates")
webview_preload_service.cc
jsapi_check_service.cc        ("js api check config", "api allow list downloadFail")
cookie_service.cc
web_open_app_account_service.cc
```

占位符：`$$SDK_ID$$`

### 3.7 桥安全

`OBSERVED`

```
is_use_webcore / used_webcore_business   （JSON 配置键）
"is_use_webcore key config error"
loadSchemeAllowList failed | SchemeAllowList empty
[web security util] raw url hit allowlist
jsapi_check_service.cc  "api allow list downloadFail"
```

`INFERRED`：JS API 有**白名单机制**（`CheckJsApi` + 可下发的 allow list），URL 有 allowlist 校验。

## 4. 前端页面在哪？—— 不在安装包里

`OBSERVED`

- 全目录扫描：**0 个**松散 `.html`/`.js`/`.css` 前端文件
- 44 个 `*.wres`、39 个 `*.rcc` 里 0 处 `<html>`
- 仅有的 HTML 相关字符串都是**远程 URL**：

```
https://meeting.tencent.com/v2/webview/jump-confirmation?
https://meeting.tencent.com/marketplace/authorize.html
https://meeting.tencent.com/v2/webview/modal?lang=en
(.*\.tencentmeeting\.com)$     ← allowlist 正则
(.*\.voovmeeting\.com)$
meeting.sparta.html5.qq.com
```

**`INFERRED`**：Web 层加载的是**远程页面**，通过"template webview 池"（`webview_template_service.cc` / `webview_preload_service.cc`）预热复用。日志：`web_view_controller: template data is not exist`、`is_resouce_from_template`、`template_url`、`preload_data`。

**`UNKNOWN`**：`webview/resources.pak`（8.9 MB）内部是否嵌有 Chromium 自身用的本地 HTML —— payload 已压缩，未解包。

## 5. 引擎是可下载组件

`OBSERVED`（`wemeet_app_components.dll` 字符串）

```
webview\WeMeetWebCore.dll
webview_unzip_time
unzip_webview_path
resource_md5
WebViewCoreDownloadView
:/images/component/webview/download_tbs
tbs_download_unzip
tbs_download_ok
tbs_download_error
```

`INFERRED`：TBS 内核可以随包发布，也可以按需下载/解压 —— 这解释了为什么它是独立版本（`3.0.0.93`）与应用版本（`3.45.10.411`）。

## 6. 与宿主的进程关系

`OBSERVED`

- `WeMeetWebCore.dll` 含完整的 Chromium 多进程开关：`--type=`、`single-process`、`site-per-process`、`renderer-process-limit`、`gpu-process-crash-limit`、`crashpad-handler`、`--no-sandbox`、`--user-data-dir`、`--enable-features=`、`--disable-features=`
- CEF 进程消息：`CefFrameHostImpl::SendProcessMessage`、`TBSRenderService.SendProcessMessage`、`TBSWebViewManager.SendProcessMessage`

**`INFERRED`（中置信度）**：TBS 内核被 **加载进宿主进程**（单个 CEF browser process），Chromium 自己派生 renderer/GPU/network 子进程；`WeMeetWebBroker.dll` 提供 Qt 控件包装与 OSR 合成器。**没有**证据显示存在独立的 broker 进程（Broker 无 Chromium 导入、无内核路径串、无 helper exe 路径串）。

## 7. 复刻映射

| WeMeet | Electron 复刻 |
|---|---|
| TBS/CEF + OSR 合成进 Qt 控件 | 直接用 Electron `BrowserWindow` / `WebContentsView` —— Chromium 原生窗口，无需 OSR |
| `WeMeetWebBroker.dll`（Qt 适配层） | 不需要 —— Electron 已是宿主 |
| `window.__wmJSCallNativeTemp.sendMessage(json)` | `contextBridge.exposeInMainWorld('native', { call: ... })` |
| `__tbsRecieveNativeResult__` 回调 | `ipcRenderer.invoke()` 的 Promise 返回值 |
| `com.wemeet.jsbridge.<domain>` 命名空间 | 桥命名空间 `bridge.<domain>`，按域注册插件 |
| `js2n play/pause/stop` 自定义元素 | `CustomElement` + 属性变化 → IPC |
| `webview_template_service` 池预热 | `WebContentsView` 池 + `preload` 预载 |
| `CheckJsApi` + allow list | 桥白名单：页面域 → 允许的桥方法 |
| URL allowlist 正则 | `will-navigate` / `setWindowOpenHandler` 校验 |
| `webview_enable_devtool` | `webContents.openDevTools()` 开关 |
| 引擎可下载组件 | 不需要（Electron 自带） |

详见 [07-electron-design.md](07-electron-design.md)。
