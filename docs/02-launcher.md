# 02 · 启动器 `wemeetapp.exe` 深度剖析

> 目标：`D:\Program Files (x86)\Tencent\WeMeet\wemeetapp.exe`
> SHA-256: `ff22402b97992d212d34175bb6ac5075d4410bb815be33997fefdcabead7f494`
> 分析: Ghidra 12.1.4 headless，x86_64 PE，3810 函数 / 1719 字符串
> 全部结论 `OBSERVED`（反编译输出），标注为 `INFERRED` 的除外

---

## 1. PE 结构

`OBSERVED` — Evidence `ev_f88cbf14278839f520976f21fdb97cba2d63cc5db7bc5c2331384e6698c61c82`

| 节区 | 虚拟地址范围 | 长度 |
|---|---|---|
| Headers | 0x140000000 – 0x140000400 | 1024 |
| `.text` | 0x140001000 – 0x1400e5e00 | 937,472 |
| `.rdata` | 0x1400e6000 – 0x140110000 | 172,032 |
| `.data` | 0x140110000 – 0x1401171ac | 29,100 |
| `.pdata` | 0x140118000 – 0x140120a00 | 35,328 |
| **`.detourc`** | 0x140121000 – 0x140123200 | 8,704 |
| **`.detourd`** | 0x140124000 – 0x140124200 | 512 |
| `prot` | 0x140125000 – 0x140125200 | 512 |
| `_RDATA` | 0x140126000 – 0x140126200 | 512 |
| `.rsrc` | 0x140127000 – 0x14014d600 | 157,184 |
| `.reloc` | 0x14014e000 – 0x14014fa00 | 6,656 |
| `tdb` | 0xff00000000 – 0xff00001850 | 6,224 |

**`.detourc` / `.detourd`** 是 Microsoft **Detours**（API Hook 库）的标准节名 —— 启动器静态链接了 Detours，用于进程注入/拦截。

Data directories 里的关键项：

```
EXPORT    rva=0x0010de40 size=112     ← 有导出表
IMPORT    rva=0x0010deb0 size=240
SECURITY  rva=0x00145680 size=10792   ← Authenticode 签名
DEBUG     rva=0x00100074 size=84
TLS       rva=0x00100280 size=40
LOADCONFIG rva=0x000fff30 size=320
```

签名主体：`CN=Tencent Technology (Shenzhen) Company Limited, O=Shenzhen, C=CN`，CA 链 `DigiCert Trusted G4 Code Signing RSA4096 SHA384 2021 CA1`，时间戳由 `DigiCert SHA256 RSA4096 Timestamp Responder 2025` 盖章。

## 2. 启动入口与身份判定

`entry` @ `0x1400b76b0` → `__scrt_common_main_seh` @ `0x1400b753c`（标准 MSVC CRT 启动）

核心函数 **`FUN_14006b4b4`**（Evidence `ev_45301eeece6bdce1194c0369943f373b3ccf5ef5b0a864504c706fa61f77d77b`）：

```c
void FUN_14006b4b4(int *param_1)
{
  param_1[4] = 0;                          // 身份标志清零
  ...
  pCVar2 = GetCommandLineA();              // 读命令行
  // ... 组装日志 "..." + cmd_line
  FUN_1400747fc();
  cVar1 = FUN_140075734();                 // ① 注入是否启用
  log << "..." << (int)cVar1;
  if (cVar1 == '\0') {
    pcVar6 = "injection not enable";
    goto done;
  }
  FUN_140074444();                          // ② 执行注入
  ...
  if (param_1[4] == 2) {
    FUN_140076204();
    log "this WeMeetApp.exe is lancher, intercept_fail++";   // 启动器身份
  } else {
    log "this WeMeetApp.exe not lancher";                    // 非启动器身份
  }
  FUN_14006def0();
  pcVar6 = "injection is enable";
done:
  log << pcVar6;
}
```

**观察**：同一个 exe 有两种运行身份，由 `param_1[4]`（= `offset +0x10`）区分。字符串原文（含拼写错误 "lancher"）：

```
0x1400e8630  "this WeMeetApp.exe is lancher, intercept_fail++"
0x1400e8660  "this WeMeetApp.exe not lancher"
0x1400e8680  "injection is enable"
0x1400e8698  "injection not enable"
```

