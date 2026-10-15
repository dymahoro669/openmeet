/**
 * In-meeting page (Phase 10): the full join sequence plus the meeting control plane.
 *
 * Flow mirrors the reversed WeMeet stack (docs/09 §6/§9):
 *   login → joinMeeting (business plane: admission + MediaConfig) → joinGroup
 *   → joinChannel → publish local tracks → onSubscribeOffer → remote tracks.
 *
 * The order matters and is the whole point of Phase 10: **capture parameters
 * come from the server, not from this file**. `media_config` arrives in the
 * join_meeting response and every getUserMedia / sender encoding below is built
 * from it. Before Phase 10 this page hardcoded 640x360 and the server had no
 * say at all.
 *
 * Phase 9 rule, still governing everything else (docs/09 §7):
 *   **会中一切状态变更都走信令面广播，不走媒体面。**
 */
const statusEl = document.getElementById('status');
const membersEl = document.getElementById('members');
const localVideo = document.getElementById('localVideo');
const stageEl = document.getElementById('stage');
const connStateEl = document.getElementById('connectionState');
const roleBadgeEl = document.getElementById('roleBadge');
const watermarkEl = document.getElementById('watermark');
const hostOnlyEl = document.getElementById('hostOnly');
const waitingRoomEl = document.getElementById('waitingRoom');

const ROLE_LABELS = { host: '主持人', cohost: '联席主持人', participant: '参会者' };

const state = {
  localStream: null,
  shareStream: null,
  ws: null,
  userId: `u_${Math.random().toString(36).slice(2, 10)}`,
  meetingId: '',
  pubPc: null,
  /** publisher_conn → { pc, publisher, tile } */
  subs: new Map(),
  /** user_id → GroupMemberInfo (from joinGroup / snapshots) */
  members: new Map(),
  /** meeting-level settings (watermark etc.) */
  setting: { watermark_time: 0 },
  /** user_ids currently flagged as speaking — transient, never persisted */
  speaking: new Set(),
  muted: false,
  cameraOn: false,
  sharing: false,
  handRaised: false,
  shareAudio: false,
  videoPaused: false,
  reqId: 0,
  pending: new Map(),
  /** the signalling endpoint this client actually joined */
  serverUrl: '',
  /** local audio analyser driving UpdateSelfSpeak */
  audioCtx: null,
  speakingTimer: null,
  lastSpeakingSent: false,
  /** wemeet_pb MediaConfig — arrives with the joinMeeting response (Phase 10) */
  mediaConfig: null,
  /** media_auth_token issued by joinMeeting; joinGroup must present it */
  mediaAuthToken: null,
  /** server-declared signalling endpoints (Phase 10; raced from Phase 11 on) */
  endpoints: [],
  /** false while the socket is down; the status line says so explicitly */
  connected: false,
  /** successful reconnects this session — observable, and asserted in e2e */
  reconnects: 0,
  /** set by 「离开会议」/被踢 so a deliberate exit never triggers a reconnect */
  leaving: false,
  /** waiting room, host-side view */
  waitingRoom: { open: false, entries: [] },
};

function setStatus(text, ok = true) {
  statusEl.textContent = text;
  statusEl.dataset.ok = String(ok);
}

// ---- snapshot & role helpers ---------------------------------------------------

function selfInfo() {
  return state.members.get(state.userId) ?? null;
}

function myRole() {
  return selfInfo()?.biz_info?.role ?? 'participant';
}

function isHost() {
  return myRole() === 'host';
}

function canPin() {
  return myRole() === 'host' || myRole() === 'cohost';
}

/**
 * Replace the whole view from an authoritative snapshot. Called for
 * joinGroup's result and for every onGroupMemberChange / onMeetingStateChange.
 */
function applySnapshot({ members, setting }) {
  if (Array.isArray(members)) {
    state.members.clear();
    for (const m of members) state.members.set(m.user_id, m);
  }
  if (setting) state.setting = setting;
  // Members that left must not keep a speaking highlight.
  for (const id of [...state.speaking]) if (!state.members.has(id)) state.speaking.delete(id);
  render();
}

function render() {
  pruneSubscriptions();
  renderIdentity();
  renderSelfControls();
  renderMembers();
  renderRemoteTiles();
  renderWatermark();
  renderWaitingRoom();
  showSignallingLine();
  mirrorToHost();
}

/**
 * Always show *which* signalling service this client joined and how many
 * people its group holds. When two machines silently end up in two private
 * groups, this line is the only thing that makes it visible.
 */
function showSignallingLine() {
  const peers = [...state.members.values()].filter((m) => m.user_id !== state.userId).length;
  const link = state.connected ? '' : '（已断开）';
  connStateEl.textContent = `信令 ${state.serverUrl}${link} ｜ 群内 ${peers + 1} 人 ｜ ${
    state.pubPc?.connectionState ?? '未发布'
  }${state.subs.size ? ` +${state.subs.size} 路订阅` : ''}`;
}

