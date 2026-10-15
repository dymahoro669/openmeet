import { describe, expect, it } from 'vitest';
import { MeetingRooms } from '../src/signal/rooms';

const DEVICE = { platform: 'test', app_version: '0.0.0' };

/**
 * Go through the real sequence (docs/09 §6): admission first, then the group.
 * Tests that call joinGroup directly would be testing a path the server now
 * refuses, so every helper here goes via `requestAdmission`.
 */
function join(rooms: MeetingRooms, conn: string, user: string, group = 'g1') {
  rooms.login(conn, user);
  const admission = rooms.requestAdmission(conn, group, {
    user_id: user,
    nickname: user,
    device_info: DEVICE,
  });
  return rooms.joinGroup(
    conn,
    group,
    { user_id: user, nickname: user, device_info: DEVICE },
    admission.token,
  );
}

describe('MeetingRooms (IM-group control plane, docs 09 §2)', () => {
  it('requires login before joinGroup', () => {
    const rooms = new MeetingRooms();
    expect(() =>
      rooms.joinGroup('c1', 'g1', { user_id: 'u1', nickname: 'u1', device_info: DEVICE }),
    ).toThrow(/not logged in/);
  });

  it('first member creates the group; second join notifies the first', () => {
    const rooms = new MeetingRooms();
    const a = join(rooms, 'c1', 'u1');
    expect(a.notifyConnIds).toEqual([]);
    expect(a.members.map((m) => m.user_id)).toEqual(['u1']);

    const b = join(rooms, 'c2', 'u2');
    expect(b.notifyConnIds).toEqual(['c1']);
    expect(b.members.map((m) => m.user_id)).toEqual(['u1', 'u2']);
    expect(rooms.groupCount).toBe(1);
  });

  it('quitGroup notifies remaining members and deletes the empty group', () => {
    const rooms = new MeetingRooms();
    join(rooms, 'c1', 'u1');
    join(rooms, 'c2', 'u2');
    const quit = rooms.quitGroup('c1');
    expect(quit?.left.user_id).toBe('u1');
    expect(quit?.notifyConnIds).toEqual(['c2']);
    expect(rooms.groupCount).toBe(1);

    rooms.quitGroup('c2');
    expect(rooms.groupCount).toBe(0);
  });

  it('MediaControl is cached so late joiners see current state', () => {
    const rooms = new MeetingRooms();
    join(rooms, 'c1', 'u1');
    const applied = rooms.applyMediaControl('c1', { muted: true, sharing: true });
    expect(applied.from.media_control.muted).toBe(true);

    const b = join(rooms, 'c2', 'u2');
    const u1 = b.members.find((m) => m.user_id === 'u1');
    expect(u1?.media_control).toMatchObject({ muted: true, sharing: true });
  });

  it('applyMediaControl broadcast excludes the sender', () => {
    const rooms = new MeetingRooms();
    join(rooms, 'c1', 'u1');
    join(rooms, 'c2', 'u2');
    join(rooms, 'c3', 'u3');
    const applied = rooms.applyMediaControl('c2', { muted: true });
    expect(applied.notifyConnIds.sort()).toEqual(['c1', 'c3']);
  });

  it('dropConnection acts as quit + logout', () => {
    const rooms = new MeetingRooms();
    join(rooms, 'c1', 'u1');
    join(rooms, 'c2', 'u2');
    const dropped = rooms.dropConnection('c1');
    expect(dropped?.left.user_id).toBe('u1');
    expect(rooms.isLoggedIn('c1')).toBe(false);
    expect(rooms.members('g1').map((m) => m.user_id)).toEqual(['u2']);
  });

  it('peersOf excludes self and respects group boundaries', () => {
    const rooms = new MeetingRooms();
    join(rooms, 'c1', 'u1');
    join(rooms, 'c2', 'u2');
    join(rooms, 'c3', 'u3', 'g2');
    expect(rooms.peersOf('c1').map((m) => m.info.user_id)).toEqual(['u2']);
    expect(rooms.peersOf('c3')).toEqual([]);
  });
});

