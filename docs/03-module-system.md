# 03 · 模块系统契约

> 样本：`modules/<group>/<submodule>/manifest.json` × 51，`resources/manifest.json` × 1
> 方法：52 个文件全量统计，逐字段归并
> 全部 `OBSERVED`（直接读文件），标注 `INFERRED` 的为语义解读

---

## 1. 总览

```
resources/manifest.json          ← 根 "app" 模块（app_group），154 个 scheme
modules/
├── built_in_apps/   10 个子模块 + built_in_apps_group.dll (17.7 MB)
├── cooperation/      7 个子模块 + cooperation_group.dll    (18.4 MB)
├── home/            13 个子模块 + home_group.dll           (27.5 MB)
├── inmeeting/       12 个子模块 + inmeeting_group.dll      (20.9 MB)
├── meetlog/          1 个子模块 + meetlog_group.dll        (12.4 MB)
├── meetlog_entrance/ 4 个子模块 + meetlog_entrance_group.dll (3.9 MB)
├── miscx/            1 个子模块 + miscx_group.dll          (0.35 MB)
└── relationship/     3 个子模块 + relationship_group.dll   (13.6 MB)
```

**规则**：

- 一个 group 目录 = 一个 group DLL；**子模块目录里没有任何代码**（唯一例外：`cooperation/convert_tmr/ConvertTmrHelper.exe`，333 KB，是子进程辅助程序，不是模块代码）
- group DLL 静态包含全组所有子模块的代码
- 子模块目录只放**资源**：`manifest.json` + `module.res` + 可选资源包

## 2. Manifest JSON Schema（完整）

统计基础：52 个文件。

### 2.1 顶层字段

| 字段 | 出现率 | 类型 | 语义 |
|---|---|---|---|
| `name` | 52/52 | string | 模块 id，**等于子模块目录名** |
| `path` | 52/52 | string | 恒为 `<name>_module`，是静态编译进 group DLL 的模块对象注册名 |
| `version` | 52/52 | string | 子模块全部 `3.45.10.411`；根模块 `1.0.0.0` |
| `group` | 52/52 | string | 所属功能组目录名；根模块 `app_group` |
| `dependencies` | 52/52 | object | 子模块一律 `{"runtime":"3.45.10.411"}`（版本钉死）；根模块 `{}` |
| `schemes` | 52/52 | array | 该模块处理的 URL 路由 |
| `description` | 52/52 | string | UTF-8 中文（多数），可为空串 |
| `contributes` | 50/52 | object | 扩展点 → 贡献项（根模块有，49 个子模块有） |
| `exclude_build` | 35/52 | array | 构建过滤条件 |
| `activation_events` | 33/52 | array | 懒加载触发器 |
| `activation_app_model_events` | 18/52 | array | 数值型模型/事件触发器 |
| `contributesid` | 4/52 | array | 本模块**声明拥有**的扩展点 id |
| `commands` | 5/52 | array | 仅 `built_in_apps/caption` 非空（4 项）；`appbox`/`web_share`/`advertisements`/`company_contacts` 为空数组 |
| `auto_load` | 1/52 | int | 仅 `meetlog/quick_record`，值 `2` |

### 2.2 完整 JSON Schema（Draft 2020-12）

```jsonc
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "wemeet-module-manifest",
  "type": "object",
  "required": ["name", "path", "version", "group", "dependencies",
               "schemes", "description"],
  "additionalProperties": false,
  "properties": {
    "name":       { "type": "string", "minLength": 1 },
    "path":       { "type": "string", "pattern": "^[a-z0-9_]+_module$" },
    "version":    { "type": "string" },
    "group":      { "type": "string" },
    "description":{ "type": "string" },
    "dependencies": {
      "type": "object",
      "properties": { "runtime": { "type": "string" } },
      "additionalProperties": false
    },
    "schemes": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["name"],
        "properties": {
          "name":     { "type": "string" },           // 如 "wemeet://page/setting"
          "exported": { "type": "boolean" },          // 缺省 false
          "platform": { "type": "array",
                        "items": { "enum": ["OS_IOS","OS_ANDROID","OS_DESKTOP","OS_MOBILE","OS_LINUX","OS_WIN","OS_MACOSX"] } }
        }
      }
    },
    "contributes": {
      "type": "object",
      "additionalProperties": {                        // key = 扩展点 id
        "type": "array",
        "items": {
          "type": "object",
          "required": ["extension"],
          "properties": {
            "extension": { "type": "string" },
            "platform":  { "type": "array", "items": { "type": "string" } },
            "support":   { "type": "array", "items": { "type": "string" } }  // platform 的同义词
          }
        }
      }
    },
    "contributesid": { "type": "array", "items": { "type": "string" } },
    "activation_events": {
      "type": "array",
      "items": { "anyOf": [
        { "type": "string" },                          // "scene:trigger"
        { "type": "object",
          "required": ["event"],
          "properties": { "event": { "type": "string" },
                          "platform": { "type": "array", "items": { "type": "string" } } } }
      ]}
    },
    "activation_app_model_events": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["model_type", "event_id"],
        "properties": {
          "model_type": { "type": "integer" },
          "event_id":   { "type": "array", "items": { "type": "integer" } }
        }
      }
    },
    "exclude_build": {
      "type": "array",
      "items": {
        "type": "object",
        "minProperties": 1, "maxProperties": 1,
        "properties": {
          "channel":  { "type": "array", "items": { "enum": ["WeWork","Sdk","PrivateSdk","Private","Overseas"] } },
          "platform": { "type": "array", "items": { "enum": ["Linux","iOS","Android","OSX","Windows"] } }
        }
      }
    },
    "commands":   { "type": "array", "items": { "type": "string" } },
    "auto_load":  { "type": "integer" }
  }
}
```

