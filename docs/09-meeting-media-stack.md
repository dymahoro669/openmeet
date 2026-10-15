# 09 — 会议媒体栈：信令、媒体引擎与入会编排

> 逆向对象：WeMeet 3.45.10.411（Windows x64）。本文只提取**架构与契约形状**，
> 不涉及协议互通、不还原加密。证据标注：`OBSERVED`（字节/导出表证据）、
> `INFERRED`（由观察推导）、`UNKNOWN`。
> 复现脚本：PE 导出/导入表解析与字符串提取（Python 直接解析，见每节命令）。

## 1. 媒体栈总览（OBSERVED）

调用链：**UI 模块（modules/inmeeting/inmeeting_group.dll 等）→ wemeet_platform.dll → 三个引擎**。

| 组件 | 文件 | 大小 | 证据 | 角色 |
|---|---|---|---|---|
| 平台汇聚层 | wemeet_platform.dll | 10.1 MB | 18041 个导出 | 会议业务编排（`wemeetsdk::MeetingServiceImpl`） |
| IM 引擎 | imsdk.dll | 27.7 MB | 1451 导出；wemeet_platform 导入 65 个 TIM* 函数 | 信令与成员关系 |
| QUIC 传输 | tquic.dll | 4.6 MB | 导入 `TnetQuicRequest::{Connect,SendRequest,AddHeaders,CloseConnection,GetTnetStates}` 15 函数 | 业务 API 请求/响应 |
| 媒体引擎 | xcast.dll | 25.1 MB | 223 导出，wemeet_platform 导入 139 个 | 音视频管线 + 频道 |
| 编解码 | xcast_codec.dll、libr264.dll、libt265.dll、libr265decoder.dll | — | 导出表 | H.264/H.265 编解码 |
| AI 媒体 | xnn_media.dll、TNN.dll、XmagicDll.dll、YTFaceTracker.dll、beautify.dll、scene_recognize.dll、libdeepsr*.dll | — | 文件名/导出 | 美颜、超分、人脸识别、场景识别 |

复现：`python exports.py wemeet_platform.dll`（18041 exports）；
`python imports.py wemeet_platform.dll` → `xcast.dll: 139 funcs / ImSDK.dll: 65 funcs / tquic.dll: 15 funcs`。
xcast.dll sha256 = `21235014f1ad49f05f254731c0fdb106883406b473c94180db92eb861008707a`（REA open_binary）。

## 2. 信令 = IM 群组模型（OBSERVED）

wemeet_platform 静态导入的 ImSDK 函数包括（imports.py 输出节选）：

```
TIMLogin
TIMGetLoginStatus
TIMGroupJoin
TIMGroupGetJoinedGroupList
```

日志字符串（strings.py 提取）：

```
[ImGroupRouter] GetJoinedGroupListFromLocalDB success, found:
[im_group] ApplyJoinGroup SerializeToString failed
[im_group] ApplyJoinGroup send request
ParseJoinedGroupListFromJsonStr: Failed to parse json:
QueryJoinedGroups success, found:
```

另有一套 **XMPP stanza** 通道：`xmpp_join_meeting_req/rsp` 字符串；
`SendLeaveRequest(...)` 的返回类型是 `Future<shared_ptr<Stanza@xmpp>>`
（mangled lambda 类型名可见）——**离会请求以 XMPP stanza 发出**（OBSERVED）。

**结论（INFERRED）**：会议的控制面是一个"群组"——登录 IM → 申请加入群（群 ID 即会议）
→ 会议控制/状态通过群消息与 XMPP stanza 传播；成员列表 = 群成员列表，
本地 DB 缓存已加入群（ImGroupRouter local DB）。

## 3. 业务 API = QUIC 请求/响应（OBSERVED）

`tquic.dll` 提供 `TnetQuicRequest` 客户端：`Connect(host, port, ...)` →
`AddHeaders(k, v)` → `SendRequest(body, len, ...)` → 委托回调 + `GetTnetStates()`
统计。即 HTTP 语义的请求/响应跑在 QUIC 上（对接 conn.wemeet.tencent.com 等，
域名证据见 01 文档）。`SSOPBProtocolEna...`、`JsonToSsoAnycast` 等字符串表明
存在 SSO/anycast 寻址层（INFERRED：接入层地址发现）。

## 4. 媒体引擎 XCast = 管线框架 + 频道模型（OBSERVED）

223 个导出按族划分（exports.py 全量）：

