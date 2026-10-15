import { randomBytes } from 'node:crypto';
import {
  DEFAULT_BIZ_INFO,
  DEFAULT_MEDIA_CONTROL,
  DEFAULT_MEETING_SETTING,
  type AdmissionStatus,
  type DeviceInfo,
  type GroupMemberInfo,
  type GroupSnapshot,
  type LocalCapability,
  type MediaConfig,
  type MediaControl,
  type MeetingSetting,
  type MemberBizInfo,
  type MemberRole,
  type WaitingRoomEntry,
} from './protocol';

/**
 * Pure room/membership/role/admission logic — no I/O, unit-testable.
 *
 * WeMeet analogue (docs/09 §2): the meeting's control plane is an IM *group*;
 * membership is authoritative here and media state arrives as group custom
 * messages (MediaControl), which the server caches so a late joiner sees the
 * current state of every member.
 *
 * Phase 9 completes that plane (docs/09 §7). The rule the whole design rests
 * on is the one WeMeet's logs state explicitly:
 *
 *   **会中一切状态变更都走信令面广播，不走媒体面。**
 *
 * So every mutation lands here, is permission-checked against the caller's
 * role, and is written into the member record — the snapshot is the single
 * source of truth every client renders from. A client that never receives a
 * broadcast still converges the next time the snapshot is sent.
 *
 * Phase 10 (docs/09 §6 step 2) puts a *business plane* in front of the group:
 * nothing may join before the server has decided admission, handed out the
 * MediaConfig it is expected to encode at, and issued a token. The waiting
 * room lives here too, because admission is per-group state that must outlive
 * any single connection.
 */

/** Maximum watermark value we accept (24h). */
const MAX_WATERMARK_SECONDS = 86_400;

/**
 * Above this many publishers the server starts asking for a smaller encode.
 * A real deployment would derive this from measured bandwidth and the SFU's
 * egress budget; we use headcount because that is what we can actually see.
 */
const DOWNSHIFT_MEMBERS = 6;

export const DEFAULT_MEDIA_CONFIG: MediaConfig = {
  video: { width: 640, height: 360, frame_rate: 15, max_bitrate: 500_000 },
  audio: { codec: 'opus', sample_rate: 48_000, channels: 1, max_bitrate: 64_000 },
  share_screen: { width: 1280, height: 720, frame_rate: 15, max_bitrate: 1_500_000 },
};

/** The downshift tier used once a meeting outgrows {@link DOWNSHIFT_MEMBERS}. */
const SMALL_MEDIA_CONFIG: MediaConfig = {
  video: { width: 320, height: 180, frame_rate: 15, max_bitrate: 200_000 },
  audio: { codec: 'opus', sample_rate: 48_000, channels: 1, max_bitrate: 48_000 },
  share_screen: { width: 960, height: 540, frame_rate: 15, max_bitrate: 800_000 },
};

export interface Member {
  /** Connection-scoped key; a user re-joining on a new socket replaces it. */
  connId: string;
  info: GroupMemberInfo;
}

export interface JoinResult {
  groupId: string;
  self: GroupMemberInfo;
  members: GroupMemberInfo[];
  setting: MeetingSetting;
  /** connIds that must be notified about the join. */
  notifyConnIds: string[];
}

/** Result of any mutating control-plane op: who to notify + the new snapshot. */
export interface StateChange {
  groupId: string;
  /** Members affected directly by the change (renderers may highlight these). */
  changed: GroupMemberInfo[];
  /** Every connection that must receive the new snapshot. */
  notifyConnIds: string[];
  snapshot: GroupSnapshot;
}

export interface LeaveResult {
  groupId: string;
  left: GroupMemberInfo;
  notifyConnIds: string[];
  /**
   * Non-null when the departing member was the host and the meeting carried
   * on: WeMeet's succession rule is UNKNOWN (never observed), so this is our
   * own deterministic rule — see `succeedHost`.
   */
  promoted: GroupMemberInfo | null;
}

export interface KickOutResult extends LeaveResult {
  /** The removed member's connection, which must be told why. */
  victimConnId: string;
  /** The meeting as the remaining members must see it. */
  snapshot: GroupSnapshot;
}

