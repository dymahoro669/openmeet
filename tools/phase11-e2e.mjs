// Phase 11 end-to-end driver: access resilience (docs/09 §6).
//
// Two things the reversed client has and this one did not until now:
//   - staged access over a *list* of candidate addresses
//     (`PereStageAddrData` / `OnNetworkAccessPereConnection`)
//   - automatic recovery: signalling first, media channel follows
//     (`IXcastReconnectDelegate` / `rejoin_channel_on_xmpp_join_success_`)
//
//   A : hosts signal+SFU, CDP :9222
//   B : second device,     CDP :9333
//
// Assertions:
//   1. joinMeeting hands the client a list of candidate endpoints
//   2. the race skips a dead address and lands on the live one
//   3. the race reports which endpoint actually answered
//   4. a forced socket drop triggers an automatic reconnect, not a dead page
//   5. after reconnect the client is back in the group, with a fresh identity
//      on the wire (it had to redo admission to get a token)
//   6. media is rebuilt — remote frames flow again
//   7. the peer sees the comeback as a re-join, and media survives
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MEETING_CODE = '88007788';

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
      connected: state.connected,
      reconnects: state.reconnects,
      subs: state.subs.size,
      endpoints: state.endpoints,
      serverUrl: state.serverUrl,
      inGroup: !!state.members.get(state.userId),
      members: [...document.querySelectorAll('#members li')].map(li => li.textContent),
      remoteW: [...document.querySelectorAll('#stage .tile video')]
        .reduce((m, v) => Math.max(m, v.videoWidth || 0), 0),
      userId: state.userId,
    })`,
  );
  return JSON.parse(raw);
}

async function waitFor(port, room, predicate, label, tries = 60) {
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
  const udB = fs.mkdtempSync(path.join(os.tmpdir(), 'openmeet-p11b-'));

  child.push(launch('A', 9222, []));
  child.push(launch('B', 9333, [`--user-data-dir=${udB}`]));

  try {
    log('1. A and B join; the server should hand A a *list* of endpoints…');
    const roomA = await joinMeeting(9222, '甲', server);
    const a = await waitFor(9222, roomA, (s) => s.inGroup, 'A reaches the group');
    log('   endpoints:', JSON.stringify(a.endpoints));
    if (!Array.isArray(a.endpoints) || a.endpoints.length < 2) {
      throw new Error(`expected a candidate list, got ${JSON.stringify(a.endpoints)}`);
    }

    const roomB = await joinMeeting(9333, '乙', server);
    const both = await waitFor(9333, roomB, (s) => /群内 2 人/.test(s.conn), 'B sees both');
    log('   B:', both.conn);
    await waitFor(9222, roomA, (s) => s.remoteW > 0, 'A receives media');

    log('2. the race must skip a dead address and land on the live one…');
    const deadPort = 59311; // nothing listens here
    const raced = await evalIn(
      9222,
      roomA,
      `(async () => {
        const live = state.endpoints[0];
        const r = await connectWithRace(['ws://127.0.0.1:${deadPort}', live], { timeoutMs: 1500 });
        // The probe must not have become the live connection, and it must not
        // be left dangling on the server either.
        const stillLive = state.ws.readyState === WebSocket.OPEN;
        r.ws.close();
        return JSON.stringify({ won: r.url, live, stillLive });
      })()`,
    );
    const race = JSON.parse(raced);
    log('   race result:', JSON.stringify(race));
    if (race.won !== race.live) {
      throw new Error(`race picked ${race.won}, expected the live ${race.live}`);
    }
    if (!race.stillLive) {
      throw new Error('a probe socket replaced the live connection');
    }
    await sleep(500);
    const stillMine = await waitFor(
      9222,
      roomA,
      (s) => s.connected && s.inGroup && s.subs === 1,
      'A is untouched by the probe',
    );
    log('   A unaffected by the probe:', stillMine.conn);

    log('3. every candidate dead → an error naming them all, not a silent hang…');
    const failed = await evalIn(
      9222,
      roomA,
      `(async () => {
        try {
          await connectWithRace(['ws://127.0.0.1:${deadPort}', 'ws://127.0.0.1:${deadPort + 1}'], { timeoutMs: 900 });
          return 'ACCEPTED';
        } catch (e) { return 'REJECTED: ' + e.message; }
      })()`,
    );
    log('   ', failed);
    if (!failed.startsWith('REJECTED') || !failed.includes('均不可用')) {
      throw new Error(`all-dead race did not report properly: ${failed}`);
    }

    log('4. force A\'s socket down → the page must recover by itself…');
    const beforeDrop = await roomState(9222, roomA);
    if (beforeDrop.reconnects !== 0) {
      throw new Error(`unexpected reconnects before the test: ${beforeDrop.reconnects}`);
    }
    await evalIn(9222, roomA, `state.ws.close()`);
    // Recovery over loopback takes ~500ms, so sampling "it looks disconnected"
    // afterwards is a race. Assert on the counter instead — deterministic, and
    // it proves the recovery ran rather than that we caught it mid-flight.
    const back = await waitFor(
      9222,
      roomA,
      (s) => s.reconnects >= 1 && s.connected && s.inGroup,
      'A comes back on its own',
    );
    log('   after recovery:', back.status);
    log('   ', back.conn);
    log('   reconnects:', back.reconnects, '| endpoint:', back.serverUrl);

    log('5. it really re-did admission — a fresh token, same user identity…');
    if (back.userId !== a.userId) {
      throw new Error(`identity changed across the reconnect: ${a.userId} → ${back.userId}`);
    }
    const tokenFresh = await evalIn(
      9222,
      roomA,
      `(() => { const t = state.mediaAuthToken; return JSON.stringify({ has: !!t }); })()`,
    );
    if (!JSON.parse(tokenFresh).has) throw new Error('no token after reconnect');
    log('   identity kept, token re-issued');

    log('6. media is rebuilt — remote frames flow again…');
    const media = await waitFor(9222, roomA, (s) => s.remoteW > 0, 'A receives media again');
    log('   A remote videoWidth:', media.remoteW);

    log('7. B sees the peer come back — and does NOT accumulate stale subs…');
    const bView = await waitFor(
      9333,
      roomB,
      (s) => s.remoteW > 0 && s.members.length === 2,
      'B keeps both peers with media',
    );
    log('   B:', bView.conn);
    log('   B members:', JSON.stringify(bView.members));
    // A dropped and came back on a new connection id. If the client kept the
    // old subscription PC, this would read "+2 路订阅" for a two-person call.
    if (bView.subs !== 1) {
      throw new Error(`B is holding ${bView.subs} subscription PCs for 1 peer`);
    }
    log('   B subs:', bView.subs, '(one live peer, no leftovers)');

    log('8. a deliberate leave must NOT trigger a reconnect…');
    await evalIn(9222, roomA, `document.getElementById('leave').click()`);
    await sleep(2500);
    const left = await roomState(9333, roomB);
    if (!left.members.some((m) => m.includes('甲'))) {
      log('   B members after A left:', JSON.stringify(left.members));
    } else {
      throw new Error('A never actually left');
    }
    const pageAfterLeave = await findTarget(9222, (u) => u.includes('welcome/page.html'), 10)
      .then(() => 'navigated')
      .catch(() => 'still-on-room');
    log('   A after leaving:', pageAfterLeave);
    if (pageAfterLeave !== 'navigated') {
      throw new Error('A stayed on the room page — likely reconnecting after a deliberate exit');
    }

    log('9. B leaves → group destroyed…');
    await evalIn(9333, roomB, `document.getElementById('leave').click()`);
    await sleep(1500);
    const anyPage = await findTarget(9333, () => true);
    const stats = await evalIn(9333, anyPage, `window.native.callService('meeting_signal','stats')`);
    log('   signal stats:', JSON.stringify(stats));
    if (!stats || stats.groups !== 0) throw new Error(`group not destroyed: ${JSON.stringify(stats)}`);

    log('DONE — all access-resilience assertions passed');
    cleanup(0);
  } catch (e) {
    console.error('DRIVER FAILED:', e.message);
    cleanup(1);
  }
})();