function renderIdentity() {
  const role = myRole();
  roleBadgeEl.textContent = ROLE_LABELS[role];
  roleBadgeEl.dataset.role = role;
  hostOnlyEl.hidden = !isHost();
}

/**
 * Keep the self-control labels in step with the *snapshot*, not with the click
 * that produced it. If a control is ever changed from elsewhere — or the
 * optimistic label was wrong — the button must not keep lying.
 */
function renderSelfControls() {
  const biz = selfInfo()?.biz_info ?? {};
  setButton('toggleHand', !!biz.hand_raised, biz.hand_raised ? '放下举手' : '举手');
  setButton('toggleShareAudio', !!biz.share_audio, biz.share_audio ? '停止共享音频' : '共享音频');
  setButton('toggleVideoPause', !!biz.video_paused, biz.video_paused ? '恢复视频' : '暂停视频');
  const wm = state.setting?.watermark_time > 0;
  setButton('toggleWatermark', wm, wm ? '关闭水印' : '开启水印');
}

// ---- member list ---------------------------------------------------------------

function tag(text, tone) {
  const el = document.createElement('span');
  el.className = 'tag';
  el.textContent = text;
  if (tone) el.dataset.tone = tone;
  return el;
}

function roleBadge(role) {
  const el = document.createElement('span');
  el.className = 'badge';
  el.textContent = ROLE_LABELS[role] ?? role;
  el.dataset.role = role;
  return el;
}

function actionButton(label, handler) {
  const b = document.createElement('button');
  b.textContent = label;
  b.addEventListener('click', handler);
  return b;
}

function renderMembers() {
  membersEl.textContent = '';
  const rows = [...state.members.values()].sort((a, b) => {
    const rank = { host: 0, cohost: 1, participant: 2 };
    return rank[a.biz_info?.role] - rank[b.biz_info?.role] || a.join_time - b.join_time;
  });

  for (const m of rows) {
    const mine = m.user_id === state.userId;
    const biz = m.biz_info ?? {};
    const speaking = state.speaking.has(m.user_id);

    const li = document.createElement('li');
    li.className = 'member';
    li.dataset.userId = m.user_id;
    li.dataset.speaking = String(speaking);

    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = `${m.nickname}${mine ? '（我）' : ''}`;
    li.append(name, roleBadge(biz.role));

    if (biz.pinned) li.append(tag('📌 已钉选'));
    if (biz.hand_raised) li.append(tag('✋ 已举手'));
    if (speaking) li.append(tag('正在讲话', 'good'));
    if (m.media_control?.muted) li.append(tag('已静音', 'bad'));
    if (m.media_control?.camera_on === false) li.append(tag('摄像头关闭', 'bad'));
    if (m.media_control?.sharing) li.append(tag('共享屏幕', 'good'));
    if (biz.video_paused) li.append(tag('已暂停视频'));
    if (biz.share_audio) li.append(tag('共享音频'));

    const actions = document.createElement('span');
    actions.className = 'actions';
    if (!mine) {
      // Show-only: the server re-checks every one of these independently.
      if (isHost() && biz.role !== 'host') {
        actions.append(
          actionButton('移交主持', () => control('changeHost', { user_id: m.user_id })),
          actionButton(biz.role === 'cohost' ? '取消联席' : '设为联席', () =>
            control('setCoHost', { user_id: m.user_id, enabled: biz.role !== 'cohost' }),
          ),
          actionButton('移出', () => control('kickOut', { user_id: m.user_id })),
        );
      }
      if (canPin()) {
        actions.append(
          actionButton(biz.pinned ? '取消钉选' : '钉选', () =>
            control('pinUser', { user_id: m.user_id, pinned: !biz.pinned }),
          ),
        );
      }
    }
    li.append(actions);
    membersEl.append(li);
  }
}

/**
 * Drop subscriptions whose publisher is no longer in the group.
 *
 * A peer that reconnects comes back as a *new* connection id, so the server
 * sends a fresh subscribe offer — but the old sub PC is keyed by the dead id
 * and would otherwise sit there for the rest of the session, holding a peer
 * connection open and inflating the "+N 路订阅" counter. Snapshots always carry
 * the full member list, so a publisher missing from it has genuinely left.
 */
function pruneSubscriptions() {
  for (const [publisherConn, sub] of [...state.subs]) {
    const userId = sub.publisher?.user_id;
    if (!userId || state.members.has(userId)) continue;
    sub.pc.close();
    sub.tile?.remove();
    state.subs.delete(publisherConn);
  }
}

