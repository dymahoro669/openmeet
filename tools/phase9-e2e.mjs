// Phase 9 end-to-end driver: THREE OpenMeet instances in one meeting, proving
// the control plane WeMeet broadcasts over its group custom messages
// (docs/09 §7) actually works end to end — roles are decided by the server and
// pushed back as snapshots, never decided by a renderer.
//
//   A : hosts the signal+SFU service, CDP :9222, joins first  → 主持人
//   B : second device simulation,      CDP :9333              → 参会者 → 联席主持人
//   C : third device simulation,       CDP :9444              → 参会者 → 被移出
//
// All use Electron's fake media device flags (no real hardware needed).
//
// Assertions:
//   1. all three see 群内 3 人 and reach a connected publish state
//   2. every side receives remote frames — the SFU relays to N-1 publishers
//   3. A is 主持人, B and C start as 参会者
//   4. C raises a hand → A's list shows ✋ 已举手          (UpdateStreamHandRaise)
//   5. C tries to kick B → refused, the reason is shown  (server is the authority)
//   6. A promotes B to co-host → both sides agree       (HandleCoHostChange)
//   7. B pins C → A's list shows 📌                      (UpdatePinUserInfo)
//   8. A kicks C → C is told why, others drop the member(HandleKickOutNotify)
//   9. A leaves → B succeeds to 主持人                    (host succession)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MEETING_CODE = '88005566';

// `--pack [dir]` runs a packaged build instead of the sources, which is the
// only way to prove the asar dependency closure really carries werift/ws.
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

/** Join a meeting from the welcome page; returns the room target. */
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
      return document.getElementById('server').value;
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
      watermarkOn: document.getElementById('watermark').dataset.on,
      remoteW: [...document.querySelectorAll('#stage .tile video')]
        .reduce((m, v) => Math.max(m, v.videoWidth || 0), 0),
      remoteCount: document.querySelectorAll('#stage .tile').length - 1,
      members: [...document.querySelectorAll('#members li')].map(li => li.textContent),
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
      // A kicked page navigates away ~1.5s after the notice, so the target can
      // vanish mid-wait. Losing the race is not the failure being tested.
      last = { error: e.message };
    }
    await sleep(500);
  }
  throw new Error(`timeout waiting for ${label}: ${JSON.stringify(last)}`);
}

/**
 * Click one of a member's role actions. The buttons are rendered per member
 * and only when the local client *believes* it has the right — but the point
 * of assertion 5 is that the server rejects it regardless, so the driver
 * clicks whatever is on screen rather than calling the API directly.
 */