/**
 * Phase 9 — the control plane WeMeet broadcasts over group custom messages
 * (docs/09 §7), guarded by a host/co-host role model. Roles are the server's
 * decision; every rejection below must happen before any state moves.
 */
describe('MeetingRooms role model (docs 09 §7, HostStatus analogue)', () => {
  function three(): MeetingRooms {
    const rooms = new MeetingRooms();
    join(rooms, 'c1', 'host'); // creator
    join(rooms, 'c2', 'co');
    join(rooms, 'c3', 'plain');
    return rooms;
  }

  it('the first member of a group becomes host; the rest start as participants', () => {
    const rooms = three();
    expect(rooms.roleOf('c1')).toBe('host');
    expect(rooms.roleOf('c2')).toBe('participant');
    expect(rooms.roleOf('c3')).toBe('participant');
  });

  it('a second group gets its own host — hosts are per-group', () => {
    const rooms = new MeetingRooms();
    join(rooms, 'c1', 'u1');
    join(rooms, 'c2', 'u2', 'g2');
    expect(rooms.roleOf('c2')).toBe('host');
  });

  it('setCoHost appoints and strips, and only the host may call it', () => {
    const rooms = three();
    rooms.setCoHost('c1', 'co', true);
    expect(rooms.roleOf('c2')).toBe('cohost');
    // A co-host may pin, but may not re-shuffle roles.
    expect(() => rooms.setCoHost('c2', 'plain', true)).toThrow(/主持人权限/);

    rooms.setCoHost('c1', 'co', false);
    expect(rooms.roleOf('c2')).toBe('participant');
  });

  it('changeHost transfers the role and demotes the old host to co-host', () => {
    const rooms = three();
    const change = rooms.changeHost('c1', 'co');
    expect(rooms.roleOf('c2')).toBe('host');
    expect(rooms.roleOf('c1')).toBe('cohost');
    // Both sides must re-render from the snapshot.
    expect(change.changed.map((m) => m.user_id).sort()).toEqual(['co', 'host']);
    expect(change.notifyConnIds.sort()).toEqual(['c1', 'c2', 'c3']);
  });

  it('changeHost is host-only and rejects nonsense targets', () => {
    const rooms = three();
    expect(() => rooms.changeHost('c2', 'plain')).toThrow(/主持人权限/);
    // Targets are addressed by user_id, so the host naming itself is caught.
    expect(() => rooms.changeHost('c1', 'host')).toThrow(/不能把主持人移交给自己/);
    expect(() => rooms.changeHost('c1', 'ghost')).toThrow(/目标成员不在本会议中/);
  });

  it('a co-host cannot outrank the host', () => {
    const rooms = three();
    expect(() => rooms.changeHost('c2', 'plain')).toThrow(/主持人权限/);
    expect(() => rooms.setCoHost('c2', 'host', false)).toThrow(/主持人权限/);
  });

  it('kickOut is host-only and refuses the host and the caller', () => {
    const rooms = three();
    expect(() => rooms.kickOut('c2', 'plain')).toThrow(/主持人权限/);
    expect(() => rooms.kickOut('c1', 'host')).toThrow(/不能移出自己/);
    expect(() => rooms.kickOut('c1', 'ghost')).toThrow(/目标成员不在本会议中/);
  });

  it('kickOut removes the member and leaves a consistent snapshot', () => {
    const rooms = three();
    const res = rooms.kickOut('c1', 'plain');
    expect(res.victimConnId).toBe('c3');
    expect(res.left.user_id).toBe('plain');
    expect(res.snapshot.members.map((m) => m.user_id).sort()).toEqual(['co', 'host']);
    expect(rooms.groupOf('c3')).toBeUndefined();
    // The victim must not be told to re-render.
    expect(res.notifyConnIds).not.toContain('c3');
  });

  it('a co-host may pin, a plain member may not', () => {
    const rooms = three();
    rooms.setCoHost('c1', 'co', true);
    rooms.pinUser('c2', 'plain', true);
    expect(rooms.memberInfo('c3')?.biz_info.pinned).toBe(true);
    expect(() => rooms.pinUser('c3', 'co', true)).toThrow(/主持人或联席主持人权限/);
  });

  it('watermark is meeting-wide and host-only, and rejects out-of-range values', () => {
    const rooms = three();
    rooms.setWatermark('c1', 300);
    expect(rooms.settingOf('g1').watermark_time).toBe(300);
    expect(() => rooms.setWatermark('c2', 60)).toThrow(/主持人权限/);
    expect(() => rooms.setWatermark('c1', -1)).toThrow(/水印秒数/);
    expect(() => rooms.setWatermark('c1', 999_999)).toThrow(/水印秒数/);
    // An unrelated meeting keeps its own setting.
    join(rooms, 'c4', 'other', 'g2');
    expect(rooms.settingOf('g2').watermark_time).toBe(0);
  });

  it('self-service state is allowed for anyone but cannot touch role or pin', () => {
    const rooms = three();
    const change = rooms.applySelfState('c3', { hand_raised: true, share_audio: true });
    expect(rooms.memberInfo('c3')?.biz_info).toMatchObject({
      hand_raised: true,
      share_audio: true,
      role: 'participant',
      pinned: false,
    });
    expect(change.notifyConnIds.sort()).toEqual(['c1', 'c2']);
  });

  it('applySelfState refuses to smuggle in role or pin', () => {
    const rooms = three();
    // A client that puts extra fields on the wire must not gain authority.
    rooms.applySelfState('c3', { hand_raised: true, role: 'host', pinned: true } as never);
    expect(rooms.roleOf('c3')).toBe('participant');
    expect(rooms.memberInfo('c3')?.biz_info.pinned).toBe(false);
    expect(rooms.memberInfo('c3')?.biz_info.hand_raised).toBe(true);
  });

  it('every state change a late joiner must see is cached in the snapshot', () => {
    const rooms = three();
    rooms.applySelfState('c2', { hand_raised: true, video_paused: true });
    rooms.applyMediaControl('c2', { muted: true });
    rooms.pinUser('c1', 'co', true);
    rooms.setWatermark('c1', 120);

    // A fourth socket joins the same live group, exactly like a late joiner.
    rooms.login('c9', 'late');
    const admission = rooms.requestAdmission('c9', 'g1', {
      user_id: 'late',
      nickname: 'late',
      device_info: DEVICE,
    });
    const joined = rooms.joinGroup(
      'c9',
      'g1',
      { user_id: 'late', nickname: 'late', device_info: DEVICE },
      admission.token,
    );
    const co = joined.members.find((m) => m.user_id === 'co');
    expect(co?.biz_info).toMatchObject({
      hand_raised: true,
      video_paused: true,
      pinned: true,
    });
    expect(co?.media_control.muted).toBe(true);
    expect(joined.setting.watermark_time).toBe(120);
    // The newcomer joins as a plain attendee and learns who the host is.
    expect(joined.self.biz_info.role).toBe('participant');
    expect(joined.members.find((m) => m.user_id === 'host')?.biz_info.role).toBe('host');
  });

  it('when the host leaves, the longest-tenured co-host succeeds', () => {
    const rooms = new MeetingRooms();
    join(rooms, 'c1', 'host');
    join(rooms, 'c2', 'co');
    rooms.setCoHost('c1', 'co', true);
    join(rooms, 'c3', 'plain');
    rooms.setCoHost('c1', 'plain', true);

    const quit = rooms.quitGroup('c1');
    expect(quit?.left.user_id).toBe('host');
    expect(quit?.promoted?.user_id).toBe('co');
    expect(rooms.roleOf('c2')).toBe('host');
    expect(rooms.roleOf('c3')).toBe('cohost');
  });

  it('with no co-host, the longest-tenured attendee succeeds', () => {
    const rooms = new MeetingRooms();
    join(rooms, 'c1', 'a');
    join(rooms, 'c2', 'b');
    join(rooms, 'c3', 'c');
    const quit = rooms.quitGroup('c1');
    expect(quit?.promoted?.user_id).toBe('b');
    expect(rooms.roleOf('c2')).toBe('host');
  });

  it('a kick does not trigger succession — the host is still there', () => {
    const rooms = three();
    const res = rooms.kickOut('c1', 'plain');
    expect(res.promoted).toBeNull();
    expect(rooms.roleOf('c1')).toBe('host');
  });

  it('losing the last member drops the group and its settings', () => {
    const rooms = three();
    rooms.setWatermark('c1', 60);
    rooms.quitGroup('c1');
    rooms.quitGroup('c2');
    rooms.quitGroup('c3');
    expect(rooms.groupCount).toBe(0);
    expect(rooms.settingOf('g1').watermark_time).toBe(0);
  });
});

