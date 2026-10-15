// Phase 10 end-to-end driver: the business plane (docs/09 §6 step 2) working
// in the real app. Phase 8/9 drivers cover the media and control planes; this
// one covers what sits *in front* of the group — admission and negotiation.
//
//   A : hosts signal+SFU, CDP :9222, joins first → 主持人
//   B : second device,      CDP :9333             → held in the waiting room
//   C : third device,       CDP :9444             → rejected by the host
//
// Assertions:
//   1. A's joinMeeting response carries a MediaConfig + endpoint list + token
//   2. the capture constraints really come from that MediaConfig
//   3. A opens the waiting room; B is held and sees the queue state
//   4. B's client is NOT in the group while waiting (no media, no member row)
//   5. C is rejected, told why, and still cannot join
//   6. A admits B → B walks in on the token that arrived with the notice
//   7. the admitted B sees the group and gets media
//   8. a client that skips joinMeeting is refused by joinGroup
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MEETING_CODE = '88003333';

const PACK_DIR = (() => {
  const i = process.argv.indexOf('--pack');
  if (i < 0) return null;
  return process.argv[i + 1] && !process.argv[i + 1].startsWith('-')
    ? path.resolve(ROOT, process.argv[i + 1])
    : path.join(ROOT, 'dist-package-new', 'win-unpacked');
})();

const EXE = PACK_DIR
  ? path.join(PACK_DIR, 'OpenMeet.exe')
  : path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const LAUNCH_ARGS = PACK_DIR ? [] : [path.join(ROOT, 'packages', 'shell')];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

function launch(name, port, extraArgs) {
  const child = spawn(
    EXE,
    [
      ...LAUNCH_ARGS,
      `--remote-debugging-port=${port}`,
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      ...extraArgs,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } },
  );
  child.stderr.on('data', (d) => {
    const line = String(d).trim();
    if (/error|fail/i.test(line)) log(`[${name}!]`, line.slice(0, 300));
  });
  log(`launched ${name} (pid ${child.pid}, cdp :${port})${PACK_DIR ? ' [packaged]' : ''}`);
  return child;
}

async function targets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  return (await res.json()).filter((t) => t.type === 'page');
}

async function findTarget(port, match, tries = 40) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const t = (await targets(port)).find((x) => match(x.url));
      if (t) return t;
    } catch {
      /* instance not up yet */
    }
    await sleep(500);
  }
  throw new Error(`target not found on :${port}: ${match}`);
}

