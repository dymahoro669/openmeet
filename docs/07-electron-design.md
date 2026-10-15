# 07 · Electron + TypeScript 复刻设计

> 本文档是**自研工程设计**，不是对 WeMeet 代码的复刻。
> 只复用从静态分析得出的**架构模式与契约形状**（见 01–06）。
> 不复制腾讯任何代码、资源、签名或协议实现。

---

## 0. 设计立场

WeMeet 的架构可以拆成 6 个可复用的模式：

| # | 模式 | 来源 |
|---|---|---|
| P1 | **版本化运行时 + 瘦启动器** | 01 §1 |
| P2 | **Manifest 驱动的模块系统**（声明路由/贡献项/懒加载/构建过滤） | 03 |
| P3 | **一组一包 + 统一生命周期**（Activate/Deactivate + 注册表） | 03 §7 |
| P4 | **Scheme 路由**（`scheme://area/page`，带 exported/platform 语义） | 03 §3 |
| P5 | **扩展点 + 贡献**（VS Code 式 DI） | 03 §4 |
| P6 | **声明式服务宿主 + 命名管道 IPC** | 06 |

这 6 个模式都可以在 Electron + TS 里无损表达。WeMeet 用 Qt6 做原生 UI 是历史选择，不是模式的一部分。

## 1. 项目命名与栈

- **项目名**：`openmeet`（占位，可改）
- 栈：Electron + TypeScript + Vite（或 esbuild）+ Vitest
- 包管理：npm workspaces（monorepo，天然对应"一组一包"）
- Node：本机 v24.13.0 ✅

## 2. 工程结构

```
openmeet/
├── package.json                     npm workspaces
├── tsconfig.base.json
├── turbo.json  (或 nx.json)         任务编排
│
├── packages/
│   ├── kernel/                      ★ 核心：模块系统 + 路由 + 扩展点
│   │   ├── src/
│   │   │   ├── manifest/            manifest schema + 加载 + 校验
│   │   │   │   ├── schema.ts        ← 03 §2.2 的 TS 类型
│   │   │   │   ├── validate.ts      用 zod/ajv 校验
│   │   │   │   └── loader.ts        扫描 modules/**/manifest.json
│   │   │   ├── module/              模块生命周期
│   │   │   │   ├── types.ts         Module 接口
│   │   │   │   ├── registry.ts      激活/停用/懒加载
│   │   │   │   └── activation.ts    activation_events 引擎
│   │   │   ├── router/              scheme 路由
│   │   │   │   ├── router.ts        前缀 + 精确匹配
│   │   │   │   ├── scheme.ts        解析/校验/白名单
│   │   │   │   └── protocol.ts      app:// protocol handler
│   │   │   ├── di/                  扩展点
│   │   │   │   ├── points.ts        ExtensionPointRegistry
│   │   │   │   └── contribute.ts    贡献注册/查询
│   │   │   ├── services/            服务宿主
│   │   │   │   └── host.ts          services.json 调度
│   │   │   ├── ipc/                 命名管道/多进程
│   │   │   │   ├── pipe.ts          \\.\pipe\ 服务端/客户端
│   │   │   │   └── frame.ts         帧协议
│   │   │   ├── events/              事件总线
│   │   │   └── index.ts
│   │   └── package.json
│   │
│   ├── shell/                       主进程（启动器 + 宿主）
│   │   ├── src/
│   │   │   ├── main.ts              入口
│   │   │   ├── launcher.ts          版本选择/多实例
│   │   │   ├── window.ts            BrowserWindow 管理
│   │   │   └── preload.ts           contextBridge
│   │   └── package.json
│   │
│   ├── bridge/                      ★ JS↔Native 桥（对应 WeMeetWebBroker + jsbridge）
│   │   ├── src/
│   │   │   ├── expose.ts            contextBridge 封装
│   │   │   ├── namespaces/          bridge.<domain> 插件
│   │   │   │   ├── common.ts
│   │   │   │   ├── app.ts
│   │   │   │   ├── meeting.ts
│   │   │   │   ├── device.ts
│   │   │   │   ├── media.ts
│   │   │   │   ├── navigate.ts
│   │   │   │   └── ui.ts
│   │   │   ├── whitelist.ts         API 白名单（对应 CheckJsApi）
│   │   │   └── security.ts          URL allowlist
│   │   └── package.json
│   │
│   └── resources/                   资源系统
│       ├── src/
│       │   ├── locale.ts            i18n（对应 module.res）
│       │   ├── qualifiers.ts        限定符匹配（对应 nxres/resources.fb）
│       │   └── index.ts
│       └── package.json
│
├── apps/
│   └── desktop/                     ★ 应用装配
│       ├── modules/                 ★ 功能模块（对应 modules/）
│       │   ├── core/                group：core
│       │   │   ├── package.json
│       │   │   └── src/index.ts     activate()/deactivate()
│       │   ├── home/                group：home
│       │   │   ├── package.json
│       │   │   └── modules/
│       │   │       ├── settings/    manifest.json + src/ + assets/
│       │   │       ├── schedule/
│       │   │       └── history/
│       │   ├── inmeeting/           group：inmeeting
│       │   ├── cooperation/         group：cooperation
│       │   └── built_in_apps/       group：built_in_apps
│       ├── resources/
│       │   ├── manifest.json        根 "app" 模块
│       │   ├── strings.json         应用级 i18n
│       │   ├── services.json        服务宿主表
│       │   └── raw/                 模型/媒体/配置
│       └── package.json
│
└── tools/
    ├── manifest-check/              构建期校验所有 manifest
    └── exclude-build/               构建期按 channel/platform 过滤
```