`INFERRED`：`intercept_fail++` 暗示这是一个计数器 —— 注入方与被注入方共享某个计数，被注入方（"not lancher"）若发现启动器身份不符会递增失败计数。具体共享机制（共享内存 / 文件）`UNKNOWN`。

## 3. 注入开关（注册表配置）

**`FUN_140075734`**（Evidence `ev_bc725003451a7d6259f126ccdfb73ff4edf72977e7b3bcbdc5fc8af85f7c4e10`）

读取 4 个配置项，每个通过 `FUN_1400905f4(name, &out)` 查询，`out==2` 表示"未配置/默认关闭"：

```c
if (DAT_1401131e1 == 0) {           // 一次性初始化缓存
  // ①
  bVar1 = read("force_disable_intercept");         // 2 → false
  // ②
  cVar2 = read("enable_intercept");                // 2 → false
  // ③
  bVar3 = read("enable_force_disable_intercept"); // 2 → true
  // ④
  cVar4 = read("loaded_intercept_module");         // 2 → false

  result = 0;
  if ((bVar1 & bVar3) == 0)   result = cVar2;      // 未同时"强制关闭"+"启用强制关闭" → 用 ②
  if (result && !cVar4)       result = 0;          // 但没加载拦截模块 → 关闭
  DAT_1401131e2 = result;
  DAT_1401131e1 = 1;                                  // 标记已初始化
}
```

**语义**：

| 配置项 | 作用 |
|---|---|
| `enable_intercept` | 主开关 |
| `force_disable_intercept` | 强制关闭 |
| `enable_force_disable_intercept` | 启用"强制关闭"开关 |
| `loaded_intercept_module` | 前提：拦截模块已加载 |

`INFERRED`：这是典型的腾讯灰度/运维开关，配置应落在 `HKCU\SOFTWARE\Tencent\WeMeet`（启动器字符串里出现该注册表路径，以及 `open regedit HKEY_CURRENT_USER\SOFTWARE\Tencent\WeMeet failed` 错误日志）。确切存储格式 `UNKNOWN`。

## 4. 模块加载 ABI（复刻的核心参照）

这是整个分析里最有复用价值的一段。

### 4.1 加载函数 `FUN_14007e330`（305 B）

Evidence `ev_b522afd704e4f5976c6d13ed9070ccee681e389170890d3e07b97100d8b5282c`

```c
void FUN_14007e330(longlong *out, byte *path, undefined4 a, undefined8 b)
{
  hModule = GetModuleHandleA("wemeet_process.dll");     // 已加载？
  if (!hModule)
    hModule = FUN_14007f2ac(path);                       // LoadLibraryExW（带搜索路径）
  if (!hModule) { log(...); goto fail; }

  pCreate = GetProcAddress(hModule, "CreateWMModule");
  if (!pCreate) { log("find CreateWMModule func failed: "); goto fail; }

  pDestroy = GetProcAddress(hModule, "DestroyWMModule");
  if (!pDestroy) { log("find DestroyWMModule func failed: "); goto fail; }

  obj   = (*pCreate)(a, b);                              // 工厂创建
  sp    = make_shared(obj, pDestroy);                    // ← shared_ptr + 自定义删除器
  if (!sp) { log(...); goto fail; }

  *out = sp;
  return;
fail:
  *out = 0;
}
```

### 4.2 Bootstrap `FUN_14007ffe0`（518 B）

Evidence `ev_df94197852d593fc2694cbcd2edcd6b2028f445cd948c6d8044fb4b7ff7b6e17`

```c
int FUN_14007ffe0(longlong ctx)
{
  log(0x1400e9a50, ctx->flags_0x13c, ctx->model_0x138, ctx->field_0x108);
  // 格式串: "**** AppModule::Run(%d:%d:%d) ****\n"

  model = ctx->model_0x138;               // 进程模型
  // (model==1 && flags&1) || (model==9 && flags&4) || (model==8 && flags&2)
  //     → uVar6 = FUN_14007f09c(); if (uVar6 > 10099999) FUN_1400833f0();

  if (model == 8) { FUN_14007fc04(ctx); FUN_14007da68(ctx); }

  module = LoadWemeetModule(ctx, ...);    // 上面 4.1
  ctx->module_0x118 = module;             // shared_ptr<WMModule>

  if (!module) {
    log("LoadWemeetModule failed");       // 0x1400e9a98
    return 0x80070005;                    // ← E_ACCESSDENIED
  }
  OutputDebugStringW(L"---- Load module finish ----\n");

  type    = module->vtbl[0x60/8]();       // → " module type:"
  process = module->vtbl[0x58/8]();       // → " module process:"
  log(" module process:", process, " module type:", type);

  rc = module->vtbl[8/8]();               // Initialize()
  SetErrorMode(GetErrorMode() & ~SEM_FAILCRITICALERRORS);

  if (rc == 0) {
    if (!FUN_14007f210(ctx))
      FUN_140080ff0(ctx, L"lumos_process");        // 默认进程名
    else
      FUN_140084b2c(ctx->procName_0x68);
    module->vtbl[0x68/8]();               // AppModule::Run(int,int,int)
  } else {
    log(...rc...);
  }
  FUN_140080c88(ctx);
  return 0;
}
```