function renderRemoteTiles() {
  for (const [, sub] of state.subs) {
    if (!sub.tile) continue;
    const publisher = state.members.get(sub.publisher?.user_id);
    const role = publisher?.biz_info?.role ?? 'participant';
    sub.tile.dataset.speaking = String(state.speaking.has(sub.publisher?.user_id));
    const label = sub.tile.querySelector('h3');
    label.textContent = '';
    label.append(document.createTextNode(sub.publisher?.nickname ?? '远端'));
    label.append(roleBadge(role));
    if (publisher?.biz_info?.hand_raised) label.append(tag('✋'));
  }
  stageEl.dataset.many = String(state.subs.size > 1);
}

function renderWatermark() {
  const on = state.setting?.watermark_time > 0;
  watermarkEl.dataset.on = String(on);
  if (!on) return;
  watermarkEl.textContent = `OpenMeet · ${new Date().toLocaleTimeString()}`;
  clearInterval(renderWatermark.timer);
  renderWatermark.timer = setInterval(renderWatermark, 1000);
}

/** Host-side mirror stays in sync for the meeting-records page. */
function mirrorToHost() {
  const rows = [...state.members.values()].map((m) => ({
    id: m.user_id,
    name: m.nickname,
    role: m.biz_info?.role ?? 'participant',
    muted: !!m.media_control?.muted,
    camera: !!m.media_control?.camera_on,
    sharing: !!m.media_control?.sharing,
    handRaised: !!m.biz_info?.hand_raised,
    local: m.user_id === state.userId,
  }));
  window.native
    .call('meeting', 'setState', {
      muted: state.muted,
      cameraOn: state.cameraOn,
      sharing: state.sharing,
      role: myRole(),
      members: rows,
    })
    .catch(() => undefined);
}

// ---- WebSocket signalling (TIM-group analogue) --------------------------------

/**
 * Access is staged, not single-shot (docs/09 §6 `PereStageAddrData` /
 * `OnNetworkAccessPereConnection`): the server hands back a list of candidate
 * addresses and the client works down it instead of giving up on the first
 * refusal. Two candidates are in flight a beat apart, so a slow-but-alive
 * address still beats a fast-dead one.
 */
const RACE = { timeoutMs: 2500, staggerMs: 250 };

/**
 * Make a socket the current one. Deliberately separate from `connectOnce`:
 * a race has speculative sockets in flight, and only the winner may become
 * the live connection — otherwise a probe quietly replaces the real one.
 */
function adoptSocket(ws) {
  ws.onmessage = (e) => onWire(JSON.parse(e.data));
  ws.onclose = () => {
    state.connected = false;
    if (state.leaving) return;
    connStateEl.textContent = `信令 ${state.serverUrl} 已断开，正在重连…`;
    void reconnectLoop();
  };
  state.ws = ws;
  return ws;
}

/** Open one socket. Attaches no wire handlers — the caller adopts the winner. */
function connectOnce(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error(`${url} 连接超时`));
    }, timeoutMs);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve(ws);
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error(`${url} 无法连接`));
    };
  });
}

/**
 * Try the candidate endpoints in order, overlapping them slightly. Resolves
 * with the socket **and** the URL that won — which endpoint actually answered
 * is worth showing, because Phase 8's two-machines bug was invisible precisely
 * for lack of that.
 */
function connectWithRace(urls, { timeoutMs = RACE.timeoutMs, staggerMs = RACE.staggerMs } = {}) {
  const list = [...new Set((urls || []).filter(Boolean))];
  if (list.length === 0) return Promise.reject(new Error('没有可用的信令地址'));

  return new Promise((resolve, reject) => {
    const errors = [];
    let index = 0;
    let inFlight = 0;
    let settled = false;

    const fail = () => {
      if (settled) return;
      settled = true;
      clearInterval(pacer);
      reject(new Error(`所有信令地址均不可用：${errors.join('；')}`));
    };

    const start = () => {
      if (settled || index >= list.length) {
        if (inFlight === 0) fail();
        return;
      }
      const url = list[index++];
      inFlight += 1;
      connectOnce(url, timeoutMs).then(
        (ws) => {
          inFlight -= 1;
          if (settled) {
            ws.close();
            return;
          }
          settled = true;
          clearInterval(pacer);
          resolve({ ws, url });
        },
        (e) => {
          inFlight -= 1;
          errors.push(e.message);
          if (inFlight === 0 && index >= list.length) fail();
        },
      );
    };

    const pacer = setInterval(start, staggerMs);
    start(); // the first candidate goes now, not after a stagger beat
  });
}

// ---- reconnection (IXcastReconnectDelegate analogue) ---------------------------

const RECONNECT_DELAYS = [500, 1000, 2000, 4000, 8000];
let reconnectAttempt = 0;
let reconnecting = false;