## 3. 核心类型定义

### 3.1 Manifest（对应 03 §2.2）

```ts
// packages/kernel/src/manifest/schema.ts
export type Platform =
  | 'desktop' | 'mobile' | 'android' | 'ios' | 'linux' | 'win' | 'macos';

export interface SchemeEntry {
  /** 如 "openmeet://page/settings" */
  name: string;
  /** 跨模块/跨进程可调用。缺省 false */
  exported?: boolean;
  platform?: Platform[];
}

export interface ContributeItem {
  /** 如 "ai_summary:extension:inmeeting.topbar.status" */
  extension: string;
  platform?: Platform[];
  support?: Platform[];
}

export interface ActivationEvent {
  event: string;              // "scene:trigger"
  platform?: Platform[];
}

export interface ExcludeBuild {
  channel?: string[];         // ['internal','sdk','overseas']
  platform?: Platform[];
}

export interface ModuleManifest {
  name: string;
  /** 资源目录键，如 "settings_module" */
  path: `${string}_module`;
  version: string;
  group: string;
  dependencies?: { runtime?: string };
  schemes: SchemeEntry[];
  description?: string;
  contributes?: Record<string, ContributeItem[]>;
  /** 本模块拥有的扩展点 */
  contributesid?: string[];
  activation_events?: (string | ActivationEvent)[];
  activation_app_model_events?: { model_type: number; event_id: number[] }[];
  exclude_build?: ExcludeBuild[];
  commands?: string[];
  auto_load?: number;
}
```

### 3.2 模块接口（对应 WMModule vtable）

```ts
// packages/kernel/src/module/types.ts
export interface ModuleContext {
  /** 模块资源根目录（对应 <name>_module/） */
  resourceDir: string;
  /** 能力接口：窗口、存储、事件、IPC */
  window: WindowApi;
  storage: StorageApi;
  events: EventBus;
  ipc: IpcApi;
}

/** 对应 wemeet_process::WMModule 的虚表语义 */
export interface Module {
  /** 对应 vtbl+0x08 Initialize()，0==成功 → 这里 0 或 void+throw */
  init(ctx: ModuleContext): Promise<void> | void;
  /** 对应 vtbl+0x58 Process() */
  processName(): string;
  /** 对应 vtbl+0x60 Type() */
  moduleType(): string;
  /** 对应 vtbl+0x68 Run(int,int,int) */
  run?(...args: number[]): void;
  /** 对应 DestroyWMModule —— 显式清理 */
  dispose?(): void;
}

/** group 包导出（对应 group DLL 的 Activate/Deactivate + __register_*） */
export interface GroupPackage {
  activate(reg: Registry): void;
  deactivate(reg: Registry): void;
}

/** 对应 __register_nx_entry_<Name>_<module> */
export interface Registry {
  registerEntry(name: string, factory: EntryFactory): void;
  registerWidget(name: string, factory: WidgetFactory): void;
}
```

