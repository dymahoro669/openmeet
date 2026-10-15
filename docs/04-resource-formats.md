# 04 · 资源容器格式

> 样本：`modules/**`、`nxui/**`、`resources/**`
> 方法：魔数 + 结构解析，全部 `OBSERVED`（直接读字节）
> 每节末附**可复现的验证命令**

---

## 0. 格式总表

| 文件 | 格式 | 魔数 | 出现次数 | 大小范围 |
|---|---|---|---|---|
| `module.res` / `wemeet.res` | 自定义 FlatBuffers 本地化字符串表 | `.. .. .. .. 18 00 00 00` + ASCII `meet` | 52 | 384 B – 1,213,092 B |
| `Asset/<name>.rcc` | **标准 Qt Resource Container** | `71 72 65 73` = `qres`，版本 3 | 39 | 46 B – 2,010,329 B |
| `resources.wres` | **ZIP**（deflate） | `50 4b 03 04` = `PK\x03\x04` | 44 | 275 B – ~1 MB |
| `nxres/resources.fb` | **FlatBuffers**（aapt 输出） | `10 00 00 00 0c 00 10 00` | 44 | 128 B – ~10 KB |
| `*.pag` | libpag 动画 | `50 41 47 01` = `PAG\x01` | 2 | 1,264 B / 40,769 B |

## 1. `module.res` / `wemeet.res` — 本地化字符串表

### 1.1 头部布局

`OBSERVED`（`modules/miscx/crash_prompt/module.res`，384 B，最小完整样例）

```
offset  size  内容
0       4     uint32 LE  = file_size - 4        (例: 380)
4       4     uint32 LE  = 0x18                 (固定)
8       4     ASCII "meet"                       ← 魔数
12      4     vtable 开始: 0e 00 18 00 14 00 10 00 0c 00 08 00 04 00
...
24      ...   FlatBuffers 根表（root offset 已在 offset 0 指向 payload）
```

x86-64 小端。第 0 个 u32 恒为 `文件大小 − 4`，因此可以作为完整性校验。

### 1.2 验证

```bash
python - <<'EOF'
import struct, sys
p = r"D:\Program Files (x86)\Tencent\WeMeet\3.45.10.411\resources\wemeet.res"
d = open(p, "rb").read()
n = struct.unpack_from("<I", d, 0)[0]
magic = d[8:12]
assert magic == b"meet", magic
assert n == len(d) - 4, (n, len(d))
print("OK size-4 =", n, "magic =", magic)
EOF
```

对 `resources/wemeet.res`（1,213,092 B）验证通过：`size-4 = 1,213,088`，magic `meet`。

### 1.3 内容

`OBSERVED`：Payload 是 **locale 标签的 UTF-8 字符串表**，语言码以长度前缀形式出现：

```
zh（默认/无标签）  en  ja  ko  ms  tc
```

例（`miscx/crash_prompt/module.res`，384 B 完整解码）：

```
zh  立即退出
ms  Keluar Sekarang
ko  지금 종료
ja  いますぐ終了
en  Exit Now
```

`resources/wemeet.res`（应用级，~8,728 个 ASCII 字符串）是**带占位符的通知/消息模板**：

```
{app_name}  {meeting_code}  {meeting_url}
{start_date} {start_time} - {end_date} {end_time}
{corp_name}  {os_version}  {rooms_name}  {devicename}
{count}  {action_name}  {guide}  {location}  {device}  {time}  {name}
```

另有字面量 `VooV Meeting`（海外品牌）与 ` Rooms `。

**`UNKNOWN`**：FlatBuffers 的 schema（表结构/vtable 具体字段序号）未完整反解 —— 只确认了容器外壳与字符串布局。要完整解码需用 flatc 定制 schema 或暴力枚举 vtable。

## 2. `Asset/<name>.rcc` — Qt 资源容器

`OBSERVED`：**标准 Qt RCC 格式**，不是自研格式。

```
魔数: 71 72 65 73 00 00 00 03   →  "qres" + version 3
```

以 `modules/home/settings/Asset/settings.rcc`（429,709 B）为例：

```
tree offset   = 0x67d73
data offset   = 0x18
names offset  = 0x659b5
payload 起始  = offset 24，首字节 3c 73 76 67 = "<svg …"（未压缩）
```

UTF-16 名字表中的条目路径：

```
qss  images  setting_panel  setting_proxy
banner_warning  icon_success@2x  monitoring@2x
```

内容：QSS 样式表 + SVG/PNG/GIF。例：