### 2.3 真实样例

`modules/relationship/login/manifest.json`：

```jsonc
{
  "name": "login",
  "path": "login_module",
  "version": "3.45.10.411",
  "dependencies": { "runtime": "3.45.10.411" },
  "group": "relationship",
  "schemes": [
    { "name": "wemeet://page/login", "exported": true }
    // ... 54 个 scheme
  ],
  "exclude_build": [
    { "channel": ["Sdk", "PrivateSdk", "WeWork", "Private"] }
  ],
  "activation_events": ["login:switch_account_init"],
  "description": "登陆"
}
```

`modules/built_in_apps/ai_summary/manifest.json`（含 contributes）：

```jsonc
{
  "name": "ai_summary",
  "path": "ai_summary_module",
  "version": "3.45.10.411",
  "dependencies": { "runtime": "3.45.10.411" },
  "group": "built_in_apps",
  "schemes": [ /* ... */ ],
  "contributes": {
    "contributes:app.toolbar": [],                       // 声明兴趣，不贡献
    "in_meeting:contributes:inmeeting.topbar_addon_apps": [
      { "extension": "ai_summary:extension:in_meeting.topbar_ai_summary_status",
        "platform": ["OS_DESKTOP"] }
    ],
    "meeting_control:contributes:inmeeting.topbar_settings_safety_menu": [
      { "extension": "ai_summary:extension:inmeeting.safety_menu_item_allow_ai_summary" }
    ]
  },
  "activation_events": ["in_meeting_scene:inmeeting.init"],
  "description": "..."
}
```

`modules/home/settings/manifest.json`（含数值触发器）：

```jsonc
{
  "name": "settings", "path": "settings_module",
  "version": "3.45.10.411",
  "dependencies": { "runtime": "3.45.10.411" },
  "group": "home",
  "schemes": [
    { "name": "wemeet://page/setting", "exported": true },
    { "name": "wemeet://page/inmeeting/setting", "exported": true,
      "platform": ["OS_ANDROID", "OS_DESKTOP"] }
    // ... 38 个
  ],
  "activation_app_model_events": [
    { "model_type": 1000028, "event_id": [0,1,2,3,4,5,6,7,8,9,10] },
    { "model_type": 1000008, "event_id": [2] }
  ],
  "description": "会议设置 代理(proxy) 日历(calendar)"
}
```

根模块 `resources/manifest.json` 的差异：

- `name: "app"`，`path: "app_module"`，`version: "1.0.0.0"`，`group: "app_group"`
- `dependencies: {}`
- 无 `exclude_build` / `activation_events` / `activation_app_model_events`
- 154 个 scheme，含通配前缀 `"wemeet://page/"`、`"wemeet://browser"`、`"wemeet://launch"`，甚至 `{ "name": "" }` 兜底

## 3. Scheme（路由）语义

**规模**：773 个 scheme 声明（44 个文件），770 个唯一；全部以 `wemeet` 开头。

**语法**：`<scheme>://<area>/<page...>`

| 前缀 | 用途 | 例 |
|---|---|---|
| `wemeet://` | 主 scheme | `wemeet://page/main`、`wemeet://auth/sso` |
| `wemeet2://` | 少量 | `wemeet2://page/invite/wechat` |
| `wemeet3://` | 少量 | `wemeet3://action/yuanbao_hosting` |

**area 分类**（`INFERRED`，按命名习惯）：

- `page/` — 页面路由（绝大多数）
- `action/` — 动作
- `auth/` — 认证流程
- `chat` / `relay_kit` — 特殊域
- `wemeet://page/nxui/*` — NX 框架通用窗口（`alert`/`toast`/`popover`/`tips`/`bottom_sheet`/`host`/`webview`/`calling`/`system_tray_menu`）