## 4. 模块加载器

### 4.1 对应关系

| WeMeet (`FUN_14007e330`) | 复刻 |
|---|---|
| `GetModuleHandleA("wemeet_process.dll")` | 已加载模块缓存（Map） |
| `LoadLibraryExW(path)` | 动态 `import()` |
| `GetProcAddress("CreateWMModule")` | 检查命名导出 `createModule` |
| `GetProcAddress("DestroyWMModule")` | 检查可选导出 `destroyModule` |
| `shared_ptr<WMModule>(obj, deleter)` | 实例 + `dispose()` 由注册表持有 |
| 失败 → `0x80070005` | 抛 `ModuleLoadError`，带原因码 |

### 4.2 实现

```ts
// packages/kernel/src/module/loader.ts
export type ModuleLoadErrorReason =
  | 'not-found'          // 对应 GetModuleHandle/LoadLibrary 失败
  | 'missing-factory'    // 对应 "find CreateWMModule func failed"
  | 'missing-dispose'    // 对应 "find DestroyWMModule func failed"
  | 'factory-failed';

export class ModuleLoadError extends Error {
  constructor(public reason: ModuleLoadErrorReason,
              public moduleName: string,
              public cause?: unknown) { super(`load ${moduleName}: ${reason}`); }
}

export interface ModuleFactory {
  createModule(kind: number, param: unknown): Module;
  destroyModule?(m: Module): void;
}

const cache = new Map<string, ModuleFactory>();

/** 对应 GetModuleHandleA —— 先查缓存 */
async function resolveLoaded(name: string): Promise<ModuleFactory | null> {
  return cache.get(name) ?? null;
}

/** 对应 LoadLibraryExW + 两次 GetProcAddress */
export async function loadModule(moduleDir: string): Promise<ModuleFactory> {
  const manifest = await readManifest(moduleDir);          // manifest.json
  const id = `${manifest.group}/${manifest.name}`;

  const cached = await resolveLoaded(id);
  if (cached) return cached;

  let mod: Record<string, unknown>;
  try {
    // path 字段指向入口（WeMeet 里是编译进 group DLL 的 <name>_module）
    mod = await import(/* @vite-ignore */ resolveEntry(moduleDir, manifest.path));
  } catch (e) {
    throw new ModuleLoadError('not-found', id, e);
  }

  if (typeof mod.createModule !== 'function')
    throw new ModuleLoadError('missing-factory', id);

  const factory: ModuleFactory = {
    createModule: mod.createModule as any,
    destroyModule: typeof mod.destroyModule === 'function'
      ? (mod.destroyModule as any) : undefined,
  };
  cache.set(id, factory);
  return factory;
}

/** 对应 FUN_14007ffe0 的 bootstrap 序列 */
export async function bootstrapModule(
  factory: ModuleFactory, ctx: ModuleContext, kind: number, param: unknown
): Promise<void> {
  let instance: Module | null = null;
  try {
    instance = factory.createModule(kind, param);
  } catch (e) {
    throw new ModuleLoadError('factory-failed', 'module', e);   // → 0x80070005 语义
  }

  const [type, process] = [instance.moduleType(), instance.processName()];
  log('---- Load module finish ----', { type, process });       // 对应两条日志

  try {
    await instance.init(ctx);                                    // vtbl+0x08
    await instance.run?.();                                      // vtbl+0x68
  } catch (e) {
    log('Module load failed', e);
    throw e;
  }
}
```

## 5. Scheme 路由器

### 5.1 对应关系

| WeMeet | 复刻 |
|---|---|
| `SetScheme@WeMeetApp` | `SchemeRegistry.register(manifest)` |
| 前缀匹配 `wemeet://page/` + 精确匹配 | 同策略 |
| `exported` 语义 | `SchemeEntry.exported`，跨模块调用需 true |
| `CheckLawfulScheme` + `SchemeAllowList` | `isLawfulScheme()` + allowlist 正则 |
| `HandleWebViewScheme → CommonNavigate` | `Router.navigate(scheme)` → 打开窗口或 WebContentsView |
| `ModuleSchemeInfo`（scheme→窗口绑定） | `WindowBinding { scheme, windowSpec }` |
| `wemeet://page/nxui/*` 通用窗口 | `openmeet://page/shell/*` 通用窗口（alert/toast/dialog） |