- **生命周期**：`xcast_initialize` / `xcast_startup` / `xcast_shutdown` / `xcast_cycle(+_break)`（主循环）/ `xcast_execute` / `xcast_handle_event`
- **频道**：`xcast_join_channel` / `xcast_leave_channel`
- **管线元素**：`xcast_add_device` / `xcast_add_filter` / `xcast_add_analyzer` / `xcast_add_custom_filter` / `xcast_add_custom_analyzer` / `xcast_add_stream` / `xcast_add_session`（及对应 remove_*）——GStreamer 式 device→filter→analyzer→stream 管线（INFERRED：由命名与帧 API 推断数据流向）
- **帧系统**：`xcast_media_frame_*`（map/unmap/ref/unref/plane/stride/timestamp/metadata）+ `xcast_audio_frame_*` + 帧池（`pool_alloc/pool_get/pool_free`）
- **动态类型**：完整 `xcast_variant_*` / `xcast_varray_*` / `xcast_vdict_*`（int/bool/str/buf/double/media_frame/sharedptr），配置与事件载荷以 variant dict 承载
- **回调注入**：`xcast_set_fire_event_handler`（事件）、`xcast_set_dispatch_main_queue_handler`（主队列派发）、`xcast_set_dns_resolver_handler`（DNS 可替换）
- **属性**：`xcast_set_property` / `xcast_get_property` / `xcast_update_property`；字符串 `CustomCaptureProperty_CameraOpen`、`xcast_property`（OBSERVED）

## 5. 数据模型 = protobuf（wemeet_pb）（OBSERVED）

导出表中的 mangled 名暴露完整类型体系（`wemeet_pb::common::*`、`wemeet_pb::trpc::*`）：

- 媒体：`MediaConfig` / `MediaConfigAudio` / `MediaConfigVideo` / `MediaConfigShareScreen`、`MediaControl` / `MediaControlAudio` / `MediaControlShareAudio`
- 成员/群组：`GroupMember` / `GroupMemberInfo` / `GroupMemberBizInfo` / `BaseGroupMemberInfo`、`GroupInfo`、`HostStatus`
- IM 配置：`ImConfig` / `ImHostAddr` / `ImInfo` / `ImInfoQcloud` / `ImUserAuthInfo`
- 其他：`DeviceInfo`、`AttendeesInfo`、`BreakoutRoomRedirectInfo`、`C2CCallerView` / `C2CUserInfo` / `GroupCallerView`、`LiveStream*`、`ErrorInfo`
- 字段命名约定（字符串证据）：`uint32_enter_room_type`、`uint32_join_meeting_type` —— **字段名带类型前缀**（protobuf 生成器约定）

## 6. 入会编排（INFERRED，方法名/日志时序）

`wemeetsdk::MeetingServiceImpl` 可见方法（mangled 类型名）：

```
JoinMeetingReqPa...  →  OnJoinStatusStart  →  StartMediaJoinTimeoutTimer
OnNetworkAccessPereConnection(PereStageData, vector<PereStageAddrData>, IXcastReconnectDelegate)
OnXcastJoinSuccess(JoinMeetingResponseAdaptor, JoinParam)
StartXcastHeartBeat / StopXcastHeartBe... / OnHeartBeatRespo...
RefreshMediaAuth / StartRefreshMediaS...（媒体鉴权令牌刷新）
RedirectMediaRoom / OnRedirectSucces...（媒体节点重定向）
JoinMediaRoom rejoin_channel_on_xmpp_join_success_（日志：XMPP 重进成功后重进媒体频道）
OnWaitingRoomJoi... / OnJoinMeetingFromWaitingRoomFailure（等候室）
JoinBreakoutRoom / LeaveBreakoutRoom（分组讨论）
```

**时序还原（INFERRED，置信度高）**：

```
login(IM)                                        —— TIMLogin
  → join_meeting 业务请求(tquic)                  —— xcast_join_meeting_req/rsp
       响应含 MediaConfig*/ImConfig/鉴权令牌       —— JoinMeetingResponseAdaptor
  → ApplyJoinGroup(IM 群组)                       —— [im_group] ApplyJoinGroup
  → 媒体接入多阶段地址竞速                          —— PereStageData/PereStageAddrData
  → xcast_join_channel                            —— StartMediaJoinTimeoutTimer 超时保护
  → OnXcastJoinSuccess                            —— 入会影响回调 IMeetingEventSubscriber
  → StartXcastHeartBeat                           —— 媒体通道保活
```

关键设计原则（OBSERVED 方法名推导）：
- **信令面是权威，媒体面跟随**：`rejoin_channel_on_xmpp_join_success_` —— XMPP 重连成功后才重进媒体频道
- **接入分阶段**："Pere" stage 数据含地址列表（多地址竞速，类似 Happy Eyeballs）
- **媒体节点可被服务端重定向**（RedirectMediaRoom）
- **媒体鉴权令牌需要周期刷新**（RefreshMediaAuth）