/** Outcome of the `join_meeting` business request. */
export interface AdmissionResult {
  admission: AdmissionStatus;
  groupId: string;
  /** Issued only on `granted`; must be presented to `joinGroup`. */
  token?: string;
  mediaConfig?: MediaConfig;
  reason?: string;
  waitingRoomSize: number;
}

export class MeetingRooms {
  /** groupId → connId → member */
  private readonly groups = new Map<string, Map<string, Member>>();
  /** connId → groupId (one group per connection) */
  private readonly byConn = new Map<string, string>();
  /** connId → logged-in user id */
  private readonly logins = new Map<string, string>();
  /** groupId → meeting-level settings */
  private readonly settings = new Map<string, MeetingSetting>();

  login(connId: string, userId: string): void {
    this.logins.set(connId, userId);
  }

  isLoggedIn(connId: string): boolean {
    return this.logins.has(connId);
  }

  /** user_id this connection logged in as, if any. */
  loggedInUserOf(connId: string): string | undefined {
    return this.logins.get(connId);
  }

  /**
   * TIMGroupJoin analogue. The first member of an empty group becomes host.
   *
   * Phase 10: this now insists on the token the business plane issued, so a
   * client cannot skip admission by going straight to the group. The value
   * comes straight off the wire, hence `unknown` — `consumeToken` validates it.
   */
  joinGroup(
    connId: string,
    groupId: string,
    user: { user_id: string; nickname: string; device_info: DeviceInfo },
    mediaAuthToken?: unknown,
  ): JoinResult {
    if (!this.isLoggedIn(connId)) throw new Error('not logged in');
    if (this.byConn.has(connId)) throw new Error('already in a group; quit first');
    this.consumeToken(connId, mediaAuthToken);
    let group = this.groups.get(groupId);
    const createsGroup = !group;
    if (!group) {
      group = new Map();
      this.groups.set(groupId, group);
      this.settings.set(groupId, { ...DEFAULT_MEETING_SETTING });
    }
    const info: GroupMemberInfo = {
      ...user,
      join_time: Date.now(),
      media_control: { ...DEFAULT_MEDIA_CONTROL },
      // A group that did not exist before this join has no host yet.
      biz_info: { ...DEFAULT_BIZ_INFO, role: createsGroup ? 'host' : 'participant' },
    };
    const notifyConnIds = [...group.keys()];
    group.set(connId, { connId, info });
    this.byConn.set(connId, groupId);
    return {
      groupId,
      self: info,
      members: this.members(groupId),
      setting: this.settingOf(groupId),
      notifyConnIds,
    };
  }

  /**
   * TIMGroupQuit analogue. Also the disconnect path.
   *
   * If the host leaves while others remain, the meeting would otherwise be
   * left without anyone able to kick or transfer — so a successor is elected:
   * the longest-tenured co-host, else the longest-tenured participant.
   */
  quitGroup(connId: string): LeaveResult | null {
    const groupId = this.byConn.get(connId);
    if (!groupId) return null;
    const group = this.groups.get(groupId);
    const member = group?.get(connId);
    if (!group || !member) return null;

    const wasHost = member.info.biz_info.role === 'host';
    group.delete(connId);
    this.byConn.delete(connId);
    const notifyConnIds = [...group.keys()];
    const promoted = wasHost ? this.succeedHost(group) : null;
    if (group.size === 0) this.dropGroup(groupId);
    return { groupId, left: member.info, notifyConnIds, promoted };
  }

  /** Oldest co-host, else oldest attendee. Mutates and returns the winner. */
  private succeedHost(group: Map<string, Member>): GroupMemberInfo | null {
    const byJoinTime = [...group.values()].sort((a, b) => a.info.join_time - b.info.join_time);
    const heir =
      byJoinTime.find((m) => m.info.biz_info.role === 'cohost') ?? byJoinTime[0] ?? null;
    if (!heir) return null;
    heir.info.biz_info.role = 'host';
    return heir.info;
  }

  private dropGroup(groupId: string): void {
    this.groups.delete(groupId);
    this.settings.delete(groupId);
    // The meeting itself is gone, so anybody queued for it is not waiting for
    // anything any more. Drop their tokens too, so a late reconnect has to go
    // through admission again.
    for (const connId of [...(this.waiting.get(groupId)?.keys() ?? [])]) {
      this.tokens.delete(connId);
    }
    this.waiting.delete(groupId);
    this.waitingOpen.delete(groupId);
  }

