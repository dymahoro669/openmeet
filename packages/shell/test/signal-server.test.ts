import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { SignalServer } from '../src/signal/server';
import type { JoinMeetingAdaptor, WireEvent, WireResponse } from '../src/signal/protocol';

/**
 * Signalling-plane integration: two real WebSocket clients against a live
 * SignalServer on loopback. Media negotiation (joinChannel with SDP) is
 * covered by the browser e2e (tools/phase8-e2e.mjs); here we verify the
 * IM-group semantics end to end.
 */

const PORT = 19469;

class TestClient {
  private ws!: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, (r: WireResponse) => void>();
  readonly events: WireEvent[] = [];

  constructor(private readonly port = PORT) {}

  async connect(): Promise<void> {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
    this.ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as WireResponse & WireEvent;
      if ('id' in msg && msg.id !== undefined) {
        this.pending.get(msg.id)?.(msg);
        this.pending.delete(msg.id);
      } else if ('event' in msg) {
        this.events.push(msg);
      }
    });
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
  }

  call(op: string, params: Record<string, unknown>): Promise<WireResponse> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.ws.send(JSON.stringify({ id, op, params }));
    });
  }

  async waitEvent(name: string, timeoutMs = 3000): Promise<WireEvent> {
    const start = Date.now();
    for (;;) {
      const hit = this.events.find((e) => e.event === name);
      if (hit) return hit;
      if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${name}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /** Drop everything received so far — needed when asserting on *new* events. */
  clear(): void {
    this.events.length = 0;
  }

  /**
   * Poll for an event that also satisfies a predicate. Needed whenever more
   * than one event of a name can be in flight, or when a reply may overtake a
   * broadcast that followed it.
   */
  static async waitForEvent(
    client: TestClient,
    name: string,
    match: (e: WireEvent) => boolean,
    timeoutMs = 3000,
  ): Promise<WireEvent> {
    const start = Date.now();
    for (;;) {
      const hit = client.events.find((e) => e.event === name && match(e));
      if (hit) return hit;
      if (Date.now() - start > timeoutMs) {
        throw new Error(
          `timeout waiting for ${name}: ${JSON.stringify(client.events.filter((e) => e.event === name))}`,
        );
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  close(): void {
    this.ws.close();
  }
}

const DEVICE = { platform: 'test', app_version: '0.0.0' };

async function loginAndJoin(client: TestClient, user: string, group: string) {
  expect((await client.call('login', { user_id: user, nickname: user, device_info: DEVICE })).ok).toBe(true);
  // docs/09 §6: the business request comes first and hands out the token that
  // joinGroup will insist on.
  const admitted = await client.call('joinMeeting', {
    group_id: group,
    user_id: user,
    nickname: user,
    device_info: DEVICE,
  });
  expect(admitted.ok, `joinMeeting: ${admitted.error}`).toBe(true);
  const joined = await client.call('joinGroup', {
    group_id: group,
    user_id: user,
    nickname: user,
    device_info: DEVICE,
    media_auth_token: (admitted.result as { media_auth_token: string }).media_auth_token,
  });
  expect(joined.ok, `joinGroup: ${joined.error}`).toBe(true);
  return joined.result as { members: { user_id: string }[] };
}

describe('SignalServer signalling plane (integration)', () => {
  const server = new SignalServer({ port: PORT, log: () => undefined });
  const a = new TestClient();
  const b = new TestClient();

  beforeAll(async () => {
    await server.start();
    await a.connect();
    await b.connect();
  });

  afterAll(() => {
    a.close();
    b.close();
    server.stop();
  });

  it('login → joinGroup: second joiner sees both members, first gets notified', async () => {
    const first = await loginAndJoin(a, 'alice', 'room-1');
    expect(first.members.map((m) => m.user_id)).toEqual(['alice']);

    const second = await loginAndJoin(b, 'bob', 'room-1');
    expect(second.members.map((m) => m.user_id).sort()).toEqual(['alice', 'bob']);

    const evt = await a.waitEvent('onGroupMemberChange');
    expect(evt.params['group_id']).toBe('room-1');
    expect((evt.params['members'] as { user_id: string }[]).map((m) => m.user_id).sort()).toEqual([
      'alice',
      'bob',
    ]);
  });

  it('MediaControl custom message reaches peers with sender info', async () => {
    const res = await a.call('sendGroupCustomMessage', {
      data: { type: 'MediaControl', control: { muted: true, camera_on: false, sharing: false } },
    });
    expect(res.ok).toBe(true);

    const evt = await b.waitEvent('onGroupCustomMessage');
    expect((evt.params['from'] as { user_id: string }).user_id).toBe('alice');
    expect((evt.params['data'] as { control: { muted: boolean } }).control.muted).toBe(true);
  });

  it('late joiner sees the cached MediaControl state', async () => {
    const c = new TestClient();
    await c.connect();
    const joined = await loginAndJoin(c, 'carol', 'room-1');
    const alice = joined.members.find((m) => m.user_id === 'alice');
    expect((alice as unknown as { media_control: { muted: boolean } }).media_control.muted).toBe(true);
    c.close();
  });

  it('joinChannel rejects a channel_id that is not the joined group', async () => {
    const res = await a.call('joinChannel', {
      channel_id: 'someone-else',
      offer: { type: 'offer', sdp: 'v=0' },
    });
    expect(res.ok).toBe(false);
  });

  it('quitGroup notifies peers; empty group is destroyed', async () => {
    const res = await a.call('quitGroup', {});
    expect(res.ok).toBe(true);

    const evt = await b.waitEvent('onGroupMemberChange');
    // b may have already consumed the join event earlier; find the leave one.
    const leave = b.events.find(
      (e) =>
        e.event === 'onGroupMemberChange' &&
        (e.params['left'] as { user_id: string }[]).some((m) => m.user_id === 'alice'),
    );
    expect(leave, JSON.stringify(evt.params)).toBeTruthy();

    // Everyone else quits → group gone.
    await b.call('quitGroup', {});
    const carolReconnect = new TestClient();
    await carolReconnect.connect();
    // carol's earlier close dropped her from the group already.
    await loginAndJoin(carolReconnect, 'dave', 'room-1');
    const dave = await carolReconnect.call('quitGroup', {});
    expect(dave.ok).toBe(true);
    carolReconnect.close();
    expect(server.stats().groups).toBe(0);
  });

  it('socket drop removes the member (signalling is authoritative)', async () => {
    const c = new TestClient();
    await c.connect();
    await loginAndJoin(c, 'eve', 'room-2');
    expect(server.stats().groups).toBe(1);
    c.close();
    await new Promise((r) => setTimeout(r, 100));
    expect(server.stats().groups).toBe(0);
  });
});

/**
 * Phase 9 — control plane over the wire. The point of these is that a client
 * can only *ask*: the server decides (roles), and everyone converges on the
 * snapshot it pushes. A renderer that lies must get nowhere.
 */
describe('SignalServer control plane (Phase 9, docs 09 §7)', () => {
  const PORT = 19470;
  const server = new SignalServer({ port: PORT, log: () => undefined });
  const host = new TestClient(PORT);
  const guest = new TestClient(PORT);

  beforeAll(async () => {
    await server.start();
    await host.connect();
    await guest.connect();
    await loginAndJoin(host, '主持人', 'ctl');
    await loginAndJoin(guest, '张三', 'ctl');
  });

  afterAll(() => {
    host.close();
    guest.close();
    server.stop();
  });

  const snapshotFrom = (e: WireEvent): {
    members: { user_id: string; biz_info: { role: string; pinned?: boolean; hand_raised?: boolean } }[];
  } => e.params as never;

  const memberOf = (e: WireEvent, userId: string) =>
    snapshotFrom(e).members.find((m) => m.user_id === userId);

  /** Forget earlier events so the next wait observes only what we just did. */
  const fresh = () => {
    host.clear();
    guest.clear();
  };

  it('the first joiner is host, later joiners are participants', async () => {
    const first = new TestClient(PORT);
    const second = new TestClient(PORT);
    await first.connect();
    await second.connect();

    await first.call('login', { user_id: '甲', nickname: '甲', device_info: DEVICE });
    await second.call('login', { user_id: '乙', nickname: '乙', device_info: DEVICE });

    const one = await first.call('joinMeeting', {
      group_id: 'roles',
      user_id: '甲',
      nickname: '甲',
      device_info: DEVICE,
    });
    const oneGroup = await first.call('joinGroup', {
      group_id: 'roles',
      user_id: '甲',
      nickname: '甲',
      device_info: DEVICE,
      media_auth_token: (one.result as { media_auth_token: string }).media_auth_token,
    });
    expect((oneGroup.result as { self: { biz_info: { role: string } } }).self.biz_info.role).toBe('host');

    const two = await second.call('joinMeeting', {
      group_id: 'roles',
      user_id: '乙',
      nickname: '乙',
      device_info: DEVICE,
    });
    const twoGroup = await second.call('joinGroup', {
      group_id: 'roles',
      user_id: '乙',
      nickname: '乙',
      device_info: DEVICE,
      media_auth_token: (two.result as { media_auth_token: string }).media_auth_token,
    });
    expect(
      (twoGroup.result as { self: { biz_info: { role: string } } }).self.biz_info.role,
    ).toBe('participant');
    first.close();
    second.close();
  });

  it('a rejected request is answered, not left hanging', async () => {
    const c = new TestClient(PORT);
    await c.connect();
    // No login yet — the server must say so rather than never replying.
    const noLogin = await c.call('joinGroup', {
      group_id: 'roles',
      user_id: '丙',
      nickname: '丙',
      device_info: DEVICE,
    });
    expect(noLogin.ok).toBe(false);
    expect(noLogin.error).toMatch(/not logged in/);
    c.close();
  });

  it('a member cannot be in two groups at once', async () => {
    const res = await host.call('joinMeeting', {
      group_id: 'elsewhere',
      user_id: '主持人',
      nickname: '主持人',
      device_info: DEVICE,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/already in a meeting/);
  });

  it('setHandRaise pushes a snapshot to peers', async () => {
    fresh();
    const res = await guest.call('setHandRaise', { raised: true });
    expect(res.ok).toBe(true);
    const evt = await host.waitEvent('onMeetingStateChange');
    expect(evt.params['verb']).toBe('UpdateStreamHandRaise');
    expect(memberOf(evt, '张三')?.biz_info.hand_raised).toBe(true);
  });

  it('a plain member cannot appoint a co-host or pin', async () => {
    const res = await guest.call('setCoHost', { user_id: '主持人', enabled: false });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/主持人权限/);

    const after = await guest.call('pinUser', { user_id: '主持人', pinned: true });
    expect(after.ok).toBe(false);
    expect(after.error).toMatch(/主持人或联席主持人权限/);
  });

  it('the host can appoint a co-host, and a co-host can then pin', async () => {
    fresh();
    expect((await host.call('setCoHost', { user_id: '张三', enabled: true })).ok).toBe(true);
    const evt = await guest.waitEvent('onMeetingStateChange');
    expect(memberOf(evt, '张三')?.biz_info.role).toBe('cohost');

    fresh();
    expect((await guest.call('pinUser', { user_id: '主持人', pinned: true })).ok).toBe(true);
    const pinned = await host.waitEvent('onMeetingStateChange');
    expect(memberOf(pinned, '主持人')?.biz_info.pinned).toBe(true);
  });

  it('"false" on the wire must not read as truthy', async () => {
    fresh();
    expect((await guest.call('pinUser', { user_id: '主持人', pinned: 'false' })).ok).toBe(true);
    const evt = await host.waitEvent('onMeetingStateChange');
    expect(memberOf(evt, '主持人')?.biz_info.pinned).toBe(false);
  });

  it('watermark is host-only and lands in the snapshot', async () => {
    expect((await guest.call('setWatermark', { seconds: 300 })).ok).toBe(false);
    fresh();
    expect((await host.call('setWatermark', { seconds: 300 })).ok).toBe(true);
    const evt = await guest.waitEvent('onMeetingStateChange');
    expect((evt.params['setting'] as { watermark_time: number }).watermark_time).toBe(300);
  });

  it('speaking is transient: broadcast, never cached', async () => {
    fresh();
    expect((await guest.call('setSpeaking', { speaking: true })).ok).toBe(true);
    const evt = await host.waitEvent('onGroupCustomMessage');
    expect((evt.params['data'] as { type: string }).type).toBe('UpdateSelfSpeak');
    // …and it must not have polluted the authoritative snapshot.
    const raised = await guest.call('setHandRaise', { raised: false });
    expect(
      (raised.result as { members: { user_id: string; biz_info: Record<string, unknown> }[] }).members
        .find((m) => m.user_id === '张三')?.biz_info,
    ).not.toHaveProperty('speaking');
  });

  it('kickOut notifies the victim and removes them from everyone snapshot', async () => {
    const victim = new TestClient(PORT);
    await victim.connect();
    await loginAndJoin(victim, '李四', 'ctl');

    fresh();
    const res = await host.call('kickOut', { user_id: '李四' });
    expect(res.ok).toBe(true);

    const told = await victim.waitEvent('onKickOutNotify');
    expect(told.params['reason']).toMatch(/移出会议/);

    const evt = await guest.waitEvent('onMeetingStateChange');
    expect(snapshotFrom(evt).members.map((m) => m.user_id).sort()).toEqual(['主持人', '张三']);
    victim.close();
  });

  it('host transfer is refused for a co-host', async () => {
    // 张三 is a co-host by now — powerful, but not allowed to grab the role.
    const res = await guest.call('changeHost', { user_id: '主持人' });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/主持人权限/);
  });
});

/**
 * Phase 10 — the business plane over the wire. The two things that matter:
 * a client cannot skip admission, and a waiter learns what happened to it
 * without having to poll.
 */
describe('SignalServer admission plane (Phase 10, docs 09 §6)', () => {
  const PORT = 19471;
  const server = new SignalServer({ port: PORT, log: () => undefined });
  const host = new TestClient(PORT);
  const waiter = new TestClient(PORT);

  beforeAll(async () => {
    await server.start();
    await host.connect();
    await waiter.connect();
    await loginAndJoin(host, 'host', 'biz');
  });

  afterAll(() => {
    host.close();
    waiter.close();
    server.stop();
  });

  const admit = async (c: TestClient, user: string) => {
    expect((await c.call('login', { user_id: user, nickname: user, device_info: DEVICE })).ok).toBe(true);
    return c.call('joinMeeting', {
      group_id: 'biz',
      user_id: user,
      nickname: user,
      device_info: DEVICE,
    });
  };

  it('joinMeeting returns the negotiated media config, endpoints and a token', async () => {
    const res = await admit(waiter, 'w1');
    expect(res.ok).toBe(true);
    const a = res.result as JoinMeetingAdaptor;
    expect(a.admission).toBe('granted');
    expect(a.media_config?.video).toMatchObject({ width: 640, height: 360 });
    expect(a.media_auth_token).toMatch(/^[0-9a-f]{32}$/);
    // The server, not a human, now answers "which host should I talk to".
    expect(a.endpoints[0]).toBe(`ws://127.0.0.1:${PORT}`);
    expect(a.endpoints.length).toBeGreaterThan(0);
  });

  it('joinGroup without a token is refused', async () => {
    const other = new TestClient(PORT);
    await other.connect();
    expect((await other.call('login', { user_id: 'x', device_info: DEVICE })).ok).toBe(true);
    const res = await other.call('joinGroup', {
      group_id: 'biz',
      user_id: 'x',
      nickname: 'x',
      device_info: DEVICE,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/joinMeeting first/);
    other.close();
  });

  it('the host opens the waiting room and the next client is held', async () => {
    host.clear();
    expect((await host.call('setWaitingRoom', { enabled: true })).ok).toBe(true);

    const res = await admit(waiter, 'w2');
    const a = res.result as JoinMeetingAdaptor;
    expect(a.admission).toBe('waiting_room');
    expect(a.media_auth_token).toBeUndefined();
    expect(a.waiting_room_size).toBe(1);
    // A media config is still sent, so the client knows what it would encode at.
    expect(a.media_config).toBeTruthy();

    // Two notifications land here — one for opening the room (queue empty),
    // one for w2 arriving. The reply can overtake the second broadcast, so poll
    // rather than assume ordering.
    const queued = await TestClient.waitForEvent(
      host,
      'onWaitingRoomChange',
      (e) => (e.params['entries'] as unknown[]).length > 0,
    );
    expect((queued.params['entries'] as { user_id: string }[]).map((e) => e.user_id)).toEqual(['w2']);
    expect(queued.params['open']).toBe(true);
  });

  it('a plain member cannot open the waiting room', async () => {
    // biz2's first member is its host; m2 is the one without the power.
    const m1 = new TestClient(PORT);
    const m2 = new TestClient(PORT);
    await m1.connect();
    await m2.connect();
    await loginAndJoin(m1, 'm1', 'biz2');
    await loginAndJoin(m2, 'm2', 'biz2');

    expect((await m1.call('setWaitingRoom', { enabled: true })).ok).toBe(true);
    const res = await m2.call('setWaitingRoom', { enabled: false });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/主持人权限/);
    m1.close();
    m2.close();
  });

  it('admitting pushes a token to the waiter via onAdmissionUpdate', async () => {
    const res = await host.call('admitMember', { user_id: 'w2' });
    expect(res.ok).toBe(true);

    const evt = await waiter.waitEvent('onAdmissionUpdate');
    const a = evt.params as unknown as JoinMeetingAdaptor;
    expect(a.admission).toBe('granted');
    expect(a.media_auth_token).toMatch(/^[0-9a-f]{32}$/);

    // …and that token is what finally lets them into the group.
    const joined = await waiter.call('joinGroup', {
      group_id: 'biz',
      user_id: 'w2',
      nickname: 'w2',
      device_info: DEVICE,
      media_auth_token: a.media_auth_token,
    });
    expect(joined.ok, joined.error).toBe(true);
  });

  it('rejecting tells the waiter why, and grants nothing', async () => {
    const third = new TestClient(PORT);
    await third.connect();
    const res = await admit(third, 'w3');
    expect((res.result as JoinMeetingAdaptor).admission).toBe('waiting_room');

    expect((await host.call('rejectMember', { user_id: 'w3' })).ok).toBe(true);
    const evt = await third.waitEvent('onAdmissionUpdate');
    expect(evt.params['admission']).toBe('rejected');
    expect(String(evt.params['reason'])).toMatch(/拒绝/);
    expect(evt.params['media_auth_token']).toBeUndefined();

    const joined = await third.call('joinGroup', {
      group_id: 'biz',
      user_id: 'w3',
      nickname: 'w3',
      device_info: DEVICE,
      media_auth_token: 'forged',
    });
    expect(joined.ok).toBe(false);
    third.close();
  });

  it('closing the waiting room releases everyone already queued', async () => {
    const q1 = new TestClient(PORT);
    const q2 = new TestClient(PORT);
    await q1.connect();
    await q2.connect();
    await admit(q1, 'q1');
    await admit(q2, 'q2');

    expect((await host.call('setWaitingRoom', { enabled: false })).ok).toBe(true);
    const e1 = await q1.waitEvent('onAdmissionUpdate');
    const e2 = await q2.waitEvent('onAdmissionUpdate');
    expect(e1.params['admission']).toBe('granted');
    expect(e2.params['admission']).toBe('granted');
    q1.close();
    q2.close();
  });

  it('the host can read the queue', async () => {
    const res = await host.call('getWaitingRoom', {});
    expect(res.ok).toBe(true);
    const view = res.result as { open: boolean; entries: unknown[] };
    expect(view.open).toBe(false);
    expect(view.entries).toEqual([]);
  });
});