/**
 * The reversed client's rule (docs/09 §6): **signalling is authoritative, the
 * media channel follows it.** So on a drop we do not try to patch anything up
 * in place — we re-establish signalling, redo admission (which mints a fresh
 * token, because the old one was consumed) and only then rebuild the media
 * channel, mirroring `rejoin_channel_on_xmpp_join_success_`.
 */
async function reconnectLoop() {
  if (reconnecting || state.leaving) return;
  reconnecting = true;
  try {
    for (;;) {
      if (state.leaving) return;
      const delay = RECONNECT_DELAYS[Math.min(reconnectAttempt, RECONNECT_DELAYS.length - 1)];
      reconnectAttempt += 1;
      setStatus(`信令连接断开，${delay / 1000}s 后重连（第 ${reconnectAttempt} 次）…`, false);

      await new Promise((r) => setTimeout(r, delay));
      if (state.leaving) return;

      // The server told us which addresses it answers on; race those rather
      // than pinning to whatever happened to work last time.
      const candidates = state.endpoints.length ? state.endpoints : [state.serverUrl];
      let winner;
      try {
        winner = await connectWithRace(candidates);
      } catch (e) {
        setStatus(`重连失败：${e.message}`, false);
        continue;
      }

      state.serverUrl = winner.url;
      adoptSocket(winner.ws);
      state.connected = true;
      setStatus(`信令已重连 ${winner.url}，正在重新入会…`);
      try {
        await rejoinAfterReconnect();
        reconnectAttempt = 0;
        state.reconnects += 1;
        return;
      } catch (e) {
        setStatus(`重连后入会失败（${e.message}），将再次重连…`, false);
        try {
          state.ws.close();
        } catch {
          /* already gone */
        }
      }
    }
  } finally {
    reconnecting = false;
    // A socket that died again while we were re-joining would have been ignored
    // by the guard above — pick the loop back up so recovery still completes.
    if (!state.leaving && !state.connected) {
      setTimeout(() => void reconnectLoop(), RECONNECT_DELAYS[0]);
    }
  }
}

/** login → joinMeeting → joinGroup → joinChannel, without re-capturing media. */
async function rejoinAfterReconnect() {
  for (const { pc } of state.subs.values()) pc.close();
  state.subs.clear();
  state.pubPc?.close();
  state.pubPc = null;
  for (const p of state.pending.values()) p.reject(new Error('信令已重连'));
  state.pending.clear();

  const identity = {
    user_id: state.userId,
    nickname: state.nickname,
    device_info: { platform: 'desktop', app_version: '0.1.0' },
  };
  await wsCall('login', identity);
  const adaptor = await wsCall('joinMeeting', {
    group_id: state.meetingId,
    ...identity,
    capability: { camera: true, microphone: true, screen_share: true },
  });
  state.mediaConfig = adaptor.media_config || state.mediaConfig;
  state.mediaAuthToken = adaptor.media_auth_token || null;
  if (adaptor.endpoints?.length) state.endpoints = adaptor.endpoints;

  if (adaptor.admission === 'waiting_room') {
    setStatus('重连成功，但需重新等候主持人允许入会…');
    return;
  }
  if (adaptor.admission === 'rejected') {
    setStatus(adaptor.reason || '重连后未能进入会议', false);
    return;
  }

  const joined = await wsCall('joinGroup', {
    group_id: state.meetingId,
    ...identity,
    media_auth_token: adaptor.media_auth_token,
  });
  applySnapshot(joined);
  setStatus(`已重新入会（${state.members.size} 人在会），正在重建媒体频道…`);
  // The signalling plane is back; only now does the media channel follow.
  await joinChannel(state.meetingId);
  publishControl();
  setStatus(`重连完成（${state.members.size} 人在会）`);
}

function wsCall(op, params) {
  return new Promise((resolve, reject) => {
    const id = ++state.reqId;
    state.pending.set(id, { resolve, reject });
    state.ws.send(JSON.stringify({ id, op, params }));
    setTimeout(() => {
      if (state.pending.delete(id)) reject(new Error(`${op} 超时`));
    }, 15000);
  });
}

/**
 * Ask the server to change something. The optimistic local update keeps the
 * UI responsive; the snapshot that comes back is what actually counts.
 */
async function control(op, params) {
  try {
    const snapshot = await wsCall(op, params);
    if (snapshot) applySnapshot(snapshot);
    // Waiting-room ops answer with the group snapshot, which says nothing
    // about the queue — ask for it explicitly.
    if (WAITING_ROOM_OPS.has(op)) await refreshWaitingRoom();
  } catch (e) {
    // Permission denials arrive as plain errors — show them verbatim.
    setStatus(e.message, false);
    render();
  }
}

const WAITING_ROOM_OPS = new Set([
  'setWaitingRoom',
  'admitMember',
  'rejectMember',
]);