**`schemes[]` 项字段**：

| 字段 | 出现率 | 语义 |
|---|---|---|
| `name` | 773/773 | 必填 |
| `exported` | 541 | `true` 528、`false` 9。**跨模块/跨进程可调用**；缺省 = 内部 |
| `platform` | 14 | 限定平台 |

**路由注册与分发**（`OBSERVED`，来自 PE 导出与字符串）：

- `wemeet.dll` 导出 `?SetScheme@WeMeetApp@@…`、`?GetScheme@WeMeetApp@@…`、`?AdjustScheme@WeMeetApp@@…`，操作 `std::vector<std::string>`
- `wemeet_qt` 有 `?InitChildWindowOprationHandler@…(ModuleSchemeInfo…)`、`?InitIsSchemeVisibleOprationHandler`、`?InitDragWindowRegisterHandler(…ModuleSchemeInfo…)` —— `ModuleSchemeInfo` 携带 scheme → 窗口绑定
- `wemeet_process.dll` 打日志 `SchemeUrl:` 分发模块启动
- Web 侧：`WebCoreViewModel` 的 `HandleWebViewScheme` → `CheckLawfulScheme` → `CommonNavigate`
- 前缀匹配 `wemeet://page/`，其余精确匹配；另有 `SchemeAllowList` / `loadSchemeAllowList failed` 安全白名单

**`UNKNOWN`**：scheme 后缀到 NX 控件注册名的最终绑定表（`__register_nx_entry_NXHome_` 等 ~40 个注册符号是硬编码，还是从某个容器读出）——未解。

## 4. 扩展点 / 贡献（VS Code 式 DI）

这是 WeMeet 模块系统最有价值的设计。

**扩展点 id 语法**：`[<owner-module>:]contributes:<domain>.<point>`

- `contributes:app.toolbar` —— 应用全局
- `in_meeting:contributes:inmeeting.topbar_addon_apps` —— 限定在 `in_meeting` 场景
- 共 **115 个**不同扩展点 id（子模块 113 + 根模块 8），例：
  - `contributes:app.toolbar`
  - `contributes:app.official_app`
  - `contributes:app.home_page_tab_container`
  - `contributes:app.home_header_right_container`
  - `appbox:contributes:inmeeting.app_store_container.third_apps`
  - `in_meeting:contributes:inmeeting.topbar_addon_apps`
  - `contributes:inmeeting.quick_operation_menu`
  - `contributes:after_meeting.conclusion`
  - `contributes:search.all_tab`

**贡献项 id 语法**：`[<module>:]extension:<domain>.<name>`

- 带前缀 → 全限定：`ai_summary:extension:in_meeting.topbar_ai_summary_status`
- 不带前缀 → 解析到声明它的模块：`extension:settings.fb_in_quick_operation_menu`

**贡献项字段**：`extension`（355 次必填）、`platform`（211 次）、`support`（22 次，`platform` 的同义词，用于会中扩展点）。

**平台词汇**（两代并存，`OBSERVED`）：

- 场景模型：`OS_DESKTOP`、`OS_MOBILE`、`OS_ANDROID`、`OS_IOS`
- 构建模型：`OS_WIN`、`OS_MACOSX`、`OS_LINUX`、`OS_ANDROID`、`OS_IOS`

**`contributesid`**（仅 4 个模块）：本模块**声明拥有**的扩展点。

```jsonc
// home/global_search
"contributesid": ["contributes:search.all_tab", "contributes:global_search_tab"]
```

**`commands`**（5 个模块含此键，仅 1 个非空）：

```jsonc
// built_in_apps/caption
"commands": ["Caption_CallFuncGetCaptionInfo",
             "Caption_CallFuncGetCaptionCount",
             "Caption_CallFuncControlShow",
             "Caption_EventCaptionWholeClick"]
```

## 5. 懒加载（activation）

**`activation_events`**：字符串 `"scene:trigger"`，共 73 条声明、**33 种**不同触发器。

样例：

```jsonc
["in_meeting_scene:inmeeting.init",
 {"event": "calling_scene:init", "platform": ["OS_MOBILE"]}]
```

分类（`INFERRED`）：

- 场景生命周期：`launch_scene:business`、`launch_scene:home`、`premeeting:home_tab_init`
- 页面挂载：`main_scene:historical_detail.init`、`setting_scene:desktop_setting.attached`、`guide_scene:convert_tmr.attached`
- 全局钩子：`on_startup_finished`、`on_splash_finished`、`sdk.init_successed`、`on_chat_startup`、`webview:open_new_page`、`login:switch_account_init`、`chat:init`

