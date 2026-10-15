# 99 · 未知项与未验证推断清单

> 本文档列出所有**未能静态验证**的点，避免它们被误当事实引用。
> 每项标注：状态（UNKNOWN / INFERRED）+ 当前证据 + 可行的验证途径。

---

## 1. 二进制内部

| # | 未知项 | 状态 | 当前证据 | 验证途径 |
|---|---|---|---|---|
| 1.1 | `WeMeetInjectKey2025` 的确切算法（hash/HMAC?） | **UNKNOWN** | `FUN_140092414` 接受 (seed, key) 产生 digest，结果与 `FUN_140077c00` 输出做 `memcmp` | 深挖 `FUN_140091fa4`/`FUN_1400924dc`；或动态调试观察 |
| 1.2 | 注入的实际目标进程与注入 API | **UNKNOWN** | `FUN_140074444` 调用的都是内部函数，无直接 Win32 导入 | 逐层反编译 `0x140074f98`/`0x1400751b0`/`0x140077a84`；或运行时观察 |
| 1.3 | `intercept_fail` 计数的共享机制 | **UNKNOWN** | 仅见 `intercept_fail++` 字符串与双身份判定 | 反编译 `FUN_140076204` |
| 1.4 | 4 个注入开关的确切存储位置与格式 | **INFERRED** | 推断在 `HKCU\SOFTWARE\Tencent\WeMeet`；启动器含该注册表路径与失败日志 | 反编译 `FUN_1400905f4` |
| 1.5 | `WMModule` 虚表 +0x00~+0x50 的完整方法列表 | **INFERRED** | 只确认 +0x08/+0x58/+0x60/+0x68 四个 | 枚举 `wemeet_process.dll` 的 RTTI 虚表描述符 |
| 1.6 | scheme 后缀 → NX 控件的最终绑定表 | **UNKNOWN** | 见 `__register_nx_entry_NXHome_` 等 ~40 个硬编码注册；但映射关系未证实 | 反编译 `wemeet.dll` 的 `SetScheme` 调用方 |
| 1.7 | `activation_app_model_events` 数值 id 的语义表 | **UNKNOWN** | 仅见 `model_type`/`event_id` 数值 | 需要运行时或符号表（无） |
| 1.8 | `run_type` 除 `"instant"` 外的其他取值 | **UNKNOWN** | 只观察到 `"instant"` | 收集更多版本的 services.config.json |
| 1.9 | `WeMeetWebBroker.dll` 的 `WebHelper` 是否独立进程 | **INFERRED**（中置信度：非独立进程） | Broker 无 Chromium 导入、无 helper exe 路径串 | 运行时观察进程树 |
| 1.10 | `webview/resources.pak` 是否嵌本地 HTML | **UNKNOWN** | 8.9 MB，payload 已压缩 | 解 pak（格式 v5 可解） |
| 1.11 | `module.res` / `wemeet.res` 的 FlatBuffers schema | **UNKNOWN** | 已确认外壳（size-4 + `meet` 魔数）与字符串布局；vtable 字段序未反解 | 用 flatc 定制 schema 暴力枚举，或参考 Android aapt 的 ResourceTable 结构 |
| 1.12 | 启动器 `tdb` 段（0xff00000000）用途 | **UNKNOWN** | 非标准节，Ghidra 命名 | 反汇编该段 |
| 1.13 | `prot` 段用途 | **UNKNOWN** | 512 B，非标准节 | 同上 |

## 2. 架构与流程

| # | 未知项 | 状态 | 当前证据 | 验证途径 |
|---|---|---|---|---|
| 2.1 | 哪些模块实际跑在独立进程 | **UNKNOWN** | `--process_model` 支持 single/multi，但默认值与逐模块配置未知 | 运行时观察进程树 + 命令行 |
| 2.2 | `--process_model` 的完整取值域 | **UNKNOWN** | 见 `1`/`8`/`9` 三种数值比较 | 反编译 `ProcessModel` 解析 |
| 2.3 | 多实例行为（第二个实例如何交接给第一个） | **INFERRED** | 有两个 `WEMEET_APP_{GUID}` 互斥名 | 运行时实验 |
| 2.4 | Chromium 与宿主的精确进程关系 | **INFERRED**（中置信度：内核同进程） | 见 05 §6 | 运行时观察 |
| 2.5 | `nxui` 框架的控件定义 DSL（是否声明式） | **UNKNOWN** | 仅有资源与 `__register_nx_widget_*` 符号；无 DSL 文件 | 反编译 `qt_ui_framework.dll` |
| 2.6 | `wemeet.res` 中 scheme→资源映射是否存在 | **UNKNOWN** | 容器未完整解码 | 解 fb schema |
| 2.7 | `WEMEET_*_{GUID}` 命名对象是 mutex 还是 event/section | **INFERRED**（mutex 为主） | 命名形式 | 运行时 `handle`/Sysinternals 观察 |

## 3. 逆向方法限制（记录在案）

1. **全部结论来自静态分析**。未运行 WeMeet，因此：
   - "注入确实发生" / "守卫确实拦截" 属于**代码逻辑推断**，非观测
   - 进程拓扑是推断，非实测
2. **字符串清单只覆盖 Ghidra 识别的字符串对象**。空结果 ≠ 不存在
3. **伪代码是反编译器输出**，非原始源码；变量名是自动生成的（`FUN_…`/`local_…`）
4. **Windows Ghidra P0 为实验性只读支持**；无符号表，所有函数名均为 Ghidra 自动命名
5. **FlatBuffers schema 未定**，导致 `module.res`/`resources.fb` 只能"部分解码"
6. **分析仅覆盖 `wemeetapp.exe`**（深度）+ 目录结构/资源格式（广度）。以下**未分析**：
   - `wemeet.dll`（3.5 MB，核心模块）
   - 8 个 group DLL（~120 MB，含全部业务逻辑）
   - `wemeet_app_components.dll` 的 34 MB 业务逻辑（仅提取了字符串/导出）
   - `xcast.dll` / `WWLink.dll` / `imsdk.dll` 等媒体与链路层
   - `XmagicDll.dll` / `TNN.dll`（授权 SDK，不建议分析）
7. **版本时效**：本分析基于 `3.45.10.411`。腾讯更新频繁，新版本可能改变任一细节

## 4. 若要继续深挖

| 想知道什么 | 做什么 |
|---|---|
| 注入到底怎么实现 | 用 Ghidra 打开 `wemeet.dll`，从 `FUN_140074444` 的被调方追 |
| 模块系统运行时行为 | 用 `capture_process_scenario` 运行 WeMeet，观察命令行/管道/文件 |
| scheme→窗口绑定 | 反编译 `wemeet.dll` 的 `SetScheme` 调用方 |
| 资源格式完整解码 | 用 flatc + 自定义 schema 枚举 `module.res` vtable |
| pak 内是否有本地 HTML | 解 Chromium pak v5 格式（有现成开源工具） |
| 进程拓扑实测 | Process Explorer / `handle.exe` 观察运行中的 WeMeet |