  groupOf(connId: string): string | undefined {
    return this.byConn.get(connId);
  }

  memberInfo(connId: string): GroupMemberInfo | null {
    const groupId = this.byConn.get(connId);
    return (groupId ? this.groups.get(groupId)?.get(connId)?.info : undefined) ?? null;
  }

  roleOf(connId: string): GroupMemberInfo['biz_info']['role'] | null {
    return this.memberInfo(connId)?.biz_info.role ?? null;
  }

  get groupCount(): number {
    return this.groups.size;
  }

  members(groupId: string): GroupMemberInfo[] {
    return [...(this.groups.get(groupId)?.values() ?? [])].map((m) => m.info);
  }

  peersOf(connId: string): Member[] {
    const groupId = this.byConn.get(connId);
    const group = groupId ? this.groups.get(groupId) : undefined;
    if (!group) return [];
    return [...group.values()].filter((m) => m.connId !== connId);
  }

  settingOf(groupId: string): MeetingSetting {
    return { ...(this.settings.get(groupId) ?? DEFAULT_MEETING_SETTING) };
  }

  /** The authoritative view every client renders from. */
  snapshot(groupId: string): GroupSnapshot {
    return {
      group_id: groupId,
      members: this.members(groupId),
      setting: this.settingOf(groupId),
    };
  }

  /** connId of the member with `userId` in `groupId`, if present. */
  private connOfUser(groupId: string, userId: string): string | null {
    for (const [connId, m] of this.groups.get(groupId) ?? []) {
      if (m.info.user_id === userId) return connId;
    }
    return null;
  }

  // ---- control plane (Phase 9, docs 09 §7) -----------------------------------

  /**
   * MediaControl custom message: cache the sender's state and return every
   * other member that must receive the broadcast.
   */
  applyMediaControl(
    connId: string,
    control: Partial<MediaControl>,
  ): { groupId: string; from: GroupMemberInfo; notifyConnIds: string[] } {
    const { groupId, member } = this.requireMember(connId);
    member.info.media_control = { ...member.info.media_control, ...control };
    return {
      groupId,
      from: member.info,
      notifyConnIds: this.othersOf(connId, groupId),
    };
  }

  /**
   * Self-service biz state a member may always change about itself
   * (UpdateStreamHand / SetUserShareAudio / OnVideoStreamPause). Role and pin
   * are excluded on purpose — those go through the guarded ops below.
   */
  applySelfState(connId: string, patch: Partial<Omit<MemberBizInfo, 'role' | 'pinned'>>): StateChange {
    const { groupId, member } = this.requireMember(connId);
    // Pick the three self-service fields explicitly rather than Object.assign:
    // this is the choke point every client message funnels through, so a
    // client that smuggles `role` in must not be able to grant itself a role.
    if (typeof patch.hand_raised === 'boolean') member.info.biz_info.hand_raised = patch.hand_raised;
    if (typeof patch.share_audio === 'boolean') member.info.biz_info.share_audio = patch.share_audio;
    if (typeof patch.video_paused === 'boolean') member.info.biz_info.video_paused = patch.video_paused;
    // Peers only: the initiator already applied the change optimistically and
    // echoes would just re-render what it knows.
    return this.change(groupId, [member.info], this.othersOf(connId, groupId));
  }

  /** UpdateSelfSpeak is transient: broadcast-only, never cached in the snapshot. */
  requireMemberInGroup(connId: string): GroupMemberInfo {
    return this.requireMember(connId).member.info;
  }

  /** HandleChangeHost: only the host can transfer, and the old host steps down. */
  changeHost(actorConn: string, targetUserId: string): StateChange {
    const actor = this.requireMember(actorConn);
    this.requireRole(actor, 'host', '移交主持人');
    const target = this.requireTarget(actor, targetUserId, '移交主持人');
    if (target.connId === actor.member.connId) throw new Error('不能把主持人移交给自己');
    if (target.info.biz_info.role === 'host') throw new Error('对方已经是主持人');

    target.info.biz_info.role = 'host';
    // WeMeet demotes rather than fully releases the outgoing host.
    actor.member.info.biz_info.role = 'cohost';
    return this.change(
      actor.groupId,
      [target.info, actor.member.info],
      [...this.connIdsOf(actor.groupId)],
    );
  }