### 4.3 提炼出的 ABI 契约

`OBSERVED`（函数名、导出名、调用序列）+ `INFERRED`（vtable 语义标签）

```cpp
// wemeet_process.dll 导出
extern "C" wemeet_process::WMModule* CreateWMModule(int kind, void* param);
extern "C" void DestroyWMModule(wemeet_process::WMModule*);
extern "C" wemeet_process::WMProcess* CreateWMProcess(...);
extern "C" void DestroyWMProcess(wemeet_process::WMProcess*);

// WMModule 虚表布局（偏移 = 字节偏移）
struct WMModuleVTable {
  // +0x00  destructor(s)
  // +0x08  int  Initialize()                    // 0 == 成功
  // ...
  // +0x58  const char* Process()                // 日志 " module process:"
  // +0x60  const char* Type()                   // 日志 " module type:"
  // +0x68  int  Run(int, int, int)              // 日志 "**** AppModule::Run(%d:%d:%d) ****"
};
```

RTTI 证据（`.rdata` 中的类型描述符字符串）：

```
0x140111130  ".P6AXPEAVWMModule@wemeet_process@@@Z"
             → void (wemeet_process::WMModule*)     // 删除器签名
0x140111f90  ".?AV?$_Ref_count_resource@PEAVWMModule@wemeet_process@@P6AXPEAV12@@Z@std@@"
             → std::_Ref_count_resource<WMModule*, void(*)(WMModule*)>
             → 确证 shared_ptr + 自定义删除器
```

默认进程名：`lumos_process`（`0x1400e9b10`，UTF-16）—— 这是框架的进程域命名。`INFERRED`："Lumos" 是腾讯内部跨端框架名。

**错误码**：`LoadWemeetModule failed` 时返回 `-0x7ff8fffb` = `0x80070005` = `HRESULT_FROM_WIN32(ERROR_ACCESS_DENIED)`。

## 5. 反注入守卫

**`FUN_140079b70`**（290 B，Evidence `ev_cac0cd5406d4670360c4e2dd55ef339386ecdadde812d4760a89b1f6bc8b2b59`）

```c
void FUN_140079b70(longlong ctx, undefined8 notif, wchar_t *dllpath)
{
  if (*(DWORD*)(ctx + 0x20) == GetCurrentThreadId())   // 守卫自身线程 → 跳过
    return;

  if (_wcsnicmp(dllpath, L"C:\\windows\\", 11) == 0)   // 系统 DLL → 跳过
    return;

  // 记录所有非系统 DLL 加载
  FUN_1400795a0(&buf, L"[Guard] tid:%d,dllpath:%s", GetCurrentThreadId(), dllpath);
  OutputDebugStringW(buf);

  if (_wcsicmp(PathFindFileNameW(dllpath), L"payload.dll") == 0) {
    OutputDebugStringW(L"[GUARD] illegal dll inject terminate");
    MessageBoxW(GetDesktopWindow(),
                L"检测到非法模块注入，程序将不能正常使用。",
                L"程序安全检查",
                0x10030);                              // MB_ICONERROR | MB_TOPMOST | MB_SETFOREGROUND
    TerminateProcess(GetCurrentProcess(), 0);
  }
  // 释放 buf 的引用计数
}
```

相关字符串：

```
0x1400e9150  "[GUARD] illegal dll inject terminate"
0x1400e83e0  "Intercept injection dll image_name:"
0x1400e89b8  "find inject dll name:"
0x1400e8390  "intercept inject not enable"
0x1400ebfb0  "[inject_log]"
```

**评估**（`INFERRED`）：