function connect(port, targetId) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${targetId}`);
  let nextId = 1;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const ready = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  const send = (method, params) =>
    new Promise((res) => {
      const id = nextId++;
      pending.set(id, res);
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { ready, send, close: () => ws.close() };
}

async function evalIn(port, target, expression) {
  const c = connect(port, target.id);
  await c.ready;
  const msg = await c.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  c.close();
  if (msg.result?.exceptionDetails) {
    throw new Error(
      msg.result.exceptionDetails.exception?.description ??
        msg.result.exceptionDetails.text ??
        'eval failed',
    );
  }
  return msg.result?.result?.value;
}

async function joinMeeting(port, nickname, server) {
  const welcome = await findTarget(port, (u) => u.includes('home/welcome/page.html'));
  let join = null;
  for (let i = 0; i < 8 && !join; i += 1) {
    try {
      await evalIn(
        port,
        welcome,
        `window.native.fireEvent('scene:home_tab_init').then(() => window.native.openPage('openmeet://page/inmeeting/join'))`,
      );
      join = await findTarget(port, (u) => u.includes('inmeeting/join/page.html'), 6);
    } catch {
      await sleep(700);
    }
  }
  if (!join) throw new Error('join page never opened');
  await evalIn(
    port,
    join,
    `(async () => {
      document.getElementById('code').value = '${MEETING_CODE}';
      document.getElementById('nick').value = '${nickname}';
      await new Promise(r => setTimeout(r, 800));
      document.getElementById('server').value = ${JSON.stringify(server)};
      document.getElementById('enter').click();
    })()`,
  );
  return findTarget(port, (u) => u.includes('inmeeting/room/page.html'));
}

async function roomState(port, room) {
  const raw = await evalIn(
    port,
    room,
    `JSON.stringify({
      status: document.getElementById('status').textContent,
      conn: document.getElementById('connectionState').textContent,
      role: document.getElementById('roleBadge').textContent,
      mediaConfig: state.mediaConfig,
      hasToken: !!state.mediaAuthToken,
      endpoints: state.endpoints,
      inGroup: !!state.members.get(state.userId),
      members: [...document.querySelectorAll('#members li')].map(li => li.textContent),
      waitingVisible: !document.getElementById('waitingRoom').hidden,
      waitingText: document.getElementById('waitingRoom').textContent,
      videoW: (document.getElementById('localVideo').videoWidth) || 0,
      remoteW: [...document.querySelectorAll('#stage .tile video')]
        .reduce((m, v) => Math.max(m, v.videoWidth || 0), 0),
    })`,
  );
  return JSON.parse(raw);
}

async function waitFor(port, room, predicate, label, tries = 50) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try {
      const s = await roomState(port, room);
      last = s;
      if (predicate(s)) return s;
    } catch (e) {
      last = { error: e.message };
    }
    await sleep(500);
  }
  throw new Error(`timeout waiting for ${label}: ${JSON.stringify(last)}`);
}

const child = [];
const cleanup = (code) => {
  for (const c of child) {
    try {
      if (c.pid && !c.killed) process.kill(c.pid);
    } catch {
      /* already gone */
    }
  }
  process.exit(code);
};
process.on('SIGINT', () => cleanup(1));

(async () => {
  const server = 'ws://127.0.0.1:9369';
  const udB = fs.mkdtempSync(path.join(os.tmpdir(), 'openmeet-p10b-'));
  const udC = fs.mkdtempSync(path.join(os.tmpdir(), 'openmeet-p10c-'));

  child.push(launch('A', 9222, []));
  child.push(launch('B', 9333, [`--user-data-dir=${udB}`]));
  child.push(launch('C', 9444, [`--user-data-dir=${udC}`]));

  try {
    log('1. A joins — its joinMeeting response is the whole point of Phase 10…');
    const roomA = await joinMeeting(9222, '甲', server);
    const a = await waitFor(9222, roomA, (s) => s.inGroup, 'A reaches the group');
    log('   media_config:', JSON.stringify(a.mediaConfig));
    log('   endpoints:', JSON.stringify(a.endpoints));

    if (!a.mediaConfig?.video) throw new Error('A got no MediaConfig from the server');
    if (!a.hasToken) throw new Error('A got no media_auth_token');
    if (!a.endpoints?.length) throw new Error('A got no endpoint list from the server');
    if (a.role !== '主持人') throw new Error(`A should be host, got ${a.role}`);

    log('2. the capture really uses the negotiated parameters…');
    const caps = await waitFor(9222, roomA, (s) => s.videoW > 0, 'A publishes video');
    log('   local videoWidth:', caps.videoW, '(negotiated', a.mediaConfig.video.width + ')');
    if (caps.videoW !== a.mediaConfig.video.width) {
      throw new Error(
        `capture ignored MediaConfig: got ${caps.videoW}, server asked ${a.mediaConfig.video.width}`,
      );
    }

    log('3. A opens the waiting room, then B tries to join…');
    await evalIn(9222, roomA, `wsCall('setWaitingRoom', { enabled: true })`);
    await sleep(800);
    const roomB = await joinMeeting(9333, '乙', server);
    const held = await waitFor(9333, roomB, (s) => s.status.includes('等候室'), 'B is held');
    log('   B status:', held.status);

    log('4. B is not in the group — no membership, no media, no token…');
    if (held.inGroup) throw new Error('B got into the group without being admitted');
    if (held.hasToken) throw new Error('B was handed a token while waiting');
    if (held.members.length) throw new Error(`B should see no members, saw ${held.members}`);

    log('5. A sees the queue…');
    const queued = await waitFor(
      9222,
      roomA,
      (s) => s.waitingVisible && s.waitingText.includes('乙'),
      'A sees B waiting',
    );
    log('   A waiting room:', queued.waitingText);

    log('6. C tries to join too, and the host turns them away…');
    const roomC = await joinMeeting(9444, '丙', server);
    await waitFor(9444, roomC, (s) => s.status.includes('等候室'), 'C is held');
    await waitFor(9222, roomA, (s) => s.waitingText.includes('丙'), 'A sees C waiting');
    await evalIn(9222, roomA, `(async () => {
      const row = [...document.querySelectorAll('#waitingRoom .member')]
        .find(li => li.textContent.includes('丙'));
      [...row.querySelectorAll('button')].find(b => b.textContent === '拒绝').click();
    })()`);
    const rejected = await waitFor(
      9444,
      roomC,
      (s) => s.status.includes('拒绝'),
      'C is told it was turned away',
    );
    log('   C status:', rejected.status);
    if (rejected.hasToken) throw new Error('C received a token despite being rejected');

    log('7. A admits B — B walks in on the token that arrived with the notice…');
    await evalIn(9222, roomA, `(async () => {
      const row = [...document.querySelectorAll('#waitingRoom .member')]
        .find(li => li.textContent.includes('乙'));
      [...row.querySelectorAll('button')].find(b => b.textContent === '允许入会').click();
    })()`);
    const inGroup = await waitFor(
      9333,
      roomB,
      (s) => s.inGroup && s.members.some((m) => m.includes('甲')),
      'B is finally in the group',
    );
    log('   B members:', JSON.stringify(inGroup.members));
    const bMedia = await waitFor(
      9333,
      roomB,
      (s) => s.remoteW > 0,
      'B receives media',
    );
    log('   B remote videoWidth:', bMedia.remoteW);

    log('8. A sees the group grow to 3…');
    const grown = await waitFor(9222, roomA, (s) => /群内 2 人/.test(s.conn), 'A sees the newcomer');
    log('   A:', grown.conn);

    log('9. a client that skips joinMeeting cannot join the group…');
    // C is logged in but never admitted, so it is the one connection for which
    // "already in a group" cannot be the reason it is refused.
    const smuggled = await evalIn(
      9444,
      roomC,
      `(async () => {
        const out = [];
        try {
          await wsCall('joinGroup', { group_id: ${JSON.stringify(MEETING_CODE)}, user_id: 'x', nickname: 'x' });
          out.push('NO-TOKEN: ACCEPTED');
        } catch (e) { out.push('NO-TOKEN: ' + e.message); }
        try {
          await wsCall('joinGroup', { group_id: ${JSON.stringify(MEETING_CODE)}, user_id: 'x', nickname: 'x', media_auth_token: 'forged' });
          out.push('FORGED: ACCEPTED');
        } catch (e) { out.push('FORGED: ' + e.message); }
        return out.join(' | ');
      })()`,
    );
    log('   ', smuggled);
    if (!smuggled.includes('NO-TOKEN: joinMeeting first')) {
      throw new Error(`joinGroup accepted a tokenless join: ${smuggled}`);
    }
    if (!smuggled.includes('FORGED: invalid media_auth_token')) {
      throw new Error(`joinGroup accepted a forged token: ${smuggled}`);
    }

    log('10. closing the waiting room releases nobody left in the queue…');
    await evalIn(9222, roomA, `wsCall('setWaitingRoom', { enabled: false })`);
    await sleep(800);
    const closed = await roomState(9222, roomA);
    if (closed.waitingText.includes('丙')) {
      throw new Error('C reappeared in the queue after being rejected');
    }

    log('11. everyone leaves → group destroyed…');
    // Let B's own MediaControl snapshot land before tearing down, so the
    // self row is settled rather than caught mid-flight.
    await sleep(1500);
    const settled = await roomState(9333, roomB);
    log('   B settled members:', JSON.stringify(settled.members));
    if (settled.members.some((m) => m.includes('（我）') && m.includes('摄像头关闭'))) {
      throw new Error(`B's own row never converged to the server snapshot: ${JSON.stringify(settled.members)}`);
    }

    for (const [port, room] of [
      [9333, roomB],
      [9222, roomA],
    ]) {
      await evalIn(port, room, `document.getElementById('leave').click()`).catch(() => undefined);
      await sleep(900);
    }
    const anyPage = await findTarget(9222, () => true).catch(() => null);
    if (anyPage) {
      const stats = await evalIn(9222, anyPage, `window.native.callService('meeting_signal','stats')`);
      log('   signal stats:', JSON.stringify(stats));
      if (!stats || stats.groups !== 0) throw new Error(`group not destroyed: ${JSON.stringify(stats)}`);
    }

    log('DONE — all business-plane assertions passed');
    cleanup(0);
  } catch (e) {
    console.error('DRIVER FAILED:', e.message);
    cleanup(1);
  }
})();