### 5.2 实现

```ts
// packages/kernel/src/router/router.ts
const SCHEME = 'openmeet';           // 对应 wemeet
const PAGE_PREFIX = `${SCHEME}://page/`;

interface RouteOwner { manifest: ModuleManifest; handler: RouteHandler }
type RouteHandler = (params: URLSearchParams, ctx: NavigateCtx) => Promise<void>;

export class SchemeRouter {
  /** 精确路由表 */
  private exact = new Map<string, RouteOwner>();
  /** 前缀路由表（对应 "wemeet://page/" 通配注册） */
  private prefixes: { prefix: string; owner: RouteOwner }[] = [];

  /** 对应 SetScheme@WeMeetApp —— 模块激活时调用 */
  register(manifest: ModuleManifest, handler: RouteHandler): void {
    for (const s of manifest.schemes) {
      const owner: RouteOwner = { manifest, handler };
      if (s.name.endsWith('/')) this.prefixes.push({ prefix: s.name, owner });
      else this.exact.set(s.name, owner);
    }
  }

  /** 对应 CheckLawfulScheme + dispatch */
  async navigate(rawUrl: string, ctx: NavigateCtx): Promise<void> {
    assertLawful(rawUrl);                                  // 对应 CheckLawfulScheme
    const url = new URL(rawUrl);
    const key = `${url.protocol}//${url.host}${url.pathname}`;

    const hit = this.exact.get(key)
      ?? this.prefixes.find(p => key.startsWith(p.prefix))?.owner;

    if (!hit) throw new RouteNotFoundError(key);           // 对应 "Module config not found"
    if (!hit.manifest.schemes.find(s => s.name === key)?.exported
        && ctx.from !== hit.manifest.name)
      throw new SchemeNotExportedError(key);               // exported 语义

    await hit.handler(new URLSearchParams(url.search), ctx);
  }
}

/** 对应 [web security util] raw url hit allowlist */
const ALLOW_RE = [/^https:\/\/[a-z0-9.-]*example\.com$/];
function assertLawful(url: string): void {
  if (url.startsWith(`${SCHEME}://`)) return;
  if (!ALLOW_RE.some(r => r.test(url)))
    throw new UnlawfulUrlError(url);
}
```

### 5.3 注册为 Electron protocol

```ts
// apps/desktop/src/protocol.ts
import { protocol } from 'electron';