### 6.1 逐层对照表（OpenMeet 现状）

Phase 8 只实现了第 1、3、7 步；Phase 10 补上第 2 步（业务面）。逐行标注**证据强度**，
避免把 INFERRED 当成事实用。

| # | WeMeet 步骤 | 证据 | OpenMeet | 状态 |
|---|---|---|---|---|
| 1 | `login` → TIMLogin | OBSERVED（导入表） | `login` op，WS 连接即登录 | ✅ Phase 8 |
| 2 | `join_meeting` 业务请求(tquic) → `JoinMeetingResponseAdaptor` | OBSERVED（`xcast_join_meeting_req/rsp` 字符串 + §5 的 `MediaConfig*`/`ImConfig` 类型） | `joinMeeting` op，返回 `JoinMeetingAdaptor`：`admission` + `media_config` + `im_config` + `media_auth_token` + `endpoints` | ✅ Phase 10 |
| 3 | `ApplyJoinGroup`（群=会议号） | OBSERVED（`[im_group] ApplyJoinGroup` 日志） | `joinGroup`，**须带第 2 步发的令牌**，否则拒绝 | ✅ Phase 8，令牌要求 Phase 10 |
| 4 | 多阶段接入地址竞速 | OBSERVED（`PereStageAddrData`/`OnNetworkAccessPereConnection`） | `connectWithRace()`：按 `endpoints[]` 依次发起，相邻候选间隔 `staggerMs=250ms`，首个成功者胜出并**报告胜出地址** | ✅ Phase 11 |
| 5 | `xcast_join_channel` + `StartMediaJoinTimeoutTimer` | OBSERVED（方法名） | `joinChannel`；**无超时保护**，服务端 await 可无限挂起 | ⚠️ 只做了一半 |
| 6 | `OnXcastJoinSuccess` → `IMeetingEventSubscriber` | OBSERVED（`OnXcastJoinSuccess`；接口名） | 无统一事件订阅抽象，散装 `onWire` switch | ❌ 结构性缺口 |
| 7 | `StartXcastHeartBeat` | OBSERVED | ws ping/pong，15s | ✅ Phase 8 |
| 8 | `IXcastReconnectDelegate` → `rejoin_channel_on_xmpp_join_success_` | OBSERVED（日志串 + 委托名） | `reconnectLoop()`：退避重连 → **重新做准入拿新令牌** → `joinGroup` → `joinChannel`。信令面先恢复，媒体面跟随 | ✅ Phase 11 |

**第 2 步为什么必须存在**（不是"顺手加个接口"）：

1. **媒体参数由服务端定**。Phase 8 之前客户端硬编码 `getUserMedia({width:640,height:360})`，
   服务端对"该编到什么码率"没有发言权。`MediaConfig` 是这个发言权的唯一载体。
2. **准入控制在第 2 步判，不在第 3 步**。`OnWaitingRoomJoin` /
   `OnJoinMeetingFromWaitingRoomFailure` 证明 WeMeet 在**入会请求**这一层就有
   "放行 / 等候室 / 拒绝"三态，OpenMeet 原来只有成功/失败两态。
3. **第 4 步竞速的地址来自第 2 步**。Phase 8 那个"两台机器各连各的 9369"的隐形故障，
   根因就是地址由人手工填写；服务端下发候选地址是根治手段。

**未复刻且明确不打算复刻的部分**：`SSOPBProtocolEna…` / `JsonToSsoAnycast` 的
SSO/anycast 寻址、`RefreshMediaAuth` 周期刷新、`RedirectMediaRoom` 节点重定向。
前两者指向腾讯服务端基础设施；后两者在单机自建 SFU 下没有对应物（只有一个节点，
无需重定向；无外部鉴权体系，无需刷新）。

**Phase 11 补充说明（竞速与重连的分工）**：

- 竞速解决的是「**地址不对**」，重连解决的是「**连接断了**」。两者不能互相替代：
  断线后只知道上一个地址，不能证明它还活着，所以要按 `endpoints[]` 再竞速一遍。
- 重连**必须重做准入**（`joinMeeting`），不能拿旧令牌直接 `joinGroup`：
  令牌是一次性且绑定连接的，新连接天然没有令牌。这条约束反过来保证
  「信令面是权威」——回来的客户端要和所有其他人一样从准入开始。
- 角色是**按连接**而非按人的状态。重连后回到参会者，要联席主持得主持人再设一次。
  这与 WeMeet 一致性未知，但符合它「一切状态经信令面广播」的形态。

## 7. 会中控制操作清单（OBSERVED，日志标签串）