```css
QLabel[label-style="label__style--black24"] { … }
```

大小分布：从 46 B（空桩，如 `home/global_search`、`home/im_chat`、`inmeeting/in_meeting`、`inmeeting/meeting_control`）到 2,010,329 B（`inmeeting/audio/audio.rcc`）。

**复刻提示**：这是 Qt 原生格式，可直接用 `rcc` 工具读/写。

## 3. `resources.wres` — ZIP 包

`OBSERVED`：**标准 ZIP**，`PK\x03\x04`，deflate method 8。

内容是 **Android 风格的 `res/` 目录**：

```
res/drawable/*.svg|png|apng|gif
res/drawable-mdpi-v4/…
res/drawable-xhdpi-v4/…
res/drawable-xxhdpi-v4/…
res/drawable-night-v8/…
res/drawable-night-mdpi-v8/…
res/drawable-en-xhdpi-v4/…
res/drawable-en-night-…
anim/*.pag
resources.fb          ← 最后一项，与 nxres/resources.fb 字节一致
```

**交叉验证**（`OBSERVED`）：`modules/home/settings/resources.wres` 里的 `resources.fb` 与 `modules/home/settings/nxres/resources.fb` 的 SHA-256 **完全相同** —— 即同一个索引文件被打包两份（松散 + zip 内）。

大小范围：275 B（仅空 `resources.fb`，如 `home/peripherals`）到 ~1 MB。

**极简例**：`cooperation/red_packet/resources.wres`（911 B）只含一个 `resources.fb` 条目。

## 4. `nxres/resources.fb` — aapt 编译的资源索引

`OBSERVED`：**标准 FlatBuffers**（root-offset + vtable 前缀 `10 00 00 00 0c 00 10 00 …`）。

内嵌字符串证明它就是 **Android Asset Packaging Tool (aapt) 的输出**：

```
2.19-7929954
Android Asset Packaging Tool (aapt)
```

以及包名：

```
com.tencent.meeting.nxres.<module>
# 例 com.tencent.meeting.nxres.settings
```

**语义**：这是 `resources.arsc` 的等价物 —— 把**逻辑资源名 → 限定符限定路径**做索引：

```
warning.png → res/drawable-xxhdpi-v4/warning.png
volatility_press.png → res/drawable-night-mdpi-v8/…
```

空模块是 128 B 桩（仅 aapt 版本字符串）。

**限定符目录约定**（Android 标准 + 扩展）：

```
drawable                       密度无关（svg 为主）
drawable-<m,x,xxh>dpi-v4       密度
drawable-night-v8              深色模式
drawable-night-<dpi>-v8
drawable-en-…                  语言
drawable-en-night-…
anim/                          .pag 动画
```

**复刻提示**：可以直接沿用 aapt/aapt2 的 `.arsc` 概念，或用一个简单的 JSON 索引替代。

## 5. `*.pag` — libpag 动画

`OBSERVED`：Tencent libpag 格式，魔数 `50 41 47 01` = `PAG\x01`。

仅 2 个文件：

- `modules/inmeeting/video/nxres/res/anim/video_zoom_guide.pag`（40,769 B）
- `modules/relationship/login/nxres/res/anim/login_select_loading.pag`（1,264 B）

## 6. `resources/` 目录

`OBSERVED`

```
resources/
├── manifest.json   13,395 B   根 "app" 模块（见 03）
├── wemeet.res     1,213,092 B  应用级 i18n 字符串表（"meet" fb）
└── raw/           33 子目录 + 210 顶层文件 = 243 项
```

### `resources/raw/` 分类

