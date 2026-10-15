import os from 'node:os';
import { WebSocketServer, WebSocket } from 'ws';
import {
  RTCPeerConnection,
  MediaStreamTrack,
  type RTCRtpReceiver,
} from 'werift';
import { MeetingRooms, type AdmissionResult, type KickOutResult, type StateChange } from './rooms';
import type {
  DeviceInfo,
  GroupMemberInfo,
  JoinMeetingAdaptor,
  MediaControl,
  WireEvent,
  WireRequest,
  WireResponse,
} from './protocol';

/**
 * Signal + mini-SFU server. Runs inside the `signal` utilityProcess host
 * (docs 06 §1 service-host model).
 *
 * Architecture mirrors the reversed WeMeet stack (docs/09):
 *  - control plane = IM group: login → joinGroup → group custom messages
 *    (MediaControl) → onGroupMemberChange (membership is authoritative here)
 *  - media plane = XCast channel: joinChannel → publish tracks → server
 *    forwards each publisher's RTP to every other member (SFU, not P2P)
 *  - media follows signalling: a dropped socket tears down the channel too
 *    (WeMeet analogue: rejoin_channel_on_xmpp_join_success_)
 *  - heartbeat: ws ping/pong (WeMeet analogue: StartXcastHeartBeat)
 *
 * Phase 9 adds the full control plane (docs/09 §7): the host/co-host role
 * model and every state verb WeMeet broadcasts over its group custom messages
 * — raise hand, speaking, role transfer, kick-out, pin, share-audio, video
 * pause, watermark. Roles are enforced **here**, never in the renderer: a
 * client can only ask, the server decides and then pushes the authoritative
 * snapshot to the whole group.
 *
 * Media forwarding is pair-wise: per (subscriber, publisher) one server-side
 * RTCPeerConnection carrying that publisher's tracks, so the client can map
 * an inbound stream to exactly one remote member without renegotiation.
 */

const DEFAULT_PORT = 9369;
const HEARTBEAT_MS = 15_000;

interface SdpMessage {
  type: string;
  sdp: string;
}

interface ConnState {
  ws: WebSocket;
  alive: boolean;
  /** publisher side: browser → server */
  pubPc?: RTCPeerConnection;
  publishedTracks: MediaStreamTrack[];
  /** published track → its receiver (for PLI keyframe requests upstream) */
  receivers: Map<MediaStreamTrack, RTCRtpReceiver>;
}

export class SignalServer {
  private readonly rooms = new MeetingRooms();
  private readonly conns = new Map<string, ConnState>();
  /** `${subscriberConnId}|${publisherConnId}` → pc carrying publisher→subscriber media */
  private readonly subPcs = new Map<string, RTCPeerConnection>();
  private wss?: WebSocketServer;
  private heartbeat?: NodeJS.Timeout;
  private nextConn = 1;
  private nextReqId = 1;
  /**
   * Whether *this* process owns the signalling port. On a second machine the
   * local service starts happily and the client would silently join its own
   * private group, so the join page has to be able to tell "I host" from
   * "somebody else hosts" and say so out loud.
   */
  private hosting = false;
  /** connId → pending server-offer per publisher connId */
  private readonly pendingSubOffers = new Map<string, Map<string, RTCPeerConnection>>();

  constructor(
    private readonly options: {
      port?: number;
      log?: (msg: string, ...rest: unknown[]) => void;
    } = {},
  ) {}

  private log(msg: string, ...rest: unknown[]): void {
    (this.options.log ?? (() => undefined))(`[signal] ${msg}`, ...rest);
  }

  /** Returns the bound port; resolves even when another instance owns it. */
  start(): Promise<{ port: number; shared: boolean }> {
    const port = this.options.port ?? DEFAULT_PORT;
    return new Promise((resolve) => {
      const wss = new WebSocketServer({ host: '0.0.0.0', port });
      wss.on('listening', () => {
        this.wss = wss;
        this.hosting = true;
        this.heartbeat = setInterval(() => this.pulse(), HEARTBEAT_MS);
        this.log(`listening on 0.0.0.0:${port}`);
        resolve({ port, shared: false });
      });
      wss.on('error', (e: NodeJS.ErrnoException) => {
        if (e.code === 'EADDRINUSE') {
          this.log(`port ${port} already bound by another instance — sharing it`);
          resolve({ port, shared: true });
        } else {
          throw e;
        }
      });
      wss.on('connection', (ws) => this.onConnection(ws));
    });
  }