async function refreshWaitingRoom() {
  if (!isHost()) return;
  try {
    const view = await wsCall('getWaitingRoom', {});
    state.waitingRoom = { open: !!view.open, entries: view.entries || [] };
    renderWaitingRoom();
  } catch {
    /* a co-host that just lost the role simply has no view to fetch */
  }
}

function onWire(msg) {
  if (msg.id !== undefined) {
    const p = state.pending.get(msg.id);
    if (p) {
      state.pending.delete(msg.id);
      msg.ok ? p.resolve(msg.result) : p.reject(new Error(msg.error || 'server error'));
    }
    return;
  }
  switch (msg.event) {
    case 'onGroupMemberChange': {
      applySnapshot(msg.params);
      for (const m of msg.params?.left ?? []) {
        setStatus(`${m.nickname} 已离开会议`);
      }
      if (msg.params?.promoted) {
        setStatus(`${msg.params.promoted.nickname} 已接任主持人`);
      }
      break;
    }
    case 'onMeetingStateChange':
      applySnapshot(msg.params);
      break;
    case 'onGroupCustomMessage':
      onGroupMessage(msg.params);
      break;
    case 'onSubscribeOffer':
      void onSubscribeOffer(msg.params);
      break;
    case 'onChannelIce':
      if (state.pubPc && msg.params.candidate) {
        void state.pubPc.addIceCandidate(msg.params.candidate);
      }
      break;
    case 'onSubscribeIce': {
      const sub = state.subs.get(msg.params.publisher_conn);
      if (sub && msg.params.candidate) void sub.pc.addIceCandidate(msg.params.candidate);
      break;
    }
    case 'onKickOutNotify':
      onKickedOut(msg.params);
      break;
    case 'onWaitingRoomChange':
      state.waitingRoom = {
        open: !!msg.params.open,
        entries: msg.params.entries || [],
      };
      renderWaitingRoom();
      break;
    case 'onAdmissionUpdate':
      onAdmissionUpdate(msg.params);
      break;
  }
}

/**
 * The host let us in (or turned us away) while we sat in the waiting room.
 * On admission we run the rest of the join sequence with the token that
 * arrives here — the client never had one before.
 */
function onAdmissionUpdate(params) {
  if (params.admission === 'granted') {
    state.mediaConfig = params.media_config || state.mediaConfig;
    state.mediaAuthToken = params.media_auth_token || null;
    setStatus('主持人已允许你入会，正在进入会议…');
    void enterMeeting(params.media_auth_token);
  } else {
    setStatus(params.reason || '你未能进入该会议', false);
    setTimeout(() => window.native.openPage('openmeet://page/welcome'), 1800);
  }
}

/**
 * Group custom messages. Two kinds, deliberately handled differently:
 *  - MediaControl    → cached by the server, so it also arrives with every
 *                      snapshot; applying it keeps the list in step.
 *  - UpdateSelfSpeak → transient, never cached, so it only moves the highlight.
 */
function onGroupMessage({ from, data }) {
  if (!data || !from?.user_id) return;
  const member = state.members.get(from.user_id);
  if (!member) return;

  if (data.type === 'MediaControl') {
    member.media_control = { ...member.media_control, ...data.control };
  } else if (data.type === 'UpdateSelfSpeak') {
    if (data.speaking) state.speaking.add(from.user_id);
    else state.speaking.delete(from.user_id);
  } else {
    return;
  }
  render();
}

function onKickedOut(params) {
  state.leaving = true;
  setStatus(params?.reason || '你已被移出会议', false);
  stopEverything();
  setTimeout(() => window.native.openPage('openmeet://page/welcome'), 1500);
}

// ---- media plane (XCast channel analogue) -------------------------------------

/**
 * Capture, using the MediaConfig the server negotiated for this meeting.
 * Every constraint below comes from `state.mediaConfig` — the client does not
 * get a say, which is the entire reason the business plane exists.
 */
async function startMedia() {
  const mc = state.mediaConfig;
  try {
    state.localStream = await navigator.mediaDevices.getUserMedia({
      video: mc
        ? { width: mc.video.width, height: mc.video.height, frameRate: mc.video.frame_rate }
        : true,
      audio: mc
        ? { sampleRate: mc.audio.sample_rate, channelCount: mc.audio.channels }
        : true,
    });
    localVideo.srcObject = state.localStream;
    state.cameraOn = true;
    watchLocalSpeech();
    return true;
  } catch (e) {
    const reason =
      e && e.name === 'NotAllowedError'
        ? '权限被拒绝'
        : e && e.name === 'NotFoundError'
          ? '未找到摄像头/麦克风设备'
          : e.message || String(e);
    setStatus(`无法采集音视频：${reason}（${e.name || 'Error'}）`, false);
    return false;
  }
}

/**
 * Apply the negotiated bitrate ceilings to the live senders. This is what
 * makes MediaConfig more than decoration: without it every client would encode
 * at whatever its own defaults happen to be.
 */