  /** HandleCoHostChange: only the host may appoint or strip a co-host. */
  setCoHost(actorConn: string, targetUserId: string, isCoHost: boolean): StateChange {
    const actor = this.requireMember(actorConn);
    this.requireRole(actor, 'host', '设置联席主持人');
    const target = this.requireTarget(actor, targetUserId, '设置联席主持人');
    if (target.connId === actor.member.connId) throw new Error('主持人本身就是主持人');
    if (target.info.biz_info.role === 'host') throw new Error('不能修改主持人的角色');

    target.info.biz_info.role = isCoHost ? 'cohost' : 'participant';
    return this.change(actor.groupId, [target.info], [...this.connIdsOf(actor.groupId)]);
  }

  /** HandleKickOutNotify: host-only removal of another member. */
  kickOut(actorConn: string, targetUserId: string): KickOutResult {
    const actor = this.requireMember(actorConn);
    this.requireRole(actor, 'host', '移出会议');
    const target = this.requireTarget(actor, targetUserId, '移出会议');
    if (target.connId === actor.member.connId) throw new Error('不能移出自己，请使用「离开会议」');
    if (target.info.biz_info.role === 'host') throw new Error('不能移出主持人，请先移交主持权');

    const victimConnId = target.connId;
    const groupId = actor.groupId;
    this.groups.get(groupId)?.delete(victimConnId);
    this.byConn.delete(victimConnId);
    const left = target.info;
    const notifyConnIds = [...(this.groups.get(groupId)?.keys() ?? [])];
    return {
      groupId,
      left,
      notifyConnIds,
      promoted: null,
      victimConnId,
      snapshot: this.snapshot(groupId),
    };
  }

  /** UpdatePinUserInfo: a co-host may pin too — that is the usual division. */
  pinUser(actorConn: string, targetUserId: string, pinned: boolean): StateChange {
    const actor = this.requireMember(actorConn);
    this.requireRole(actor, ['host', 'cohost'], '钉选成员');
    const target = this.requireTarget(actor, targetUserId, '钉选成员');
    target.info.biz_info.pinned = pinned;
    return this.change(actor.groupId, [target.info], [...this.connIdsOf(actor.groupId)]);
  }

  /** SetWatermarkTime: meeting-wide, host-only. 0 disables. */
  setWatermark(actorConn: string, seconds: number): StateChange {
    const actor = this.requireMember(actorConn);
    this.requireRole(actor, 'host', '设置水印');
    const value = Math.trunc(Number(seconds));
    if (!Number.isFinite(value) || value < 0 || value > MAX_WATERMARK_SECONDS) {
      throw new Error(`水印秒数需在 0–${MAX_WATERMARK_SECONDS} 之间`);
    }
    const setting = this.settings.get(actor.groupId);
    if (!setting) throw new Error('not in a group');
    setting.watermark_time = value;
    return this.change(actor.groupId, [], [...this.connIdsOf(actor.groupId)]);
  }

  // ---- business plane (Phase 10, docs/09 §6 step 2) --------------------------

  /** connId → media_auth_token handed out by a successful admission. */
  private readonly tokens = new Map<string, string>();
  /** groupId → connId → entry */
  private readonly waiting = new Map<string, Map<string, WaitingRoomEntry>>();
  /** groupId → waiting room open? (host-controlled, survives an empty group) */
  private readonly waitingOpen = new Map<string, boolean>();

  /**
   * `join_meeting` business request. This is the step WeMeet performs *before*
   * touching the group, and it is where admission is decided: straight in, held
   * in the waiting room, or turned away.
   *
   * A group with no members yet has nobody to hold anyone, so its first
   * requester is always let straight in — that is how a locally hosted meeting
   * starts in the first place.
   */
  requestAdmission(
    connId: string,
    groupId: string,
    user: { user_id: string; nickname: string; device_info: DeviceInfo },
  ): AdmissionResult {
    if (!this.isLoggedIn(connId)) throw new Error('not logged in');
    if (this.byConn.has(connId)) throw new Error('already in a meeting; quit first');

    // A second request for the same meeting replaces the first.
    this.forgetWaiting(connId);

    const occupied = (this.groups.get(groupId)?.size ?? 0) > 0;
    const open = this.waitingOpen.get(groupId) ?? false;

    if (occupied && open) {
      this.enqueueWaiting(groupId, connId, user);
      return {
        admission: 'waiting_room',
        groupId,
        mediaConfig: this.mediaConfigFor(groupId),
        waitingRoomSize: this.waiting.get(groupId)?.size ?? 0,
      };
    }

    return this.grant(connId, groupId);
  }