async function clickMemberAction(port, room, nickname, label) {
  const clicked = await evalIn(
    port,
    room,
    `(() => {
      const row = [...document.querySelectorAll('#members li')]
        .find(li => li.querySelector('.name')?.textContent.includes(${JSON.stringify(nickname)}));
      if (!row) return 'no-row';
      const btn = [...row.querySelectorAll('.actions button')]
        .find(b => b.textContent === ${JSON.stringify(label)});
      if (!btn) return 'no-button';
      btn.click();
      return 'clicked';
    })()`,
  );
  if (clicked !== 'clicked') throw new Error(`cannot click ${label} on ${nickname}: ${clicked}`);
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
  const udB = fs.mkdtempSync(path.join(os.tmpdir(), 'openmeet-p9b-'));
  const udC = fs.mkdtempSync(path.join(os.tmpdir(), 'openmeet-p9c-'));

  const a = launch('A', 9222, []);
  child.push(a);
  const b = launch('B', 9333, [`--user-data-dir=${udB}`]);
  child.push(b);
  const c = launch('C', 9444, [`--user-data-dir=${udC}`]);
  child.push(c);

  try {
    log('1. A, B, C join the same meeting code…');
    const roomA = await joinMeeting(9222, '甲', server);
    const roomB = await joinMeeting(9333, '乙', server);
    const roomC = await joinMeeting(9444, '丙', server);

    log('2. waiting for all three on the same signalling service…');
    const connA = await waitFor(
      9222,
      roomA,
      (s) => /群内 3 人/.test(s.conn) && /connected/.test(s.conn),
      'A sees 3 peers',
    );
    log('   A:', connA.conn);
    const connB = await waitFor(
      9333,
      roomB,
      (s) => /群内 3 人/.test(s.conn) && /connected/.test(s.conn),
      'B sees 3 peers',
    );
    log('   B:', connB.conn);
    const connC = await waitFor(
      9444,
      roomC,
      (s) => /群内 3 人/.test(s.conn) && /connected/.test(s.conn),
      'C sees 3 peers',
    );
    log('   C:', connC.conn);

    log('3. waiting for remote frames — the SFU must relay to N-1 publishers…');
    const fA = await waitFor(9222, roomA, (s) => s.remoteCount === 2 && s.remoteW > 0, 'A sees 2 remotes');
    log('   A: 2 remote tiles, videoWidth', fA.remoteW);
    const fB = await waitFor(9333, roomB, (s) => s.remoteCount === 2 && s.remoteW > 0, 'B sees 2 remotes');
    log('   B: 2 remote tiles, videoWidth', fB.remoteW);
    const fC = await waitFor(9444, roomC, (s) => s.remoteCount === 2 && s.remoteW > 0, 'C sees 2 remotes');
    log('   C: 2 remote tiles, videoWidth', fC.remoteW);

    log('4. roles: the first joiner is the host, the others are participants…');
    const rA = await roomState(9222, roomA);
    const rB = await roomState(9333, roomB);
    const rC = await roomState(9444, roomC);
    log('   roles:', rA.role, '/', rB.role, '/', rC.role);
    if (rA.role !== '主持人') throw new Error(`A should be host, got ${rA.role}`);
    if (rB.role !== '参会者' || rC.role !== '参会者') {
      throw new Error(`B/C should be participants, got ${rB.role}/${rC.role}`);
    }

    log('5. C raises a hand → A should see ✋ 已举手…');
    await evalIn(9444, roomC, `document.getElementById('toggleHand').click()`);
    const hand = await waitFor(
      9222,
      roomA,
      (s) => s.members.some((m) => m.includes('丙') && m.includes('已举手')),
      'A sees C raise a hand',
    );
    log('   A members:', JSON.stringify(hand.members));

    log('6. C bypasses its own UI and asks the server directly to kick B…');
    // C's UI never renders 移出 for a non-host, which proves nothing about the
    // server. So the driver goes around the UI and speaks the wire protocol —
    // exactly what a hostile renderer would do.
    const verdict = await evalIn(
      9444,
      roomC,
      `(async () => {
        const target = [...state.members.values()].find(m => m.nickname === '乙');
        try {
          await wsCall('kickOut', { user_id: target.user_id });
          return 'ACCEPTED';
        } catch (e) {
          return 'DENIED: ' + e.message;
        }
      })()`,
    );
    log('   server verdict:', verdict);
    if (!verdict.startsWith('DENIED')) throw new Error(`server accepted a non-host kick: ${verdict}`);
    if (!verdict.includes('主持人权限')) throw new Error(`unexpected denial reason: ${verdict}`);
    // …and B must still be there, untouched.
    const stillB = await roomState(9333, roomB);
    if (!stillB.members.some((m) => m.includes('乙'))) {
      throw new Error('B was removed despite the refusal');
    }

    log('7. A promotes B to co-host → both sides must agree…');
    await clickMemberAction(9222, roomA, '乙', '设为联席');
    const coB = await waitFor(
      9333,
      roomB,
      (s) => s.role === '联席主持人',
      'B becomes co-host',
    );
    log('   B role:', coB.role);
    await waitFor(
      9222,
      roomA,
      (s) => s.members.some((m) => m.includes('乙') && m.includes('联席主持人')),
      'A sees B as co-host',
    );

    log('8. B (co-host) pins C → A should see 📌…');
    await clickMemberAction(9333, roomB, '丙', '钉选');
    const pinned = await waitFor(
      9222,
      roomA,
      (s) => s.members.some((m) => m.includes('丙') && m.includes('已钉选')),
      'A sees C pinned',
    );
    log('   A members:', JSON.stringify(pinned.members));

    log('9. A kicks C → C is told why, the others drop the member…');
    await clickMemberAction(9222, roomA, '丙', '移出');
    const kicked = await waitFor(9444, roomC, (s) => s.status.includes('移出会议'), 'C is told');
    log('   C status:', kicked.status);
    const afterKick = await waitFor(
      9333,
      roomB,
      (s) => !s.members.some((m) => m.includes('丙')) && /群内 2 人/.test(s.conn),
      'B sees C gone',
    );
    log('   B:', afterKick.conn);

    log('10. A leaves → B must succeed to 主持人…');
    await evalIn(9222, roomA, `document.getElementById('leave').click()`);
    const promoted = await waitFor(
      9333,
      roomB,
      (s) => s.role === '主持人',
      'B succeeds to host',
    );
    log('   B role after succession:', promoted.role);

    log('11. B leaves → the group is destroyed…');
    await evalIn(9333, roomB, `document.getElementById('leave').click()`);
    await sleep(1200);
    const anyPage = await findTarget(9333, () => true);
    const stats = await evalIn(
      9333,
      anyPage,
      `window.native.callService('meeting_signal', 'stats')`,
    );
    log('   signal stats:', JSON.stringify(stats));
    if (!stats || stats.groups !== 0) throw new Error(`group not destroyed: ${JSON.stringify(stats)}`);

    log('DONE — all control-plane assertions passed');
    cleanup(0);
  } catch (e) {
    console.error('DRIVER FAILED:', e.message);
    cleanup(1);
  }
})();