/**
 * Phase 10 — the business plane (docs/09 §6 step 2). The rule under test is
 * that nothing reaches the group without the server deciding admission first.
 */
describe('MeetingRooms admission (Phase 10, docs 09 §6 step 2)', () => {
  function admitted(rooms: MeetingRooms, conn: string, user: string, group = 'biz') {
    rooms.login(conn, user);
    const a = rooms.requestAdmission(conn, group, {
      user_id: user,
      nickname: user,
      device_info: DEVICE,
    });
    return {
      result: a,
      group: () =>
        rooms.joinGroup(conn, group, { user_id: user, nickname: user, device_info: DEVICE }, a.token),
    };
  }

  it('the first requester of an empty meeting is let straight in', () => {
    const rooms = new MeetingRooms();
    const first = admitted(rooms, 'c1', 'host');
    expect(first.result.admission).toBe('granted');
    expect(first.result.token).toMatch(/^[0-9a-f]{32}$/);
    expect(first.group().self.biz_info.role).toBe('host');
  });

  it('joinGroup refuses a client that skipped admission', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();
    rooms.login('c2', 'sneaky');
    expect(() =>
      rooms.joinGroup('c2', 'biz', { user_id: 'sneaky', nickname: 'sneaky', device_info: DEVICE }),
    ).toThrow(/joinMeeting first/);
    expect(rooms.groupOf('c2')).toBeUndefined();
  });

  it('a token is single use and bound to its own connection', () => {
    const rooms = new MeetingRooms();
    const a = admitted(rooms, 'c1', 'u1');
    // A logged-in, token-holding thief cannot borrow somebody else's token.
    rooms.login('c2', 'thief');
    expect(() =>
      rooms.joinGroup(
        'c2',
        'biz',
        { user_id: 'thief', nickname: 'thief', device_info: DEVICE },
        a.result.token,
      ),
    ).toThrow(/invalid media_auth_token/);

    a.group();
    // …and the same token cannot be replayed for a second join.
    expect(() =>
      rooms.joinGroup(
        'c1',
        'biz',
        { user_id: 'u1', nickname: 'u1', device_info: DEVICE },
        a.result.token,
      ),
    ).toThrow(/invalid media_auth_token|already in a group/);
  });

  it('the response carries a media config and the server endpoints', () => {
    const rooms = new MeetingRooms();
    const a = admitted(rooms, 'c1', 'u1');
    expect(a.result.mediaConfig).toMatchObject({
      video: { width: 640, height: 360 },
      audio: { codec: 'opus' },
      share_screen: { width: 1280 },
    });
  });

  it('a big meeting is told to encode smaller', () => {
    const rooms = new MeetingRooms();
    const first = admitted(rooms, 'c1', 'u1');
    expect(first.result.mediaConfig?.video.width).toBe(640);
    first.group();
    // Fill past the downshift threshold.
    for (let i = 2; i <= 6; i += 1) admitted(rooms, `c${i}`, `u${i}`).group();
    const late = admitted(rooms, 'c7', 'u7');
    expect(late.result.mediaConfig?.video.width).toBe(320);
    expect(late.result.mediaConfig?.video.max_bitrate).toBeLessThan(500_000);
  });

  it('with the waiting room shut, late joiners walk straight in', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();
    expect(admitted(rooms, 'c2', 'late').result.admission).toBe('granted');
    expect(rooms.waitingRoomOf('biz')).toHaveLength(0);
  });

  it('the host can open the waiting room and hold later joiners', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();
    rooms.setWaitingRoom('c1', true);

    const late = admitted(rooms, 'c2', 'late');
    expect(late.result.admission).toBe('waiting_room');
    expect(late.result.token).toBeUndefined();
    expect(late.result.waitingRoomSize).toBe(1);
    expect(rooms.waitingRoomOf('biz').map((e) => e.user_id)).toEqual(['late']);
    // Held at the door: not in the group, so no route or media for them yet.
    expect(rooms.groupOf('c2')).toBeUndefined();
    expect(rooms.members('biz').map((m) => m.user_id)).toEqual(['host']);
  });

  it('only the host may open the waiting room', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();
    admitted(rooms, 'c2', 'guest').group();
    expect(() => rooms.setWaitingRoom('c2', true)).toThrow(/主持人权限/);
  });

  it('the host sees the queue; others do not', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();
    admitted(rooms, 'c2', 'guest').group();
    rooms.setWaitingRoom('c1', true);
    admitted(rooms, 'c3', 'late');

    const view = rooms.waitingRoomView('c1');
    expect(view.open).toBe(true);
    expect(view.entries.map((e) => e.user_id)).toEqual(['late']);
    expect(() => rooms.waitingRoomView('c2')).toThrow(/主持人权限/);
  });

  it('admitting a waiter hands them a token and clears the queue', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();
    rooms.setWaitingRoom('c1', true);
    const late = admitted(rooms, 'c2', 'late');
    expect(late.result.admission).toBe('waiting_room');

    const grant = rooms.admitMember('c1', 'late');
    expect(grant.admission).toBe('granted');
    expect(grant.waiterConnId).toBe('c2');
    expect(rooms.waitingRoomOf('biz')).toHaveLength(0);
    // The token that arrives with onAdmissionUpdate is what lets them join.
    rooms.joinGroup(
      'c2',
      'biz',
      { user_id: 'late', nickname: 'late', device_info: DEVICE },
      grant.token,
    );
    expect(rooms.members('biz').map((m) => m.user_id).sort()).toEqual(['host', 'late']);
  });

  it('rejecting a waiter drops them without a token', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();
    rooms.setWaitingRoom('c1', true);
    admitted(rooms, 'c2', 'late');

    const res = rooms.rejectMember('c1', 'late');
    expect(res.victimConnId).toBe('c2');
    expect(rooms.waitingRoomOf('biz')).toHaveLength(0);
    expect(() =>
      rooms.joinGroup('c2', 'biz', { user_id: 'late', nickname: 'late', device_info: DEVICE }, 'nope'),
    ).toThrow(/invalid media_auth_token/);
  });

  it('closing the waiting room lets everyone already queued in', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();
    rooms.setWaitingRoom('c1', true);
    admitted(rooms, 'c2', 'a');
    admitted(rooms, 'c3', 'b');

    const res = rooms.setWaitingRoom('c1', false);
    expect(res.drained.map((d) => d.connId).sort()).toEqual(['c2', 'c3']);
    for (const d of res.drained) expect(d.token).toMatch(/^[0-9a-f]{32}$/);
    expect(rooms.waitingRoomOf('biz')).toHaveLength(0);
  });

  it('only the host may admit or reject', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();
    admitted(rooms, 'c2', 'guest').group();
    rooms.setWaitingRoom('c1', true);
    admitted(rooms, 'c3', 'late');
    expect(() => rooms.admitMember('c2', 'late')).toThrow(/主持人权限/);
    expect(() => rooms.rejectMember('c2', 'late')).toThrow(/主持人权限/);
  });

  it('a waiter cannot be admitted twice', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();
    rooms.setWaitingRoom('c1', true);
    admitted(rooms, 'c2', 'late');
    rooms.admitMember('c1', 'late');
    expect(() => rooms.admitMember('c1', 'late')).toThrow(/不在等候室/);
  });

  it('re-requesting admission replaces the earlier queue entry', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();
    rooms.setWaitingRoom('c1', true);
    admitted(rooms, 'c2', 'late');
    admitted(rooms, 'c2', 'late-again');
    expect(rooms.waitingRoomOf('biz').map((e) => e.nickname)).toEqual(['late-again']);
  });

  it('the meeting ending drops the queue', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();
    rooms.setWaitingRoom('c1', true);
    admitted(rooms, 'c2', 'late');
    expect(rooms.waitingRoomOf('biz')).toHaveLength(1);

    rooms.quitGroup('c1');
    // The meeting is gone, so the queue is meaningless — and a waiter that
    // showed up afterwards must not inherit the old waiting-room setting.
    expect(rooms.waitingRoomOf('biz')).toHaveLength(0);
    expect(admitted(rooms, 'c2', 'late-2', 'biz').result.admission).toBe('granted');
  });

  it('a dropped socket leaves nothing usable behind', () => {
    const rooms = new MeetingRooms();
    admitted(rooms, 'c1', 'host').group();

    // Granted before the room opens, so this connection holds a real token.
    const token = admitted(rooms, 'c3', 'other').result.token!;
    rooms.setWaitingRoom('c1', true);
    admitted(rooms, 'c2', 'late');
    expect(rooms.waitingRoomOf('biz')).toHaveLength(1);

    rooms.dropConnection('c2');
    expect(rooms.waitingRoomOf('biz')).toHaveLength(0);

    // A dropped connection's admission token dies with it.
    rooms.login('c3', 'other');
    rooms.dropConnection('c3');
    rooms.login('c4', 'other');
    expect(() =>
      rooms.joinGroup(
        'c4',
        'biz',
        { user_id: 'other', nickname: 'other', device_info: DEVICE },
        token,
      ),
    ).toThrow(/invalid media_auth_token/);
  });

  it('admission requires a login first', () => {
    const rooms = new MeetingRooms();
    expect(() =>
      rooms.requestAdmission('c1', 'biz', { user_id: 'x', nickname: 'x', device_info: DEVICE }),
    ).toThrow(/not logged in/);
  });
});

