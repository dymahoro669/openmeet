# 腾讯会议（WeMeet）架构逆向与自研复刻设计文档

> 目标版本：`3.45.10.411`（Windows x64）
> 分析方式：纯静态（Ghidra 12.1.4 headless + 文件系统/字节级分析），**未运行目标程序**
> 分析工具：REA（rea-agents 6.4.0）+ Ghidra + 自定义 PE/字节解析脚本

---

## 这套文档是什么

对腾讯会议 Windows 客户端的一次系统性架构逆向，以及对**如何用 Electron + TypeScript 复刻同一套架构**的工程设计。

它回答四个问题：

1. WeMeet 桌面端是怎么组织的？（进程、模块、资源、路由、IPC）
2. 它的扩展模型和契约形状是什么？（manifest、扩展点、懒加载）
3. 哪些能照搬为设计模式，哪些不能？
4. 用 Electron + TS 重做一遍，工程该怎么落？

## 阅读顺序

| # | 文档 | 内容 | 读它的时机 |
|---|---|---|---|
| 01 | [overview.md](01-overview.md) | 总体架构、目录布局、启动链路、进程模型 | 先读，建立全局 |
| 02 | [launcher.md](02-launcher.md) | `wemeetapp.exe`：注入、反注入守卫、白名单、模块 ABI | 想理解启动与插件机制 |
| 03 | [module-system.md](03-module-system.md) | 模块 manifest 契约（完整 JSON Schema）、group DLL、扩展点/懒加载 | **复刻前必读** |
| 04 | [resource-formats.md](04-resource-formats.md) | 4 种资源容器的逐字节布局与解析方法 | 复刻资源系统时 |
| 05 | [webview-bridge.md](05-webview-bridge.md) | TBS/CEF 引擎、JS↔原生桥、远程页面机制 | 做桥与内嵌网页时 |
| 06 | [services-ipc.md](06-services-ipc.md) | 服务宿主表、命名管道 IPC、进程模型 | 做多进程时 |
| 07 | [electron-design.md](07-electron-design.md) | **Electron 复刻设计**：映射表、工程结构、模块加载器、scheme 路由器、IPC 桥 | **动手前必读** |
| 08 | [roadmap.md](08-roadmap.md) | 分阶段实施路线，每阶段可独立验证 | 排期 |
| 99 | [unknowns.md](99-unknowns.md) | 未验证的推断、无法静态确定的点 | 随时查 |

## 证据标注约定

全文统一使用三档标注，**不混用**：

| 标注 | 含义 | 你可以怎么用 |
|---|---|---|
| `OBSERVED` | 直接从文件字节 / PE 结构 / 反编译输出读出 | 可作为事实使用 |
| `INFERRED` | 由观察推导的结论（给出推导依据） | 设计参考用，需自行验证 |
| `UNKNOWN` | 静态分析无法确定 | 不要当作事实引用 |

引用形如：

- `Evidence: ev_f88cbf14…` —— 本次会话的 REA Evidence 记录，可在会话内复查
- `path:offset` —— 文件路径 + 字节偏移，可用 `xxd`/Python 复现
- `FUN_14006b4b4` —— Ghidra 反编译的函数地址

## 边界声明

- 本文档描述的是**架构模式与契约形状**，不含腾讯的源代码、资源文件、签名或协议实现
- 复刻方案（07）**不复制任何腾讯代码/资源**，只复用从静态分析得出的设计模式
- 不包含：协议互通客户端、服务端对接、国密/加密算法还原
- 目标程序是用户本机已安装的软件，分析为只读静态行为

## 复核记录（Verification Log）

文档中的统计与格式声明已用**真实安装文件**逐一复核（脚本实测，非转述）。日期：2026-10-14。

| 声明 | 实测结果 | 状态 |
|---|---|---|
| 52 个 manifest 文件 | `modules/*/*/manifest.json` = 51 + `resources/manifest.json` = 1 | ✅ 一致 |
| 必填字段 7 个 52/52 | name/path/version/dependencies/group/schemes/description 全部 52 | ✅ 一致 |
| `contributes` 50/52 | 50（根模块有，子模块 49） | ✅ 一致 |
| `exclude_build` | **35** | ⚠️ 已修正（初稿误写 36） |
| `activation_events` | **33** | ⚠️ 已修正（初稿误写 34） |
| `commands` | **5** 个文件含此键，仅 `caption` 非空（4 项） | ⚠️ 已修正（初稿误写 1） |
| `contributesid` / `activation_app_model_events` / `auto_load` | 4 / 18 / 1 | ✅ 一致 |
| scheme 总数 773、含 `exported` 541、含 `platform` 14 | 773 / 541 / 14 | ✅ 一致 |
| 功能组分布 10/7/13/12/1/4/1/3 | 一致 | ✅ 一致 |
| **扩展点 115 个**（子模块 113 + 根 8） | 115 | ⚠️ 已修正（初稿误写 50） |
| **触发器 33 种**（73 条声明） | 33 | ⚠️ 已修正（初稿误写 36） |
| `wemeet.res` / `module.res` 魔数 `meet` @ offset 8 | `6d 65 65 74` | ✅ 一致 |
| `size-4` 规则 | `wemeet.res`: u32=1213088 = filesize-4；`settings/module.res`: 198840 = 198844-4 | ✅ 一致 |
| `.rcc` 魔数 `qres` | `71 72 65 73` | ✅ 一致 |
| `.wres` 魔数 `PK\x03\x04` | `50 4b 03 04` | ✅ 一致 |
| `resources.fb` FlatBuffers 头 | `10 00 00 00 0c 00 10 00` | ✅ 一致 |
| 8 个 group DLL 大小 | 逐字节一致 | ✅ 一致 |
| 模块目录形态 D（仅 manifest+module.res） | `activity_space`、`crash_prompt` | ✅ 一致 |
| **无任何 web 前端文件** | .html/.js/.css/.qml/.vue/.ts/.jsx/.tsx 全部 = 0 | ✅ 一致 |

> 启动器部分（02）的函数结论引用本会话 REA Evidence ID，可在会话内复查；未做动态验证的点已列入 [99-unknowns.md](99-unknowns.md)。

---

## 一句话总结

> WeMeet 桌面端是一个**纯原生的 Qt6 模块化应用**，跑在自研 "Lumos" 进程/模块框架上，用 **VS Code 式扩展模型**（manifest + 扩展点 + 懒加载）组织 51 个功能模块，用 **Android 风格的资源限定符体系**管理 1500+ 图片资源，内嵌一个重命名的 **Chromium 132（TBS）** 只负责少数远程页面 —— 复刻它的价值在于这套架构，而不在于任何一行业务代码。