  private grant(connId: string, groupId: string): AdmissionResult {
    const token = randomBytes(16).toString('hex');
    this.tokens.set(connId, token);
    this.forgetWaiting(connId);
    return {
      admission: 'granted',
      groupId,
      token,
      mediaConfig: this.mediaConfigFor(groupId),
      waitingRoomSize: 0,
    };
  }

  /** Consume the token `joinGroup` must present. Single use, per connection. */
  private consumeToken(connId: string, token: unknown): void {
    if (typeof token !== 'string' || !token) {
      throw new Error('joinMeeting first: media_auth_token required');
    }
    if (this.tokens.get(connId) !== token) {
      throw new Error('invalid media_auth_token — re-run joinMeeting');
    }
    this.tokens.delete(connId);
  }

  /**
   * What the client is told to encode at. Decided here, server-side, from what
   * the meeting already looks like — deliberately not from the client's own
   * preference, which is exactly what Phase 8 hardcoded.
   */
  mediaConfigFor(groupId: string): MediaConfig {
    const members = this.groups.get(groupId)?.size ?? 0;
    const base = members >= DOWNSHIFT_MEMBERS ? SMALL_MEDIA_CONFIG : DEFAULT_MEDIA_CONFIG;
    return {
      video: { ...base.video },
      audio: { ...base.audio },
      share_screen: { ...base.share_screen },
    };
  }

  private enqueueWaiting(
    groupId: string,
    connId: string,
    user: { user_id: string; nickname: string },
  ): void {
    let list = this.waiting.get(groupId);
    if (!list) {
      list = new Map();
      this.waiting.set(groupId, list);
    }
    list.set(connId, {
      user_id: user.user_id,
      nickname: user.nickname,
      requested_at: Date.now(),
    });
  }

  private forgetWaiting(connId: string): void {
    for (const list of this.waiting.values()) list.delete(connId);
  }

  waitingRoomOf(groupId: string): WaitingRoomEntry[] {
    return [...(this.waiting.get(groupId)?.values() ?? [])];
  }

  isWaitingRoomOpen(groupId: string): boolean {
    return this.waitingOpen.get(groupId) ?? false;
  }

  /**
   * Host-only: open or close the waiting room. Closing it lets everyone already
   * queued in — which is what an operator means by "关闭等候室" — so the caller
   * gets their connection ids back to send them their admission.
   */
  setWaitingRoom(
    actorConn: string,
    enabled: boolean,
  ): StateChange & { drained: Array<{ connId: string; token: string }> } {
    const actor = this.requireMember(actorConn);
    this.requireRole(actor, 'host', '设置等候室');
    this.waitingOpen.set(actor.groupId, enabled);
    const drained = enabled ? [] : this.drainWaitingRoom(actor.groupId);
    return { ...this.change(actor.groupId, [], [...this.connIdsOf(actor.groupId)]), drained };
  }

  waitingRoomView(actorConn: string): {
    groupId: string;
    open: boolean;
    entries: WaitingRoomEntry[];
    notifyConnIds: string[];
  } {
    const actor = this.requireMember(actorConn);
    this.requireRole(actor, 'host', '查看等候室');
    const list = this.waiting.get(actor.groupId);
    return {
      groupId: actor.groupId,
      open: this.isWaitingRoomOpen(actor.groupId),
      entries: this.waitingRoomOf(actor.groupId),
      // Everyone already in the meeting needs to know the queue moved.
      notifyConnIds: list?.size ? [...this.connIdsOf(actor.groupId)] : [],
    };
  }