/**
 * Phase 11 — what a reconnect is allowed to assume.
 *
 * The reversed client's rule is that signalling is authoritative and the media
 * channel follows it (docs/09 §6 `rejoin_channel_on_xmpp_join_success_`). In
 * practice that means a returning client is *not* the same client as before:
 * it has a new connection, so it must redo admission to get a token.
 */
describe('MeetingRooms after a drop (Phase 11, rejoin semantics)', () => {
  function admitAndJoin(rooms: MeetingRooms, conn: string, user: string, group = 'rj') {
    rooms.login(conn, user);
    const a = rooms.requestAdmission(conn, group, {
      user_id: user,
      nickname: user,
      device_info: DEVICE,
    });
    rooms.joinGroup(conn, group, { user_id: user, nickname: user, device_info: DEVICE }, a.token);
    return a;
  }

  it('a dropped member is gone from the group, as before', () => {
    const rooms = new MeetingRooms();
    admitAndJoin(rooms, 'c1', 'host');
    admitAndJoin(rooms, 'c2', 'peer');
    const dropped = rooms.dropConnection('c2');
    expect(dropped?.left.user_id).toBe('peer');
    expect(rooms.members('rj').map((m) => m.user_id)).toEqual(['host']);
  });

  it('the returning connection must redo admission — the old token is dead', () => {
    const rooms = new MeetingRooms();
    admitAndJoin(rooms, 'c1', 'host');
    const first = admitAndJoin(rooms, 'c2', 'peer');

    rooms.dropConnection('c2');

    // Same person, brand new connection: no token, so no way back in.
    rooms.login('c3', 'peer');
    expect(() =>
      rooms.joinGroup('c3', 'rj', { user_id: 'peer', nickname: 'peer', device_info: DEVICE }),
    ).toThrow(/joinMeeting first/);
    // Even replaying the consumed token from the previous session is refused.
    expect(() =>
      rooms.joinGroup('c3', 'rj', { user_id: 'peer', nickname: 'peer', device_info: DEVICE }, first.token),
    ).toThrow(/invalid media_auth_token/);

    const again = rooms.requestAdmission('c3', 'rj', {
      user_id: 'peer',
      nickname: 'peer',
      device_info: DEVICE,
    });
    expect(again.admission).toBe('granted');
    rooms.joinGroup('c3', 'rj', { user_id: 'peer', nickname: 'peer', device_info: DEVICE }, again.token);
    expect(rooms.members('rj').map((m) => m.user_id)).toEqual(['host', 'peer']);
  });

  it('a coming-back member is a participant again, host hands the role on', () => {
    const rooms = new MeetingRooms();
    admitAndJoin(rooms, 'c1', 'host');
    admitAndJoin(rooms, 'c2', 'peer');
    rooms.setCoHost('c1', 'peer', true);
    expect(rooms.roleOf('c2')).toBe('cohost');

    rooms.dropConnection('c2');
    rooms.login('c3', 'peer');
    const a = rooms.requestAdmission('c3', 'rj', {
      user_id: 'peer',
      nickname: 'peer',
      device_info: DEVICE,
    });
    rooms.joinGroup('c3', 'rj', { user_id: 'peer', nickname: 'peer', device_info: DEVICE }, a.token);

    // Roles are per-connection state, not per-person state: rejoining starts
    // over as a plain attendee. Only a host *handing over* transfers a role.
    expect(rooms.roleOf('c3')).toBe('participant');
  });

  it('a reconnect into a meeting with the waiting room open gets held again', () => {
    const rooms = new MeetingRooms();
    admitAndJoin(rooms, 'c1', 'host');
    admitAndJoin(rooms, 'c2', 'peer');
    rooms.setWaitingRoom('c1', true);
    rooms.dropConnection('c2');

    rooms.login('c3', 'peer');
    const a = rooms.requestAdmission('c3', 'rj', {
      user_id: 'peer',
      nickname: 'peer',
      device_info: DEVICE,
    });
    expect(a.admission).toBe('waiting_room');
  });

  it('a meeting that ended takes its waiting-room policy with it', () => {
    const rooms = new MeetingRooms();
    admitAndJoin(rooms, 'c1', 'host');
    rooms.setWaitingRoom('c1', true);
    expect(rooms.isWaitingRoomOpen('rj')).toBe(true);

    rooms.dropConnection('c1');
    expect(rooms.isWaitingRoomOpen('rj')).toBe(false);

    // A fresh meeting has nobody to hold anyone, so the next requester is in.
    rooms.login('c2', 'new');
    const a = rooms.requestAdmission('c2', 'rj', {
      user_id: 'new',
      nickname: 'new',
      device_info: DEVICE,
    });
    expect(a.admission).toBe('granted');
  });

  it('a reconnect negotiates media config against live membership', () => {
    const rooms = new MeetingRooms();
    admitAndJoin(rooms, 'c1', 'host');
    expect(rooms.mediaConfigFor('rj').video.width).toBe(640);

    for (let i = 2; i <= 7; i += 1) admitAndJoin(rooms, `c${i}`, `u${i}`);
    expect(rooms.mediaConfigFor('rj').video.width).toBe(320);

    // Two leave → 5 live members, which is back under the threshold. The next
    // admission is negotiated against the room as it is *now*, not as it was
    // when the previous client last asked.
    rooms.dropConnection('c6');
    rooms.dropConnection('c7');
    rooms.login('c8', 'u8');
    const a = rooms.requestAdmission('c8', 'rj', {
      user_id: 'u8',
      nickname: 'u8',
      device_info: DEVICE,
    });
    expect(a.mediaConfig?.video.width).toBe(640);
    expect(a.mediaConfig?.video.max_bitrate).toBe(500_000);
  });
});