async function applySenderLimits() {
  const mc = state.mediaConfig;
  if (!mc) return;
  for (const sender of state.pubPc?.getSenders() ?? []) {
    if (!sender.track) continue;
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
    const ceiling = sender.track.kind === 'video' ? mc.video.max_bitrate : mc.audio.max_bitrate;
    params.encodings[0].maxBitrate = ceiling;
    try {
      await sender.setParameters(params);
    } catch {
      /* some platforms refuse; the negotiated ceiling is best-effort */
    }
  }
}

/**
 * UpdateSelfSpeak from real audio energy. Local mic only — peers signal their
 * own, so nobody broadcasts a speaking flag on anyone else's behalf.
 */
function watchLocalSpeech() {
  const track = state.localStream?.getAudioTracks()[0];
  if (!track) return;
  const Ctx = window.AudioContext ?? window.webkitAudioContext;
  if (!Ctx) return;
  const ctx = new Ctx();
  state.audioCtx = ctx;
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  ctx.createMediaStreamSource(new MediaStream([track])).connect(analyser);
  const buf = new Uint8Array(analyser.frequencyBinCount);

  const tick = () => {
    analyser.getByteFrequencyData(buf);
    const avg = buf.reduce((a, b) => a + b, 0) / buf.length;
    const speaking = avg > 12;
    if (speaking && !state.muted) state.speaking.add(state.userId);
    else state.speaking.delete(state.userId);
    if (speaking !== state.lastSpeakingSent) {
      state.lastSpeakingSent = speaking;
      if (state.ws?.readyState === WebSocket.OPEN) {
        void wsCall('setSpeaking', { speaking }).catch(() => undefined);
      }
      render();
    }
    state.speakingTimer = setTimeout(tick, 200);
  };
  tick();
}

/** joinChannel: publish local tracks to the SFU. */
async function joinChannel(meetingId) {
  const pc = new RTCPeerConnection();
  state.pubPc = pc;
  for (const track of state.localStream.getTracks()) {
    pc.addTrack(track, state.localStream);
  }
  pc.onicecandidate = (e) => {
    if (e.candidate) {
      void wsCall('channelIce', { channel_id: meetingId, candidate: e.candidate.toJSON() }).catch(
        () => undefined,
      );
    }
  };
  pc.onconnectionstatechange = () => showSignallingLine();
  await applySenderLimits();

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  const { answer } = await wsCall('joinChannel', {
    channel_id: meetingId,
    offer: { type: offer.type, sdp: offer.sdp },
  });
  await pc.setRemoteDescription(answer);
  setStatus('已发布本地媒体到频道（等待远端加入…）');
}

/** Server offers us a publisher's tracks — one sub PC per remote member. */
async function onSubscribeOffer({ publisher_conn, publisher, offer }) {
  const pc = new RTCPeerConnection();
  state.subs.set(publisher_conn, { pc, publisher, tile: null });
  pc.onicecandidate = (e) => {
    if (e.candidate) {
      void wsCall('subscribeIce', {
        publisher_conn,
        candidate: e.candidate.toJSON(),
      }).catch(() => undefined);
    }
  };
  pc.ontrack = (e) => {
    ensureRemoteTile(publisher_conn);
    const sub = state.subs.get(publisher_conn);
    const video = sub.tile.querySelector('video');
    video.srcObject = e.streams[0];
    setStatus(`已收到 ${publisher?.nickname ?? '远端'} 的音视频（中心服务器转发）`);
    renderRemoteTiles();
  };
  pc.onconnectionstatechange = () => showSignallingLine();
  await pc.setRemoteDescription(offer);
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  await wsCall('subscribeAnswer', { publisher_conn, answer: { type: answer.type, sdp: answer.sdp } });
}

function ensureRemoteTile(publisherConn) {
  const sub = state.subs.get(publisherConn);
  if (!sub || sub.tile) return;
  const tile = document.createElement('div');
  tile.className = 'tile';
  const video = document.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  const h3 = document.createElement('h3');
  h3.textContent = sub.publisher?.nickname ?? '远端';
  tile.append(video, h3);
  stageEl.append(tile);
  sub.tile = tile;
  stageEl.dataset.many = String(state.subs.size > 1);
}

// ---- controls ------------------------------------------------------------------

function setButton(id, on, label) {
  const b = document.getElementById(id);
  b.dataset.on = String(on);
  b.textContent = label;
}

/** MediaControl: mute / camera / share still ride the custom-message path. */
function publishControl() {
  render();
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
  void wsCall('sendGroupCustomMessage', {
    data: {
      type: 'MediaControl',
      control: {
        muted: state.muted,
        camera_on: state.cameraOn,
        sharing: state.sharing,
      },
    },
  })
    // The server echoes the refreshed snapshot so our own row shows what the
    // server actually stored, not what we optimistically assumed.
    .then((snapshot) => snapshot && applySnapshot(snapshot))
    .catch((e) => setStatus(`状态广播失败：${e.message}`, false));
}