从日志标签 soup 提取的控制面操作（节选，即"群自定义消息"承载的动词）：
`NotifyAudioMute`（静音通知）、`UpdateSelfAudio`、`UpdateSelfSpeak`（说话状态）、
`SetUserScreenShare`、`SetUserShareAudio`（共享音频）、`UpdateStreamHand...`、
`OnVideoStreamPau...`（视频流暂停）、`PutHandsDownNot...`（放手通知）、
`HandleKickOutNot...`（被踢）、`HandleChangeHost` / `HandleCoHostChan...`（主持人/联席主持变更）、
`UpdatePinUserInf...`（钉选）、`SetWatermarkTime...`（水印）、`SyncUserStatusTo...`（状态同步）、
`HandleMeetingRoom...MismatchWithSer...`（与服务端状态不一致处理）。

**即：会中一切状态变更（静音/摄像头/共享/举手/主持人）都走信令面广播，不走媒体面。**

## 8. .tk/.tv 文件 = 预分配 KV 存储页（OBSERVED）

18 个 `.tk`/`.tv` 文件（connection_data、media_prefrence、xcast_net_detect、
http_quic_new_、dns_config、cgi_client、host_*、qimei_config、wmp_shared_tkv …）
全部恰好 4096 字节、头部结构一致（类 FlatBuffers vtable）、payload 全零——
**是运行时填充的键值存储空模板，不携带出厂配置**。无参数可提取（该项关闭）。

## 9. 到 OpenMeet 的映射（Phase 8 实现蓝本）

| WeMeet（逆向结论） | OpenMeet 实现 | 保真点 |
|---|---|---|
| TIMLogin | 信令服务 `login` | 先登录再入群 |
| ApplyJoinGroup(群=会议号) | `joinGroup(meetingCode)` | 群即会议室 |
| 群自定义消息传控制（MediaControl* 形状）| `sendGroupCustomMessage`（JSON，字段名仿 wemeet_pb）| 控制走信令面 |
| 群成员列表/变更 = 成员列表 | `onGroupMemberChange` 事件 | 成员权威在信令 |
| xcast_join_channel + 鉴权令牌 | `joinChannel(meetingCode, token)` | 媒体独立于信令建连 |
| 中心服务器转发媒体（SFU 模型）| werift 服务端收 A 轨转发 B | 非 P2P |
| rejoin_channel_on_xmpp_join_success | WS 重连成功后重进 channel | 信令权威、媒体跟随 |
| StartXcastHeartBeat | WS ping/pong 保活 | 心跳在 |
| 服务跑在独立进程（services.config.json 模型，docs 06）| utilityProcess 服务宿主 | 多进程服务模型 |
| TnetQuicRequest（QUIC 请求/响应）| WS JSON-RPC 请求/响应 | 单连接请求/响应（QUIC 在 Node 生态不成熟，传输层替换，语义保留） |

**控制面（Phase 9 补完，§7 清单逐条落位）**：

| WeMeet 动词（OBSERVED） | OpenMeet 实现 | 保真点 |
|---|---|---|
| `HostStatus` / 主持人·联席主持 | `MemberBizInfo.role` + 服务端角色校验 | 角色**只在服务端判**，客户端只决定显示哪些按钮 |
| `NotifyAudioMute` / `UpdateSelfAudio` | `MediaControl.muted` | 仍是群自定义消息 + 服务端缓存 |
| `UpdateSelfSpeak` | `setSpeaking` → `onGroupCustomMessage` | **唯一不缓存**的动词：说话状态对后加入者无意义 |
| `UpdateStreamHandRaise` / `PutHandsDownNot…` | `setHandRaise` → `biz_info.hand_raised` | 入快照 |
| `HandleChangeHost` / `HandleCoHostChan…` | `changeHost` / `setCoHost` | 旧主持人降为联席，不是完全释放 |
| `HandleKickOutNot…` | `kickOut` → `onKickOutNotify` | 先告知被踢者，再拆媒体面并断连 |
| `UpdatePinUserInf…` | `pinUser` → `biz_info.pinned` | 联席也可钉选 |
| `SetUserShareAudio` | `setShareAudio` | |
| `OnVideoStreamPau…` | `setVideoPaused` | 同时关本地发送轨 |
| `SetWatermarkTime…` | `setWatermark` → `MeetingSetting` | 全会范围，仅主持人 |
| `SyncUserStatusTo…`（状态同步） | 每次变更推**全量快照** `onMeetingStateChange` | 漏收广播的客户端下次即收敛，无需客户端各自同步 |

**明确不映射**：腾讯服务器地址、SSO/anycast 寻址、国密、protobuf 字节格式、XMPP 协议本身。