| 类 | 例 |
|---|---|
| **AI/音频 ML 模型** | `BLSTM_int8.bin`、`NISQA_int8.bin`、`RTVQA_v2_part*.bin`、`cSENN_finetuned.bin`、`gru*.bin`（降噪）、`penguins_encoder/decoder.bin`、`text_detection.bin`、`text_recognition_ch/en.bin`、`whitening.bin`（1,048,576 B）、`nn_clap*.bin` |
| **加密/混淆模型** | `.en2` / `.en` 后缀：`camera_*.winmodel.en2`、`xnn_bizcfg_win.lua.en2`、`timezone_*.json.en` |
| **白板/标注光标** | 18 个 `.cur` + 对应 `.png`（`Cursor_Laser_Pointer.cur` 136,606 B、`Cursor_Vanish.cur` 257,726 B） |
| **声音** | `ringing.wav`（2,719,006 B）、`countdown.mp3`、`speaker_test_sound.mp3` |
| **本地化配置** | `timezone_{zh,tc,en,ja,ko,ms,ru}.json`、`certify_str_res_{...}.xml` |
| **可读配置** | `build_info.json`、**`services.config.json`**（服务宿主表，见 06）、`tasks.config.json`、`xcast.conf`、`xmagic_license`、`license_9102_2124-02-17.lic`、`ytface_license` |
| **资产包子目录** | `beauty_resources`、`ar_avatar_resources`、`humansegment_pc`、`lowlight`、`chromakey`、`gazecorrection`、`headModel`、`sr_model`、`ytface_tracker`、`aekit_resources_win`、`ai_assistant_common/desktop`、`after_meeting`、`audio_common`、`live_platform`、`meeting_dashboard`、`name_badge*`(3)、`open_app_icon`、`pendant_list`（会中宠物挂件）、`red_dot`（28 个本地化红点）、`tag_icon_res`、`te_beauty_icon*`、`voice_chain_config`、`yuanbao_ai_assistant_config`、`account_type`、`certify_res`、`desktop_tips`、`business_guide_res_config`、`beauty_template_list` |

## 7. `nxui/` 目录

`OBSERVED`

三个原生 UI 资源池，**无代码、无 `Asset/` rcc、无 manifest.json**，每处就是 `nxres/` 松散文件 + 一个打包的 `resources.wres`：

| 路径 | 文件数 | `resources.wres` 大小 | zip 条目数 |
|---|---|---|---|
| `nxui/app/` | 370 | 1,800,700 B | 369 |
| `nxui/component/` | 884 | 3,744,930 B | 883 |
| `nxui/uikit/` | 224 | 168,379 B | 223 |

职责划分（`INFERRED`，按内容）：

- `app/` — 应用级页面资源（calling、app-loading、desktop-tips、feature banners）
- `component/` — 共享控件资源（最大，含 `drawable-en-night-*` 本地化变体）
- `uikit/` — 基础控件（alert/radio/drop-down/eye-password/toast/checkbox：`wm_check_checked.svg`、`radio_*.png`、`alert_icon_{info,success,warning,error}.svg`）

## 8. 其他

### `plugins/` — 标准 Qt6 插件

`OBSERVED`

```
platforms/   qwindows.dll  qdirect2d.dll  qminimal.dll  qoffscreen.dll
imageformats/  qapng.dll  qgif.dll  qico.dll  qjpeg.dll  qsvg.dll
iconengines/  qsvgicon.dll
styles/       qmodernwindowsstyle.dll
```

### `virtualaudio/` — 签名内核驱动

`OBSERVED`

```
WemeetVirtualAudio.sys      69,448 B
WemeetVirtualAudio.inf      11,820 B
wemeetvirtualaudio.cat      12,998 B   Authenticode catalog
Devcon.exe                  683,056 B  设备安装工具
```

用途：会中音频路由 / 虚拟麦克风。

### `virtualdisplay/` — 虚拟显示适配器

`OBSERVED`

```
WMVirtualDisplayInstall.exe   196,136 B
WMVirtualDisplayUninstall.exe 164,904 B
WMVirtualDisplaySDK.dll       249,384 B
VDACtrl.dll                   177,768 B
DAACTRL.dll                   150,632 B
vda/x64/  VDAInstaller.exe  VirtualDisplayAdapter.dll  .inf  .cat
```

## 9. 复刻映射

| WeMeet 格式 | Electron 复刻建议 |
|---|---|
| `module.res`（"meet" fb 字符串表） | 普通 JSON：`{ "zh": {...}, "en": {...} }` + 占位符模板（用 `Intl`/自研插值）。无需自定义二进制格式 |
| `Asset/*.rcc`（Qt qres） | 直接放文件到模块 `assets/` 目录；CSS 对应 QSS 语义 |
| `resources.wres`（ZIP + fb） | 模块内 `assets/` 目录 + `assets.json` 索引（逻辑名→路径 + 限定符） |
| `nxres/resources.fb`（aapt） | 用 JSON 索引替代；限定符沿用 Android 约定（`-dark`、`-zh-CN`），运行时按 `prefers-color-scheme`/`navigator.language` 匹配 |
| `*.pag` | Lottie（`.json`）替代 |

**核心设计启示**：WeMeet 的资源体系复用了 **Android 的资源限定符模型**（aapt + `res/drawable-*`）—— 这是一套成熟的、可跨端复用的资产组织方式。自研 Electron 应用建议直接采用这个模型（JSON 索引 + 限定符目录），而不是自造二进制容器。