- 形态是 `LdrRegisterDllNotification` 回调（参数序 `(context, notification, dll_path)`）
- 策略是**按已知工具名黑名单**，只拦 `payload.dll`，极易改名绕过
- 真正的价值在于 `[Guard] tid/dllpath` 的**日志取证**能力（进调试器/日志通道）
- **不要**把这段当成安全边界参考来复刻；它属于商业保护而非架构

## 6. 注入白名单 + 密钥

**`FUN_1400759d0`**（1241 B，Evidence `ev_1e5c693d7712e79eb19abc21c36133b575d57bffa58ba38dbcabe3ae7b6a47d5`）

```c
void FUN_1400759d0(undefined8 *param_1)   // param_1 = 待校验的 DLL 名（std::string）
{
  if (param_1[2] /* len */ == 0) return;

  FUN_1400751b0(local_160);               // 取种子/密钥
  FUN_140092414(&digest, local_160, "WeMeetInjectKey2025");   // 用密钥做变换
  FUN_140077a84(&map, &digest);           // map<dllname, expected>
  FUN_140074f98(&it);
  FUN_140072aa8(&map, ...);

  // 遍历 std::map（红黑树，node+0x19 是颜色位）
  while (node) {
    name = std::string(node->key, node->len);
    hash = FUN_140077c00(&name);
    if (hash.len == param_1[2] && memcmp(hash.data, param_1, hash.len) == 0) {
      log("find inject dll name:" + param_1);
      OutputDebugStringA(...);
      break;
    }
    node = tree_next(node);
  }
}
```

**`INFERRED`**（未逐步验证密码学细节）：

- `WeMeetInjectKey2025` 是用于**认证注入 DLL 白名单**的密钥/盐值
- `FUN_140092414` 内部调用 `FUN_140091fa4` / `FUN_1400924dc`，形态为哈希或 HMAC
- 目的：防止把伪造的 DLL 名加进注入白名单
- 具体算法 `UNKNOWN`（`FUN_140092414` 未深入反编译）

## 7. 命名内核对象（单实例/IPC）

`OBSERVED`（字符串）

```
WEMEET_APP_{ABC4C2CC-D179-45DE-9422-6EA4E517F009}
WEMEET_APP_{37B74EF1-8ECC-49FC-B82F-9D625B709488}
WEMEET_ASSISTANT_{83F9FA72-FD22-41D3-8974-51507880B7C4}
WEMEET_RECORD_{DE22AC0B-1FBB-494E-B537-7EDAF24C986A}
WEMEET_CODEC_{DE22AC0B-1FBB-494E-B537-7EDAF24C986A}
WEMEET_DEEPSR_{789B08E0-6DED-424C-B104-C3EFC3E2D796}
WEMEET_PACKAGEUPDATE_{DE22AC0B-1FBB-494E-B537-7EDAF24C986A}
WEMEET_REMOTECONTROL_{B4CF2E33-39D2-4463-B1EE-A9F0BDD98786}
WEMEET_FILEDELTA_{FD93EBAE-64F7-4125-B76C-A61838E9CAF7}
WEMEET_DXGIDETECT_{82D3733D-61BE-460C-A205-E8CAF9561B7D}
```

`INFERRED`：`WEMEET_APP_{GUID}` 是单实例锁（互斥体），其余按子系统分域（record/codec/deepsr/remote-control/file-delta/dxgi-detect），用于跨进程互斥或事件通知。`com.tencent.wemeet.app.win` 是 Windows 通知的 AppUserModelID。

## 8. 复刻要点

`wemeetapp.exe` 里**值得复刻的只有模块加载 ABI 这一段**（§4）。注入/守卫/白名单属于商业保护，不进入自研设计。

对照：

| WeMeet | 自研（Electron） |
|---|---|
| `LoadLibrary("wemeet_process.dll")` + `GetProcAddress("CreateWMModule")` | 动态 `import()` / `require()` 模块入口，约定 `createModule()` 工厂 |
| `shared_ptr<WMModule>` + 自定义删除器 | 模块实例 + 显式 `dispose()` 生命周期钩子 |
| vtable `Initialize / Process / Type / Run` | TypeScript `Module` 接口：`init() / processName / moduleType / run()` |
| `lumos_process` 进程域 | 自定义进程域名（如 `main` / `renderer` / `service`） |
| 失败返回 `0x80070005` | 抛出带原因码的错误对象 |

详见 [07-electron-design.md](07-electron-design.md)。