  stop(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const pc of this.subPcs.values()) void pc.close();
    for (const c of this.conns.values()) void c.pubPc?.close();
    this.wss?.close();
  }

  /** ws URLs a client can dial: loopback first, then LAN addresses. */
  endpoints(): string[] {
    const port = this.options.port ?? DEFAULT_PORT;
    const urls = [`ws://127.0.0.1:${port}`];
    for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
      if (/loopback/i.test(name)) continue;
      for (const a of addrs ?? []) {
        if (a.family === 'IPv4' && !a.internal) urls.push(`ws://${a.address}:${port}`);
      }
    }
    return urls;
  }

  stats(): { groups: number; connections: number } {
    return { groups: this.rooms.groupCount, connections: this.conns.size };
  }

  /** True when this process owns the signalling/SFU port (host role). */
  isHosting(): boolean {
    return this.hosting;
  }

  // ---- connection lifecycle ------------------------------------------------

  private onConnection(ws: WebSocket): void {
    const connId = `c${this.nextConn++}`;
    const state: ConnState = { ws, alive: true, publishedTracks: [], receivers: new Map() };
    this.conns.set(connId, state);
    ws.on('pong', () => (state.alive = true));
    ws.on('message', (data) => {
      void this.onMessage(connId, state, String(data)).catch((e) =>
        this.log('message handling failed:', String(e)),
      );
    });
    ws.on('close', () => this.onDrop(connId));
    ws.on('error', () => this.onDrop(connId));
  }

  private pulse(): void {
    for (const [connId, s] of this.conns) {
      if (!s.alive) {
        s.ws.terminate();
        this.onDrop(connId);
        continue;
      }
      s.alive = false;
      s.ws.ping();
    }
  }

  private onDrop(connId: string): void {
    const state = this.conns.get(connId);
    if (!state) return;
    this.conns.delete(connId);
    void state.pubPc?.close();
    // Tear down every pair-wise subscriber PC touching this connection.
    for (const [key, pc] of this.subPcs) {
      if (key.startsWith(`${connId}|`) || key.endsWith(`|${connId}`)) {
        void pc.close();
        this.subPcs.delete(key);
      }
    }
    this.pendingSubOffers.delete(connId);
    const quit = this.rooms.dropConnection(connId);
    if (quit) {
      this.log(`member left: ${quit.left.user_id} from ${quit.groupId}`);
      this.broadcast(quit.notifyConnIds, {
        event: 'onGroupMemberChange',
        params: {
          joined: [],
          left: [quit.left],
          promoted: quit.promoted,
          ...this.rooms.snapshot(quit.groupId),
        },
      });
    }
  }

  // ---- request dispatch ----------------------------------------------------

  private async onMessage(connId: string, state: ConnState, raw: string): Promise<void> {
    const msg = JSON.parse(raw) as WireRequest;
    const reply = (r: Omit<WireResponse, 'id'>): void =>
      this.send(state.ws, { ...r, id: msg.id });

    // A rejected request must always get an answer. Without this a client that
    // asks for something illegal (join before login, join twice, target a
    // member who is not here) would sit there until its own timeout, with no
    // way to tell "denied" from "lost".
    try {
      await this.dispatch(connId, state, msg, reply);
    } catch (e) {
      this.log(`${String(msg.op)} rejected:`, errText(e));
      reply({ ok: false, error: errText(e) });
    }
  }

  private async dispatch(
    connId: string,
    state: ConnState,
    msg: WireRequest,
    reply: (r: Omit<WireResponse, 'id'>) => void,
  ): Promise<void> {
    switch (msg.op) {
      case 'login': {
        const p = msg.params ?? {};
        const userId = String(p.user_id ?? `user_${connId}`);
        this.rooms.login(connId, userId);
        reply({ ok: true, result: { user_id: userId } });
        return;
      }

      // ---- business plane (Phase 10, docs 09 §6 step 2) -----------------------

      case 'joinMeeting': {
        const p = msg.params ?? {};
        const result = this.rooms.requestAdmission(connId, String(p.group_id), {
          user_id: String(p.user_id),
          nickname: String(p.nickname ?? p.user_id),
          device_info: (p.device_info as DeviceInfo) ?? {
            platform: process.platform,
            app_version: '0.1.0',
          },
        });
        this.log(
          `${result.admission} for ${String(p.user_id)} into ${result.groupId}` +
            (result.mediaConfig ? ` video=${result.mediaConfig.video.width}x${result.mediaConfig.video.height}` : ''),
        );
        reply({ ok: true, result: this.adaptorFor(connId, result) });
        // The host has to know somebody is at the door.
        this.notifyWaitingRoom(result.groupId);
        return;
      }

      case 'setWaitingRoom': {
        const p = msg.params ?? {};
        const change = this.rooms.setWaitingRoom(connId, asBool(p['enabled']));
        reply({ ok: true, result: this.rooms.snapshot(change.groupId) });
        // Closing the room lets everyone already queued in.
        for (const { connId: waiterConn, token } of change.drained) {
          const waiter = this.conns.get(waiterConn);
          if (waiter) {
            this.send(waiter.ws, {
              event: 'onAdmissionUpdate',
              params: {
                ...this.grantedAdaptor(change.groupId, token),
                waiting_room_size: 0,
              },
            });
          }
        }
        this.notifyWaitingRoom(change.groupId);
        return;
      }

      case 'getWaitingRoom': {
        const view = this.rooms.waitingRoomView(connId);
        reply({ ok: true, result: view });
        return;
      }

      case 'admitMember': {
        const p = msg.params ?? {};
        const granted = this.rooms.admitMember(connId, asUserId(p['user_id']));
        const waiter = this.conns.get(granted.waiterConnId);
        if (waiter) {
          // The waiter gets the same answer it would have got had it asked at
          // the door — including a fresh token and the media config.
          this.send(waiter.ws, {
            event: 'onAdmissionUpdate',
            params: this.adaptorFor(granted.waiterConnId, granted),
          });
        }
        this.log(`admitted ${asUserId(p['user_id'])} into ${granted.groupId}`);
        reply({ ok: true, result: this.rooms.snapshot(granted.groupId) });
        this.notifyWaitingRoom(granted.groupId);
        return;
      }

      case 'rejectMember': {
        const p = msg.params ?? {};
        const groupId = this.rooms.groupOf(connId) ?? '';
        const res = this.rooms.rejectMember(connId, asUserId(p['user_id']));
        const victim = this.conns.get(res.victimConnId);
        if (victim) {
          this.send(victim.ws, {
            event: 'onAdmissionUpdate',
            params: {
              admission: 'rejected',
              endpoints: this.endpoints(),
              reason: '主持人拒绝了你的入会请求',
              waiting_room_size: 0,
            },
          });
        }
        reply({ ok: true, result: this.rooms.snapshot(groupId) });
        this.notifyWaitingRoom(groupId);
        return;
      }
      case 'joinGroup': {
        const p = msg.params ?? {};
        const result = this.rooms.joinGroup(
          connId,
          String(p.group_id),
          {
            user_id: String(p.user_id),
            nickname: String(p.nickname ?? p.user_id),
            device_info: (p.device_info as DeviceInfo) ?? {
              platform: process.platform,
              app_version: '0.1.0',
            },
          },
          // Phase 10: the token the business plane issued. Without it the
          // client skipped admission, and we refuse.
          p.media_auth_token,
        );
        this.log(`${result.self.user_id} joined group ${result.groupId} (${result.members.length} members)`);
        reply({ ok: true, result });
        this.broadcast(result.notifyConnIds, {
          event: 'onGroupMemberChange',
          params: {
            joined: [result.self],
            left: [],
            ...this.rooms.snapshot(result.groupId),
          },
        });
        return;
      }
      case 'quitGroup': {
        const quit = this.rooms.quitGroup(connId);
        if (quit) {
          this.broadcast(quit.notifyConnIds, {
            event: 'onGroupMemberChange',
            params: {
              joined: [],
              left: [quit.left],
              promoted: quit.promoted,
              ...this.rooms.snapshot(quit.groupId),
            },
          });
        }
        reply({ ok: true, result: quit ? { group_id: quit.groupId } : null });
        return;
      }
      case 'sendGroupCustomMessage': {
        const p = msg.params ?? {};
        const data = p.data as Record<string, unknown>;
        // MediaControl-shaped messages are cached as member state (docs 09 §7).
        if (data && data['type'] === 'MediaControl') {
          const applied = this.rooms.applyMediaControl(
            connId,
            data['control'] as Partial<MediaControl>,
          );
          // Echo the refreshed snapshot: the sender's own row is rendered from
          // the server's copy, so it must learn what was actually stored.
          reply({ ok: true, result: this.rooms.snapshot(applied.groupId) });
          this.broadcast(applied.notifyConnIds, {
            event: 'onGroupCustomMessage',
            params: { group_id: applied.groupId, from: applied.from, data },
          });
          return;
        }
        const peers = this.rooms.peersOf(connId);
        reply({ ok: true });
        this.broadcast(
          peers.map((m) => m.connId),
          {
            event: 'onGroupCustomMessage',
            params: { group_id: this.rooms.groupOf(connId), from: connId, data },
          },
        );
        return;
      }
      case 'joinChannel':
        await this.onJoinChannel(connId, state, msg, reply);
        return;
      case 'leaveChannel': {
        await this.teardownMedia(connId);
        reply({ ok: true });
        return;
      }
      case 'channelIce': {
        const p = msg.params ?? {};
        if (p.candidate && state.pubPc) {
          await state.pubPc.addIceCandidate(p.candidate as RTCIceCandidateInit);
        }
        reply({ ok: true });
        return;
      }
      case 'subscribeAnswer': {
        const p = msg.params ?? {};
        const pubConn = String(p.publisher_conn ?? '');
        const pc = this.pendingSubOffers.get(connId)?.get(pubConn);
        if (pc) {
          await pc.setRemoteDescription(p.answer as unknown as RTCSessionDescriptionInit);
          this.pendingSubOffers.get(connId)?.delete(pubConn);
        }
        reply({ ok: true });
        return;
      }
      case 'subscribeIce': {
        const p = msg.params ?? {};
        const pc = this.subPcs.get(`${connId}|${String(p.publisher_conn ?? '')}`);
        if (pc && p.candidate) await pc.addIceCandidate(p.candidate as RTCIceCandidateInit);
        reply({ ok: true });
        return;
      }

      // ---- control plane (Phase 9, docs 09 §7) --------------------------------

      case 'setHandRaise':
        return this.applyControl(connId, 'UpdateStreamHandRaise', reply, (rooms) =>
          rooms.applySelfState(connId, { hand_raised: asBool(msg.params?.['raised']) }),
        );
      case 'setShareAudio':
        return this.applyControl(connId, 'SetUserShareAudio', reply, (rooms) =>
          rooms.applySelfState(connId, { share_audio: asBool(msg.params?.['enabled']) }),
        );
      case 'setVideoPaused':
        return this.applyControl(connId, 'OnVideoStreamPause', reply, (rooms) =>
          rooms.applySelfState(connId, { video_paused: asBool(msg.params?.['paused']) }),
        );
      case 'changeHost':
        return this.applyControl(connId, 'HandleChangeHost', reply, (rooms) =>
          rooms.changeHost(connId, asUserId(msg.params?.['user_id'])),
        );
      case 'setCoHost':
        return this.applyControl(connId, 'HandleCoHostChange', reply, (rooms) =>
          rooms.setCoHost(connId, asUserId(msg.params?.['user_id']), asBool(msg.params?.['enabled'])),
        );
      case 'pinUser':
        return this.applyControl(connId, 'UpdatePinUserInfo', reply, (rooms) =>
          rooms.pinUser(connId, asUserId(msg.params?.['user_id']), asBool(msg.params?.['pinned'])),
        );
      case 'setWatermark':
        return this.applyControl(connId, 'SetWatermarkTime', reply, (rooms) =>
          rooms.setWatermark(connId, Number(msg.params?.['seconds'] ?? 0)),
        );
      case 'kickOut':
        return this.onKickOut(connId, asUserId(msg.params?.['user_id']), reply);

      /**
       * UpdateSelfSpeak is the one control verb that is *not* cached: speaking
       * changes many times a second and a late joiner gains nothing from it, so
       * it rides the ordinary custom-message broadcast path.
       */
      case 'setSpeaking': {
        try {
          const self = this.rooms.requireMemberInGroup(connId);
          reply({ ok: true });
          this.broadcast(
            this.rooms.peersOf(connId).map((m) => m.connId),
            {
              event: 'onGroupCustomMessage',
              params: {
                group_id: this.rooms.groupOf(connId),
                from: self,
                data: { type: 'UpdateSelfSpeak', speaking: asBool(msg.params?.['speaking']) },
              },
            },
          );
        } catch (e) {
          reply({ ok: false, error: errText(e) });
        }
        return;
      }

      default:
        reply({ ok: false, error: `unknown op: ${String(msg.op)}` });
    }
  }

  // ---- business plane plumbing (Phase 10) --------------------------------------

  /**
   * Shape the wire `JoinMeetingAdaptor` (wemeet_pb `JoinMeetingResponseAdaptor`
   * analogue). `endpoints` is the server's answer to "which host should I talk
   * to" — previously a human-typed string on the join page.
   */
  private adaptorFor(connId: string, result: AdmissionResult): JoinMeetingAdaptor {
    const base: JoinMeetingAdaptor = {
      admission: result.admission,
      group_id: result.groupId,
      media_config: result.mediaConfig ?? this.rooms.mediaConfigFor(result.groupId),
      endpoints: this.endpoints(),
      waiting_room_size: result.waitingRoomSize,
      reason: result.reason,
    };
    if (result.admission === 'granted' && result.token) {
      const user = this.rooms.loggedInUserOf(connId);
      base.media_auth_token = result.token;
      base.im_config = {
        host_addr: { host: '127.0.0.1', port: this.options.port ?? DEFAULT_PORT },
        user_auth_info: { user_id: user ?? '', token: result.token },
      };
    }
    return base;
  }

  /** The granted form, for a waiter the host just let in. */
  private grantedAdaptor(groupId: string, token: string): JoinMeetingAdaptor {
    return {
      admission: 'granted',
      group_id: groupId,
      media_config: this.rooms.mediaConfigFor(groupId),
      endpoints: this.endpoints(),
      media_auth_token: token,
    };
  }

  /** Tell whoever is hosting that the queue at the door moved. */
  private notifyWaitingRoom(groupId: string): void {
    const group = this.rooms.snapshot(groupId);
    for (const connId of this.rooms.hostConnIds(groupId)) {
      const s = this.conns.get(connId);
      if (s) {
        this.send(s.ws, {
          event: 'onWaitingRoomChange',
          params: {
            group_id: groupId,
            open: this.rooms.isWaitingRoomOpen(groupId),
            entries: this.rooms.waitingRoomOf(groupId),
          },
        });
      }
    }
  }

  // ---- control plane plumbing ---------------------------------------------------

  /**
   * Run one permission-checked mutation: a rejection becomes an error reply, a
   * success becomes an authoritative snapshot pushed to everyone concerned.
   * Clients only ever *ask*; they never decide their own state.
   */
  private applyControl(
    connId: string,
    verb: string,
    reply: (r: Omit<WireResponse, 'id'>) => void,
    run: (rooms: MeetingRooms) => StateChange,
  ): void {
    let change: StateChange;
    try {
      change = run(this.rooms);
    } catch (e) {
      reply({ ok: false, error: errText(e) });
      return;
    }
    this.log(`${verb} by ${connId} (${this.rooms.roleOf(connId)})`);
    reply({ ok: true, result: change.snapshot });
    this.pushSnapshot(verb, change);
  }

  private pushSnapshot(verb: string, change: StateChange): void {
    this.broadcast(change.notifyConnIds, {
      event: 'onMeetingStateChange',
      params: { verb, changed: change.changed, ...change.snapshot },
    });
  }

  /**
   * HandleKickOutNotify. The victim is told first (so its UI can say why),
   * then its media is torn down and the socket closed — the signalling plane
   * stays authoritative, exactly as for an ordinary disconnect.
   */
  private onKickOut(
    connId: string,
    targetUserId: string,
    reply: (r: Omit<WireResponse, 'id'>) => void,
  ): void {
    let res: KickOutResult;
    try {
      res = this.rooms.kickOut(connId, targetUserId);
    } catch (e) {
      reply({ ok: false, error: errText(e) });
      return;
    }
    const victim = this.conns.get(res.victimConnId);
    if (victim) {
      this.send(victim.ws, {
        event: 'onKickOutNotify',
        params: { reason: '你已被主持人移出会议', by: this.rooms.memberInfo(connId)?.nickname },
      });
    }
    this.log(`kicked ${res.left.user_id} from ${res.groupId}`);
    reply({ ok: true, result: res.snapshot });
    this.pushSnapshot('HandleKickOutNotify', {
      groupId: res.groupId,
      changed: [res.left],
      notifyConnIds: res.notifyConnIds,
      snapshot: res.snapshot,
    });
    void this.teardownMedia(res.victimConnId).finally(() => {
      this.conns.get(res.victimConnId)?.ws.close();
    });
  }

  // ---- media plane (XCast channel analogue) --------------------------------

  private async onJoinChannel(
    connId: string,
    state: ConnState,
    msg: WireRequest,
    reply: (r: Omit<WireResponse, 'id'>) => void,
  ): Promise<void> {
    const p = msg.params ?? {};
    const groupId = this.rooms.groupOf(connId);
    if (!groupId || String(p.channel_id) !== groupId) {
      reply({ ok: false, error: 'joinGroup first, channel_id must equal group_id' });
      return;
    }
    const offer = p.offer as SdpMessage;
    if (!offer?.sdp) {
      reply({ ok: false, error: 'params.offer required' });
      return;
    }

    // Publisher PC: server is ICE-lite (controlled side), trickle over WS.
    const pubPc = new RTCPeerConnection({ iceLite: true, iceUseIpv4: true });
    state.pubPc = pubPc;
    pubPc.onIceCandidate.subscribe((candidate) => {
      if (candidate) {
        this.send(state.ws, {
          event: 'onChannelIce',
          params: { candidate: candidate.toJSON() },
        });
      }
    });
    pubPc.onTrack.subscribe((track) => {
      state.publishedTracks.push(track);
      const transceiver = pubPc.getTransceivers().find((t) => t.receiver.track === track);
      if (transceiver) state.receivers.set(track, transceiver.receiver);
      this.log(`track from ${connId}: ${track.kind} (${state.publishedTracks.length} total)`);
      this.forwardToPeers(connId, track);
    });

    await pubPc.setRemoteDescription(offer as unknown as RTCSessionDescriptionInit);
    const answer = await pubPc.createAnswer();
    await pubPc.setLocalDescription(answer);
    reply({ ok: true, result: { answer: pubPc.localDescription } });

    // Everyone already publishing must be delivered to this newcomer.
    for (const peer of this.rooms.peersOf(connId)) {
      const peerState = this.conns.get(peer.connId);
      for (const track of peerState?.publishedTracks ?? []) {
        this.addSubscriberTrack(peer.connId, connId, track);
      }
    }
  }

  /** Forward one published track to every other group member (SFU relay). */
  private forwardToPeers(publisherConn: string, track: MediaStreamTrack): void {
    for (const peer of this.rooms.peersOf(publisherConn)) {
      this.addSubscriberTrack(publisherConn, peer.connId, track);
    }
  }

  private addSubscriberTrack(
    publisherConn: string,
    subscriberConn: string,
    inTrack: MediaStreamTrack,
  ): void {
    const subscriber = this.conns.get(subscriberConn);
    if (!subscriber) return;
    const key = `${subscriberConn}|${publisherConn}`;
    let pc = this.subPcs.get(key);
    if (!pc) {
      pc = new RTCPeerConnection({ iceLite: true, iceUseIpv4: true });
      this.subPcs.set(key, pc);
      const ws = subscriber.ws;
      pc.onIceCandidate.subscribe((candidate) => {
        if (candidate) {
          this.send(ws, {
            event: 'onSubscribeIce',
            params: { publisher_conn: publisherConn, candidate: candidate.toJSON() },
          });
        }
      });
    }

    const outTrack = new MediaStreamTrack({ kind: inTrack.kind });
    outTrack.streamId = `pub:${publisherConn}`;
    // RTP forward: publisher → subscriber. RTCP (PLI etc.) flows back so the
    // browser encoder learns about packet loss (standard SFU relay).
    let keyframeRequested = inTrack.kind !== 'video';
    inTrack.onReceiveRtp.subscribe((rtp) => {
      try {
        outTrack.writeRtp(rtp.serialize());
      } catch {
        /* track stopped mid-forward */
      }
      // A subscriber attaching mid-stream lands inside a GOP and can never
      // decode until a keyframe arrives — ask the publisher for one through
      // its receiver (PLI-on-subscribe, the standard SFU move).
      if (!keyframeRequested) {
        keyframeRequested = true;
        const receiver = this.conns.get(publisherConn)?.receivers.get(inTrack);
        const mediaSsrc = rtp.header.ssrc;
        for (const delay of [0, 800, 1600]) {
          setTimeout(() => {
            void receiver?.sendRtcpPLI(mediaSsrc);
          }, delay);
        }
      }
    });
    outTrack.onReceiveRtcp.subscribe((rtcp) => {
      try {
        inTrack.writeRtcp(rtcp);
      } catch {
        /* publisher gone */
      }
    });
    pc.addTrack(outTrack);

    void this.negotiateSubscriber(pc, subscriber, publisherConn, key);
  }

  private memberInfoOf(connId: string): GroupMemberInfo | null {
    return this.rooms.memberInfo(connId);
  }

  /** Server offers the subscriber PC; client answers via subscribeAnswer. */
  private async negotiateSubscriber(
    pc: RTCPeerConnection,
    subscriber: ConnState,
    publisherConn: string,
    key: string,
  ): Promise<void> {
    const subConn = key.split('|')[0] ?? '';
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      let byPub = this.pendingSubOffers.get(subConn);
      if (!byPub) {
        byPub = new Map();
        this.pendingSubOffers.set(subConn, byPub);
      }
      byPub.set(publisherConn, pc);
      const memberInfo = this.memberInfoOf(publisherConn);
      this.send(subscriber.ws, {
        event: 'onSubscribeOffer',
        params: {
          publisher_conn: publisherConn,
          publisher: memberInfo,
          offer: pc.localDescription,
        },
      });
    } catch (e) {
      this.log('subscriber negotiation failed:', String(e));
    }
  }

  private async teardownMedia(connId: string): Promise<void> {
    const state = this.conns.get(connId);
    if (state?.pubPc) {
      await state.pubPc.close();
      state.pubPc = undefined;
      state.publishedTracks = [];
    }
    for (const [key, pc] of this.subPcs) {
      if (key.startsWith(`${connId}|`) || key.endsWith(`|${connId}`)) {
        await pc.close();
        this.subPcs.delete(key);
      }
    }
    this.pendingSubOffers.delete(connId);
  }

  // ---- plumbing --------------------------------------------------------------

  private broadcast(connIds: string[], event: WireEvent): void {
    for (const id of connIds) {
      const s = this.conns.get(id);
      if (s) this.send(s.ws, event);
    }
  }

  private send(ws: WebSocket, msg: WireEvent | WireResponse): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
}

/** RPC surface exposed on the service pipe (meeting_signal.*). */
export function signalRpc(server: SignalServer): Record<string, (payload: unknown) => unknown> {
  return {
    'meeting_signal.getEndpoint': () => ({
      urls: server.endpoints(),
      /** true when this machine runs the signalling + SFU service. */
      hosting: server.isHosting(),
    }),
    'meeting_signal.stats': () => server.stats(),
  };
}

/** Coerce a wire field to a strict boolean — "false" must not read as truthy. */
function asBool(value: unknown): boolean {
  return value === true || value === 1 || value === 'true';
}

function asUserId(value: unknown): string {
  return String(value ?? '');
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export { DEFAULT_PORT as SIGNAL_DEFAULT_PORT };