document.getElementById('toggleMute').addEventListener('click', () => {
  if (!state.localStream) return setStatus('尚无本地流', false);
  state.muted = !state.muted;
  for (const t of state.localStream.getAudioTracks()) t.enabled = !state.muted;
  setButton('toggleMute', !state.muted, state.muted ? '取消静音' : '静音');
  publishControl();
});

document.getElementById('toggleCamera').addEventListener('click', () => {
  if (!state.localStream) return setStatus('尚无本地流', false);
  state.cameraOn = !state.cameraOn;
  for (const t of state.localStream.getVideoTracks()) t.enabled = state.cameraOn;
  setButton('toggleCamera', state.cameraOn, state.cameraOn ? '关闭摄像头' : '开启摄像头');
  publishControl();
});

document.getElementById('toggleShare').addEventListener('click', async () => {
  if (state.sharing) {
    for (const t of state.shareStream.getTracks()) t.stop();
    const camera = state.localStream.getVideoTracks()[0];
    const sender = state.pubPc?.getSenders().find((s) => s.track?.kind === 'video');
    if (sender && camera) await sender.replaceTrack(camera);
    state.shareStream = null;
    state.sharing = false;
    setButton('toggleShare', false, '共享屏幕');
    setStatus('已停止共享，恢复摄像头');
  } else {
    try {
      // Screen capture is negotiated too — MediaConfigShareScreen.
      const sc = state.mediaConfig?.share_screen;
      const share = await navigator.mediaDevices.getDisplayMedia({
        video: sc ? { width: sc.width, height: sc.height, frameRate: sc.frame_rate } : true,
      });
      state.shareStream = share;
      state.sharing = true;
      const sender = state.pubPc?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) await sender.replaceTrack(share.getVideoTracks()[0]);
      if (sc) {
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
        params.encodings[0].maxBitrate = sc.max_bitrate;
        await sender.setParameters(params).catch(() => undefined);
      }
      share.getVideoTracks()[0]?.addEventListener('ended', () => {
        document.getElementById('toggleShare').click();
      });
      setButton('toggleShare', true, '停止共享');
      setStatus('正在共享屏幕（replaceTrack 已切换发送轨）');
    } catch (e) {
      setStatus(`共享屏幕失败：${e.message}`, false);
    }
  }
  publishControl();
});

// --- control-plane buttons (Phase 9) ---

document.getElementById('toggleHand').addEventListener('click', () => {
  state.handRaised = !state.handRaised;
  setButton('toggleHand', state.handRaised, state.handRaised ? '放下举手' : '举手');
  void control('setHandRaise', { raised: state.handRaised });
});

document.getElementById('toggleShareAudio').addEventListener('click', () => {
  state.shareAudio = !state.shareAudio;
  setButton('toggleShareAudio', state.shareAudio, state.shareAudio ? '停止共享音频' : '共享音频');
  void control('setShareAudio', { enabled: state.shareAudio });
});

document.getElementById('toggleVideoPause').addEventListener('click', async () => {
  state.videoPaused = !state.videoPaused;
  for (const t of state.localStream?.getVideoTracks() ?? []) t.enabled = !state.videoPaused;
  setButton('toggleVideoPause', state.videoPaused, state.videoPaused ? '恢复视频' : '暂停视频');
  void control('setVideoPaused', { paused: state.videoPaused });
});

document.getElementById('toggleWatermark').addEventListener('click', () => {
  const on = !(state.setting?.watermark_time > 0);
  setButton('toggleWatermark', on, on ? '关闭水印' : '开启水印');
  void control('setWatermark', { seconds: on ? 300 : 0 });
});

function stopEverything() {
  clearTimeout(state.speakingTimer);
  clearInterval(renderWatermark.timer);
  void state.audioCtx?.close().catch(() => undefined);
  for (const { pc } of state.subs.values()) pc.close();
  state.pubPc?.close();
  state.ws?.close();
  for (const t of state.localStream?.getTracks() ?? []) t.stop();
}

document.getElementById('leave').addEventListener('click', async () => {
  state.leaving = true;
  try {
    if (state.ws?.readyState === WebSocket.OPEN) {
      await wsCall('leaveChannel', {}).catch(() => undefined);
      await wsCall('quitGroup', {}).catch(() => undefined);
    }
  } finally {
    stopEverything();
    try {
      await window.native.call('meeting', 'end', {
        participants: Math.max(1, state.members.size),
      });
    } catch (e) {
      setStatus(`结束会议记录失败：${e.message}`, false);
    }
    window.native.openPage('openmeet://page/welcome');
  }
});