protocol.registerSchemesAsPrivileged([
  { scheme: 'openmeet', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// app ready 后：
protocol.handle('openmeet', (req) => {
  const url = new URL(req.url);
  // openmeet://page/settings → 解析到模块资源
  return resolveModuleResource(url);
});
```

## 6. 扩展点（DI）

### 6.1 对应关系

| WeMeet | 复刻 |
|---|---|
| 扩展点 id `[module:]contributes:<domain>.<point>` | 同语法 |
| 贡献项 id `[module:]extension:<domain>.<name>` | 同语法 |
| `contributes{}`（点 → 项数组） | `ExtensionPointRegistry.contribute(pointId, item)` |
| `contributesid[]`（声明拥有） | `registry.declare(pointId)` |
| `platform` / `support` 过滤 | 运行时按当前平台过滤 |
| `contributes:app.toolbar: []` 空数组 | 声明兴趣（订阅变更），不贡献 |

### 6.2 实现

```ts
// packages/kernel/src/di/points.ts
export class ExtensionPointRegistry {
  private declared = new Map<string, { owner: string }>();
  private contributions = new Map<string, ContributeItem[]>();
  private listeners = new Map<string, Set<() => void>>();

  /** 对应 contributesid[] */
  declare(pointId: string, ownerModule: string): void {
    this.declared.set(pointId, { owner: ownerModule });
  }

  /** 对应 contributes{point: [item,...]} */
  contribute(pointId: string, items: ContributeItem[], module: string): void {
    const cur = this.contributions.get(pointId) ?? [];
    this.contributions.set(pointId, [...cur, ...items.filter(matchPlatform)]);
    this.listeners.get(pointId)?.forEach(f => f());
  }

  get<T = ContributeItem>(pointId: string): T[] {
    return (this.contributions.get(pointId) ?? []) as unknown as T[];
  }

  /** 对应 "contributes:app.toolbar": [] 的"声明兴趣" */
  onChange(pointId: string, fn: () => void): () => void {
    const s = this.listeners.get(pointId) ?? new Set();
    s.add(fn); this.listeners.set(pointId, s);
    return () => s.delete(fn);
  }
}
```

## 7. JS ↔ Native 桥

### 7.1 对应关系

| WeMeet | Electron 复刻 |
|---|---|
| `window.__wmJSCallNativeTemp.sendMessage(json)` | `contextBridge.exposeInMainWorld('native', ...)` |
| `__tbsRecieveNativeResult__` 全局回调 | `ipcRenderer.invoke()` 返回 Promise |
| `com.wemeet.jsbridge.<domain>` ~24 个命名空间 | `bridge.<domain>` 插件注册 |
| `js2n play/pause/stop` 自定义元素 | `CustomElement` + `attributeChangedCallback` → IPC |
| `CheckJsApi` + api allow list | `Whitelist`：页面源 → 允许的桥方法 |
| `webview_template_service` 池 | `WebContentsView` 池 + preload 预载 |
| URL allowlist 正则 | `will-navigate` / `setWindowOpenHandler` 校验 |

### 7.2 Preload

```ts
// packages/shell/src/preload.ts
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('native', {
  /** 对应 __wmJSCallNativeTemp.sendMessage(json) */
  call: (domain: string, method: string, payload: unknown): Promise<unknown> =>
    ipcRenderer.invoke('bridge:call', { domain, method, payload }),
  /** 对应 __tbsRecieveNativeResult__ 事件通道 */
  on: (event: string, cb: (data: unknown) => void) => {
    const h = (_e: unknown, data: unknown) => cb(data);
    ipcRenderer.on(`bridge:event:${event}`, h);
    return () => ipcRenderer.off(`bridge:event:${event}`, h);
  },
});
```

### 7.3 主进程桥

```ts
// packages/bridge/src/expose.ts
export interface BridgePlugin {
  domain: string;                      // 对应 com.wemeet.jsbridge.<domain>
  methods: Record<string, Handler>;
}

const plugins = new Map<string, BridgePlugin>();

export function registerBridge(p: BridgePlugin): void {
  plugins.set(p.domain, p);
}

/** 对应 CheckJsApi + api allow list */
const whitelist = new Map<string, Set<string>>();   // pageOrigin → Set<domain.method>

export function setWhitelist(origin: string, methods: string[]): void {
  whitelist.set(origin, new Set(methods));
}

ipcMain.handle('bridge:call', async (e, { domain, method, payload }) => {
  const origin = new URL(e.senderFrame.url).origin;
  const allowed = whitelist.get(origin);
  const id = `${domain}.${method}`;

  if (!allowed || !allowed.has(id))
    throw new BridgeDeniedError(origin, id);          // 对应 "api allow list downloadFail"

  const plugin = plugins.get(domain);
  if (!plugin?.methods[method]) throw new BridgeMethodNotFoundError(id);

  return plugin.methods[method](payload, senderContext(e));
});
```

### 7.4 页面侧用法（对比）

```js
// WeMeet
window.__wmJSCallNativeTemp.sendMessage(JSON.stringify({
  load_tag: 'x', js_data_str: JSON.stringify({ domain: 'com.wemeet.jsbridge.app', ... })
}));
// 结果经 window.__tbsRecieveNativeResult__(...)

// 复刻
await window.native.call('app', 'getInfo', { ... });   // Promise
const off = window.native.on('meeting:update', d => ...);
```

## 8. 多进程 + 命名管道

### 8.1 对应关系

| WeMeet | Electron 复刻 |
|---|---|
| `CreateWMProcess` + `--module` + `--process_model` | `utilityProcess.fork(path, [ '--module', name, ... ])` |
| single / multi process model | 配置项：服务在主进程内联，或 fork 到 utilityProcess |
| libuv 命名管道 `\\.\pipe\<name>` | Node `net.createServer({ path: '\\\\.\\pipe\\name' })` —— 同为 libuv |
| `ipc_message_impl` 帧协议 | `MessageChannel`/`postMessage`（结构化克隆），或 msgpackr 帧 |
| `services.config.json` | `resources/services.json` 同形状 |
| `WMRemoteControlAddinProcessImpl` | 按服务类型选择专用 utilityProcess |

### 8.2 服务宿主

```ts
// packages/kernel/src/services/host.ts
export interface ServiceEntry {
  module_name: string;
  host_name: string;               // 'app' 或模块名
  run_type: 'instant' | 'lazy';
  services: string[];
}

export class ServiceHost {
  private procs = new Map<string, UtilityProcess>();

  /** 对应 services.config.json 的调度语义 */
  resolve(entry: ServiceEntry): ServiceEndpoint {
    if (entry.host_name === 'app') {
      // 主进程内联服务
      return inProcessService(entry.services);
    }
    // 对应 --module <name> --process_model multi
    let p = this.procs.get(entry.host_name);
    if (!p) {
      p = utilityProcess.fork(
        entryPointFor(entry.host_name),
        ['--module', entry.host_name, '--process_model', 'multi'],
        { serviceName: entry.host_name });
      this.procs.set(entry.host_name, p);
      p.on('exit', () => this.procs.delete(entry.host_name));   // OnProcessExit
    }
    return pipeService(entry.host_name, entry.services);
  }
}
```

### 8.3 命名管道

```ts
// packages/kernel/src/ipc/pipe.ts
import net from 'node:net';

/** 对应 \\.\pipe\<buz_ipc_pipe_name> —— libuv 同一套 */
export function listenPipe(name: string, onConn: (s: net.Socket) => void): net.Server {
  const server = net.createServer(onConn);
  server.listen(`\\\\.\\pipe\\${name}`);       // 对应 "ipc server start:"
  return server;
}

export function connectPipe(name: string): Promise<net.Socket> {
  return new Promise((res, rej) => {
    const s = net.connect(`\\\\.\\pipe\\${name}`);
    s.once('connect', () => res(s));
    s.once('error', rej);
  });
}
```

## 9. 资源系统

### 9.1 对应关系

| WeMeet | 复刻 |
|---|---|
| `module.res`（"meet" fb，locale 字符串表） | `<module>/i18n/{zh,en,ja}.json`，扁平键 + `{placeholder}` 模板 |
| `Asset/*.rcc`（Qt qres：qss+图） | `<module>/assets/**`，CSS |
| `resources.wres` + `nxres/resources.fb`（aapt） | `<module>/assets/res.json`：逻辑名 → 限定符路径 |
| 限定符目录 `drawable-{dpi,night,en}-v4` | `assets/{default,dark,zh-CN,en}/...` |
| `wemeet.res` 应用级 i18n | `resources/strings.json` |
| `*.pag` | Lottie `.json` |

### 9.2 限定符匹配

```ts
// packages/resources/src/qualifiers.ts
export interface QualifierIndex {
  // 逻辑名 → 候选资源条目
  [logicalName: string]: { path: string; density?: 'mdpi'|'xhdpi'|'xxhdpi';
                           dark?: boolean; lang?: string }[];
}

// Android 规则：限定符不匹配直接淘汰（而非扣分），存活者按
// lang(9/7) > night(4) > density(2) > 无限定(基线) 排序。
export function scoreEntry(entry: ResourceEntry, env: ResourceEnv): number {
  let score = 0;
  if (entry.lang !== undefined) {
    const base = env.lang.split('-')[0]?.toLowerCase() ?? '';
    if (entry.lang.toLowerCase() === env.lang.toLowerCase()) score += 9;
    else if (entry.lang.toLowerCase() === base) score += 7;
    else return -1;                       // 淘汰
  } else score += 3;
  if (entry.dark !== undefined) {
    if (entry.dark !== env.dark) return -1;
    score += 4;
  } else score += 1;
  if (entry.density !== undefined) {
    if (entry.density !== env.density) return -1;
    score += 2;
  }
  return score;
}
```

> 注：本节初稿曾写成"dark 优先于 lang"的加权求和，已按 Android 的实际规则
> 更正为**淘汰制 + locale 优先**（Phase 5 实现时修正，见 docs/08-roadmap.md）。

i18n 的 locale 候选链沿用 WeMeet 的语言码习惯（繁体用 `tc`，docs 04 §1）：

```ts
const LOCALE_ALIASES = { 'zh-TW': ['tc','zh-Hant'], 'zh-HK': ['tc','zh-Hant'], ... };
candidates(locale) = [locale, ...aliases, base, ...同基础语言的 bundle, fallback];
```

## 10. 启动链路（复刻版）

```
apps/desktop/src/main.ts
  │
  ├─ ① 读 launcher 配置：选择版本目录（对应 3.45.10.411/）
  ├─ ② 扫描 resources/manifest.json（根 "app" 模块）→ 注册根 scheme
  ├─ ③ 扫描 apps/desktop/modules/<group>/<name>/manifest.json
  │     → 全部加载进 ManifestRegistry（不激活）
  ├─ ④ 应用 exclude_build 过滤（构建期产物已剔除，运行期再校验）
  ├─ ⑤ 处理 activation_events：
  │     on_startup_finished / launch_scene:* → 立即激活
  │     其余 → 订阅事件总线，命中才 import()
  ├─ ⑥ 激活 = 动态 import(group 包) → activate(reg)
  │     → registerEntry/registerWidget
  │     → registry.register(manifest, handler)  → scheme 就绪
  ├─ ⑦ 分发首个 scheme（如 openmeet://page/main）
  │     → 命中模块（未激活则先激活）
  │     → 创建 BrowserWindow / WebContentsView
  ├─ ⑧ preload 注入 window.native 桥
  ├─ ⑨ 主进程 loadModule() + bootstrapModule()（对应 02 §4.2）
  └─ ⑩ services.json → ServiceHost 按需 fork utilityProcess
```

## 11. 与 WeMeet 的逐项对照总表

| 维度 | WeMeet | 复刻（Electron + TS） |
|---|---|---|
| 启动器 | 原生 exe + Detours 注入 | `main.ts` + 版本目录选择 |
| 模块 ABI | `CreateWMModule` + shared_ptr | 动态 `import()` + `createModule()` 工厂 |
| 模块生命周期 | vtbl `Initialize/Process/Type/Run` | `init/processName/moduleType/run` 接口 |
| 模块分组 | 8 个 group DLL，`Activate/Deactivate` | 5 个 workspace 包，`activate()/deactivate()` |
| 子模块注册 | `__register_nx_widget_*` 导出符号 | `registry.registerEntry(name, factory)` |
| Manifest | 52 个 JSON，14 字段 | 同 schema（TS 类型 + zod 校验） |
| 路由 | 773 个 `wemeet://` scheme | `openmeet://` scheme，同匹配策略 |
| 扩展点 | 50 个 `contributes:` 点 | `ExtensionPointRegistry`，同 id 语法 |
| 懒加载 | 36 种 `activation_events` | 事件总线 + 动态 `import()` |
| 构建过滤 | `exclude_build` channel/platform | 构建期脚本 + 运行期校验 |
| 服务宿主 | `services.config.json` | `services.json` + `ServiceHost` |
| 多进程 | `CreateWMProcess` + `--module` | `utilityProcess.fork()` |
| IPC | libuv 命名管道 + 自定义帧 | Node `net` 命名管道 + MessagePort |
| Web 引擎 | TBS/Chromium 132 + OSR | Electron 自带 Chromium |
| JS 桥 | `__wmJSCallNativeTemp` + 24 命名空间 | `contextBridge` + 域插件 + 白名单 |
| 资源 | "meet" fb / qres / aapt fb | JSON i18n + 限定符索引 |
| 存储 | WCDB (SQLite fork) | better-sqlite3 / electron-store |
| 崩溃上报 | Bugly + Crashpad | `crashReporter` |
| 反注入守卫 | payload.dll 黑名单 + 自杀 | **不复刻**（商业保护） |
| 注入 | Detours + WeMeetInjectKey2025 | **不复刻** |
| 国密/私有协议 | libTencentSM / tquic | **不复刻** |