  /** Host-only: let one waiting member in. Returns what to send them. */
  admitMember(
    actorConn: string,
    targetUserId: string,
  ): AdmissionResult & { waiterConnId: string; notifyConnIds: string[] } {
    const actor = this.requireMember(actorConn);
    this.requireRole(actor, 'host', '允许入会');
    const list = this.waiting.get(actor.groupId);
    const entry = [...(list?.values() ?? [])].find((e) => e.user_id === targetUserId);
    if (!entry) throw new Error('该成员不在等候室中');

    const waiterConnId = this.connWaitingAs(actor.groupId, targetUserId);
    if (!waiterConnId) throw new Error('等候者的连接已断开');
    const granted = this.grant(waiterConnId, actor.groupId);
    return {
      ...granted,
      waiterConnId,
      notifyConnIds: this.hostConnIds(actor.groupId),
    };
  }

  /** Host-only: turn a waiting member away. */
  rejectMember(actorConn: string, targetUserId: string): {
    victimConnId: string;
    notifyConnIds: string[];
  } {
    const actor = this.requireMember(actorConn);
    this.requireRole(actor, 'host', '拒绝入会');
    const waiterConn = this.connWaitingAs(actor.groupId, targetUserId);
    if (!waiterConn) throw new Error('该成员不在等候室中');
    this.forgetWaiting(waiterConn);
    return { victimConnId: waiterConn, notifyConnIds: this.hostConnIds(actor.groupId) };
  }

  private connWaitingAs(groupId: string, userId: string): string | null {
    for (const [connId, entry] of this.waiting.get(groupId) ?? []) {
      if (entry.user_id === userId) return connId;
    }
    return null;
  }

  /** The host (or co-host) connections that should hear about queue changes. */
  hostConnIds(groupId: string): string[] {
    const group = this.groups.get(groupId);
    if (!group) return [];
    return [...group.values()]
      .filter((m) => m.info.biz_info.role === 'host' || m.info.biz_info.role === 'cohost')
      .map((m) => m.connId);
  }

  private drainWaitingRoom(groupId: string): Array<{ connId: string; token: string }> {
    const list = this.waiting.get(groupId);
    if (!list) return [];
    const drained = [...list.keys()].map((connId) => ({
      connId,
      token: this.grant(connId, groupId).token ?? '',
    }));
    this.waiting.delete(groupId);
    return drained;
  }

  // ---- internals ---------------------------------------------------------------

  private requireMember(connId: string): {
    groupId: string;
    member: Member;
  } {
    const groupId = this.byConn.get(connId);
    const member = groupId ? this.groups.get(groupId)?.get(connId) : undefined;
    if (!groupId || !member) throw new Error('not in a group');
    return { groupId, member };
  }

  private requireTarget(actor: { groupId: string }, targetUserId: string, action: string): Member {
    const connId = this.connOfUser(actor.groupId, targetUserId);
    const member = connId ? this.groups.get(actor.groupId)?.get(connId) : undefined;
    if (!connId || !member) throw new Error(`目标成员不在本会议中（无法${action}）`);
    return member;
  }

  private requireRole(
    actor: { member: Member },
    allowed: MemberRole | MemberRole[],
    action: string,
  ): void {
    const role = actor.member.info.biz_info.role;
    const allowedList = Array.isArray(allowed) ? allowed : [allowed];
    if (!allowedList.includes(role)) {
      throw new Error(
        `${action}需要${allowedList.map((r) => ROLE_LABELS[r]).join('或')}权限（当前：${ROLE_LABELS[role]}）`,
      );
    }
  }

  private othersOf(connId: string, groupId: string): string[] {
    return [...(this.groups.get(groupId)?.keys() ?? [])].filter((id) => id !== connId);
  }

  private connIdsOf(groupId: string): string[] {
    return [...(this.groups.get(groupId)?.keys() ?? [])];
  }

  private change(groupId: string, changed: GroupMemberInfo[], notifyConnIds: string[]): StateChange {
    return { groupId, changed, notifyConnIds, snapshot: this.snapshot(groupId) };
  }

  /** Socket dropped: log out + quit group + drop any admission it still held. */
  dropConnection(connId: string): LeaveResult | null {
    this.logins.delete(connId);
    this.tokens.delete(connId);
    this.forgetWaiting(connId);
    return this.quitGroup(connId);
  }
}

/** Chinese role labels, shared by the permission errors and the client. */
export const ROLE_LABELS: Record<GroupMemberInfo['biz_info']['role'], string> = {
  host: '主持人',
  cohost: '联席主持人',
  participant: '参会者',
};