// ---- boot: login → joinMeeting → joinGroup → joinChannel (docs 09 §6) ---------

/**
 * Everything after admission: capture with the negotiated config, join the
 * group with the token, then publish. Split out of the boot sequence because a
 * client released from the waiting room re-enters through exactly this path.
 */
async function enterMeeting(token) {
  const meetingId = state.meetingId;
  const mediaOk = await startMedia();
  try {
    const joined = await wsCall('joinGroup', {
      group_id: meetingId,
      user_id: state.userId,
      nickname: state.nickname,
      device_info: { platform: 'desktop', app_version: '0.1.0' },
      media_auth_token: token,
    });
    applySnapshot(joined);
    const role = myRole();
    setStatus(`已加入会议群组（${state.members.size} 人在会，你是${ROLE_LABELS[role]}）`);
    if (mediaOk) await joinChannel(meetingId);
    publishControl();
  } catch (e) {
    setStatus(`入会失败：${e.message}`, false);
  }
}

/** Host-side waiting room: who is queued, and the switch that opens it. */
function renderWaitingRoom() {
  waitingRoomEl.textContent = '';
  if (!isHost()) {
    waitingRoomEl.hidden = true;
    return;
  }
  waitingRoomEl.hidden = false;

  const toggle = document.createElement('button');
  toggle.id = 'toggleWaitingRoom';
  toggle.dataset.on = String(state.waitingRoom.open);
  toggle.textContent = state.waitingRoom.open ? '关闭等候室' : '开启等候室';
  toggle.addEventListener('click', () =>
    void control('setWaitingRoom', { enabled: !state.waitingRoom.open }),
  );
  waitingRoomEl.append(toggle);

  if (!state.waitingRoom.entries.length) {
    const empty = document.createElement('span');
    empty.className = 'label';
    empty.textContent = '　等候室暂无成员';
    waitingRoomEl.append(empty);
    return;
  }
  for (const entry of state.waitingRoom.entries) {
    const row = document.createElement('div');
    row.className = 'member';
    row.dataset.userId = entry.user_id;
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = `${entry.nickname}（等待中）`;
    const actions = document.createElement('span');
    actions.className = 'actions';
    actions.append(
      actionButton('允许入会', () => control('admitMember', { user_id: entry.user_id })),
      actionButton('拒绝', () => control('rejectMember', { user_id: entry.user_id })),
    );
    row.append(name, actions);
    waitingRoomEl.append(row);
  }
}

(async () => {
  const session = await window.native.call('meeting', 'getState').catch(() => null);
  if (!session?.meetingId) {
    setStatus('没有进行中的会议（请从加入页进入）', false);
    return;
  }
  state.nickname = session.nickname || '我';
  state.meetingId = session.meetingId;
  document.getElementById('meetingTitle').textContent = `会议 ${session.meetingId}`;
  const server = session.signalServer || 'ws://127.0.0.1:9369';
  state.serverUrl = server;
  showSignallingLine();

  try {
    // A single verified address at boot — the join page already probed it.
    // Racing earns its keep from here on, where `endpoints` is known.
    const winner = await connectWithRace([server]);
    adoptSocket(winner.ws);
    state.serverUrl = winner.url;
    state.connected = true;
    setStatus(`信令已连接 ${state.serverUrl}，正在请求入会…`);
    await wsCall('login', {
      user_id: state.userId,
      nickname: state.nickname,
      device_info: { platform: 'desktop', app_version: '0.1.0' },
    });

    // Step 2 of the WeMeet sequence (docs/09 §6): a business request whose
    // response carries admission, the media config and an auth token. Nothing
    // touches the group until this comes back.
    const adaptor = await wsCall('joinMeeting', {
      group_id: state.meetingId,
      user_id: state.userId,
      nickname: state.nickname,
      device_info: { platform: 'desktop', app_version: '0.1.0' },
      capability: { camera: true, microphone: true, screen_share: true },
    });
    state.mediaConfig = adaptor.media_config;
    state.mediaAuthToken = adaptor.media_auth_token;
    state.endpoints = adaptor.endpoints || [];
    if (state.mediaConfig) {
      setStatus(
        `服务端已下发媒体参数：视频 ${state.mediaConfig.video.width}x${state.mediaConfig.video.height} ` +
          `@${state.mediaConfig.video.max_bitrate / 1000}kbps`,
      );
    }

    if (adaptor.admission === 'waiting_room') {
      setStatus('你正在等候室中，等待主持人允许入会…');
      renderWaitingRoom();
      return;
    }
    if (adaptor.admission === 'rejected') {
      setStatus(adaptor.reason || '你未能进入该会议', false);
      return;
    }
    await enterMeeting(adaptor.media_auth_token);
  } catch (e) {
    setStatus(`入会失败：${e.message}`, false);
  }
})();
