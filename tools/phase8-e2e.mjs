// Phase 8 end-to-end driver: two OpenMeet instances join the SAME meeting
// code and verify a real SFU-relayed two-person call, mirroring the reversed
// WeMeet flow (docs/09): login → joinGroup → joinChannel → publish/subscribe.
//
//   instance A: hosts the signal+SFU service (utilityProcess), CDP :9222
//   instance B: second device simulation, CDP :9333, isolated user-data-dir
//
// Both use Electron's fake media device flags (no real hardware needed).
//
// Assertions:
//   1. both sides reach pub+sub connectionState "connected"
//   2. both remoteVideo elements receive frames (videoWidth > 0)
//   3. A mutes → B's member list shows 「已静音」 (MediaControl group message)
//   4. both leave → signal server stats show 0 groups (room destroyed)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MEETING_CODE = '88001234';

// Default: run the sources in place. `--pack [dir]` runs a packaged build
// instead (default dist-package-new/win-unpacked), which is the only way to
// prove the asar closure actually carries werift/ws.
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
const LAUNCH_ARGS = PACK_DIR
  ? []
  : [path.join(ROOT, 'packages', 'shell')];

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
  // join activates on scene:home_tab_init (manifest activation_events);
  // the privileged IPC can transiently refuse while the welcome page is
  // still committing — retry until the join page exists.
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
  // The join page never guesses the address any more (see page.js), so the
  // driver states it explicitly — same as a guest machine naming its host.
  // `--server ws://host:port` additionally exercises the LAN-address case.
  const serverArg =
    process.argv.includes('--server') && process.argv[process.argv.indexOf('--server') + 1]
      ? process.argv[process.argv.indexOf('--server') + 1]
      : 'ws://127.0.0.1:9369';
  await evalIn(
    port,
    join,
    `(async () => {
      document.getElementById('code').value = '${MEETING_CODE}';
      document.getElementById('nick').value = '${nickname}';
      await new Promise(r => setTimeout(r, 800));
      document.getElementById('server').value = ${JSON.stringify(serverArg)};
      document.getElementById('enter').click();
      return document.getElementById('server').value;
    })()`,
  );
  const room = await findTarget(port, (u) => u.includes('inmeeting/room/page.html'));
  return room;
}

async function roomState(port, room) {
  const raw = await evalIn(
    port,
    room,
    `JSON.stringify({
      status: document.getElementById('status').textContent,
      conn: document.getElementById('connectionState').textContent,
      // Phase 9 renders one dynamic tile per remote member instead of a
      // single fixed remoteVideo element.
      remoteTitles: [...document.querySelectorAll('#stage .tile h3')].map(h => h.textContent),
      remoteW: [...document.querySelectorAll('#stage .tile video')]
        .reduce((m, v) => Math.max(m, v.videoWidth || 0), 0),
      members: [...document.querySelectorAll('#members li')].map(li => li.textContent),
    })`,
  );
  return JSON.parse(raw);
}

async function waitFor(port, room, predicate, label, tries = 40) {
  for (let i = 0; i < tries; i += 1) {
    const s = await roomState(port, room);
    if (predicate(s)) return s;
    await sleep(500);
  }
  const s = await roomState(port, room);
  throw new Error(`timeout waiting for ${label}: ${JSON.stringify(s)}`);
}

(async () => {
  const userDataB = fs.mkdtempSync(path.join(os.tmpdir(), 'openmeet-b-'));
  const a = launch('A', 9222, []);
  const b = launch('B', 9333, [`--user-data-dir=${userDataB}`]);

  const cleanup = (code) => {
    for (const c of [a, b]) {
      try {
        if (c.pid && !c.killed) process.kill(c.pid);
      } catch {
        /* already gone */
      }
    }
    process.exit(code);
  };
  process.on('SIGINT', () => cleanup(1));

  try {
    log('1. A joins the meeting (hosts signal+SFU)…');
    const roomA = await joinMeeting(9222, '甲');
    log('2. B joins the same meeting code…');
    const roomB = await joinMeeting(9333, '乙');

    log('3. waiting for both peers on the same signalling service…');
    // The status line reads `信令 <endpoint> ｜ 群内 N 人 ｜ <pub state> +N 路订阅`.
    // "群内 2 人" is the assertion that matters: it proves the two clients share
    // one group, which is exactly what silently broke on two machines.
    const connA = await waitFor(
      9222,
      roomA,
      (s) => /群内 2 人/.test(s.conn) && /connected/.test(s.conn),
      'A sees both peers',
    );
    log('   A:', connA.conn, '|', connA.remoteTitles.join(' / '));
    const connB = await waitFor(
      9333,
      roomB,
      (s) => /群内 2 人/.test(s.conn) && /connected/.test(s.conn),
      'B sees both peers',
    );
    log('   B:', connB.conn, '|', connB.remoteTitles.join(' / '));

    log('4. waiting for remote video frames (SFU relay)…');
    const sA = await waitFor(9222, roomA, (s) => s.remoteW > 0, 'A remote video');
    log('   A remote videoWidth:', sA.remoteW);
    const sB = await waitFor(9333, roomB, (s) => s.remoteW > 0, 'B remote video');
    log('   B remote videoWidth:', sB.remoteW);
    log('   A members:', JSON.stringify(sA.members));
    log('   B members:', JSON.stringify(sB.members));

    log('5. A mutes → B should see 「已静音」 via MediaControl group message…');
    await evalIn(9222, roomA, `document.getElementById('toggleMute').click()`);
    const mute = await waitFor(
      9333,
      roomB,
      (s) => s.members.some((m) => m.includes('甲') && m.includes('已静音')),
      'B sees A muted',
    );
    log('   B members now:', JSON.stringify(mute.members));

    log('6. A leaves → B sees the member go; room empties out…');
    await evalIn(9222, roomA, `document.getElementById('leave').click()`);
    await waitFor(
      9333,
      roomB,
      (s) => !s.members.some((m) => m.includes('甲')),
      'B sees A leave',
    );
    await evalIn(9333, roomB, `document.getElementById('leave').click()`);
    await sleep(1000);
    // A still hosts the signal service; verify the group is destroyed.
    const anyPageA = await findTarget(9222, () => true);
    const stats = await evalIn(
      9222,
      anyPageA,
      `window.native.callService('meeting_signal', 'stats')`,
    );
    log('   signal stats after both left:', JSON.stringify(stats));
    if (!stats || stats.groups !== 0) throw new Error(`group not destroyed: ${JSON.stringify(stats)}`);

    log('DONE — all 4 assertions passed');
    cleanup(0);
  } catch (e) {
    console.error('DRIVER FAILED:', e.message);
    cleanup(1);
  }
})();