**`activation_app_model_events`**：数值型模型/事件对。

```jsonc
[{"model_type": 1000030, "event_id": [805422454, 60369980, 842005093]},
 {"model_type": 514,     "event_id": [1, 2]}]
```

`INFERRED`：这是绕过字符串、直接对接内部事件总线的低级通道（性能/稳定性考虑）。数值 id 的语义表未解。

## 6. 构建过滤（exclude_build）

数组，任一条件命中即排除该模块。

```jsonc
"exclude_build": [
  { "channel": ["WeWork", "Sdk", "PrivateSdk"] },   // 渠道过滤
  { "platform": ["Linux"] }                          // 平台过滤
]
```

- `channel`：`WeWork`、`Sdk`、`PrivateSdk`、`Private`、`Overseas`
- `platform`：`Linux`、`iOS`、`Android`、`OSX`（注意与 schemes/contributes 的 `OS_*` **不同词汇**）

反例（Windows 独占模块，用排除法实现）：

```jsonc
// miscx/crash_prompt
{ "platform": ["Android", "iOS", "OSX", "Linux"] }
```

## 7. Group DLL 契约

`OBSERVED`（PE 导出表解析）

| Group DLL | 大小 | 导出数 | 导出形态 |
|---|---|---|---|
| `miscx_group.dll` | 347,824 | 2 | `Activate`, `Deactivate` |
| `meetlog_entrance_group.dll` | 3,880,616 | 21 | `Activate`, `Deactivate` + 19 个 `?__register_nx_widget_<Name>_@<submodule>@@3P6AXXZEA` |
| `built_in_apps_group.dll` | 17,702,056 | 86 | `Activate`, `Deactivate` + 85 个 `__register_nx_entry_*` / `__register_nx_widget_*` |

**命名空间与目录一一对应**（`OBSERVED`）：

```
built_in_apps_group.dll 的导出命名空间:
  @appbox@@  @caption@@  @record@@  @sim_interpret@@
  @meeting_live@@  @tool_box_timer@@  @question_answer@@  @yuanbao_ai_assistant@@
  == built_in_apps/ 下的 8 个子模块目录名
```

**`path` 字段编译进 DLL**（`OBSERVED`）：

```
built_in_apps_group.dll 内含字符串:
  appbox_module  caption_module  question_answer_module  yuanbao_ai_assistant_module
home_group.dll 内含:
  im_chat_module  ...
wemeet_framework.dll 内含:
  app_module  wemeet_module  ienx_module     ← 根模块在框架 DLL 里，无 modules/app_group/ 目录
```

**契约**：

1. 加载 group DLL → `Activate()` 激活全组
2. `Activate()` 内部逐个调用 `__register_nx_widget/entry_<Name>_<module>` 注册每个子模块的 NX 控件/入口
3. 子模块目录的 `manifest.json` 提供元数据、路由、贡献项、触发器；目录里的资源以 `path` 字段（`<name>_module`）为键被查找

**激活/停用**：`Activate` / `Deactivate` 是成对生命周期。

## 8. 模块资源布局

每个子模块目录必然含 `manifest.json` + `module.res`，再加可选资源包。**四种形态**（51 个目录实测）：

| 形态 | 数量 | 文件集 |
|---|---|---|
| A | 34 | manifest.json, module.res, `Asset/<name>.rcc`, `resources.wres`, `nxres/**` |
| B | 10 | manifest.json, module.res, `resources.wres`, `nxres/**`（无 Asset） |
| C | 5 | manifest.json, module.res, `Asset/<name>.rcc`（无 wres） |
| D | 2 | 仅 manifest.json + module.res（`built_in_apps/activity_space`, `miscx/crash_prompt`） |

详见 [04-resource-formats.md](04-resource-formats.md)。

## 9. 复刻映射

| WeMeet 概念 | Electron 复刻 |
|---|---|
| `manifest.json` | 同形状 JSON（保留 `name/path/group/schemes/contributes/activation_events`） |
| group DLL + `Activate/Deactivate` | 一组一个动态加载的 ES Module 包，`activate()/deactivate()` 钩子 |
| `__register_nx_widget_*` | 模块内 `registerEntry(name, factory)` 注册表 |
| `contributes` 扩展点 | 中心 `ExtensionPointRegistry`，点 id 命名 `module:contributes:domain.point` |
| `activation_events` | 事件总线订阅，命中才 `import()` |
| `exclude_build` | 构建期脚本按 channel/platform 过滤 |
| `wemeet://page/...` | `app://page/...`（自定义 protocol handler） |
| `path = <name>_module` | 模块资源目录键 |

详见 [07-electron-design.md](07-electron-design.md)。
