// Phase 6 end-to-end driver: joins a meeting, exercises WebRTC + controls,
// leaves, then reads the SQLite-backed records. Uses Electron's fake media
// device flags so the flow is verifiable without real hardware.
const CDP = 'http://127.0.0.1:9222';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets() {
  const res = await fetch(`${CDP}/json/list`);
  return (await res.json()).filter((t) => t.type === 'page');
}

async function findTarget(match, tries = 20) {
  for (let i = 0; i < tries; i += 1) {
    const t = (await targets()).find((x) => match(x.url));
    if (t) return t;
    await sleep(500);
  }
  throw new Error(`target not found: ${match}`);
}

function connect(targetId) {
  const ws = new WebSocket(`ws://${CDP.replace('http://', '')}/devtools/page/${targetId}`);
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

async function evalIn(target, expression) {
  const c = connect(target.id);
  await c.ready;
  const msg = await c.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  c.close();
  if (msg.result?.exceptionDetails) {
    throw new Error(msg.result.exceptionDetails.exception?.description ?? 'eval failed');
  }
  return msg.result?.result?.value;
}

const log = (...a) => console.log(...a);

(async () => {
  const welcome = await findTarget((u) => u.includes('home/welcome/page.html'));
  log('1. welcome:', welcome.url.split('/').slice(-2).join('/'));

  // Join page
  await evalIn(welcome, `window.native.openPage('openmeet://page/inmeeting/join')`);
  const join = await findTarget((u) => u.includes('inmeeting/join/page.html'));
  log('2. join page opened:', join.url.includes('join'));

  // Invalid code first (negative case)
  const bad = await evalIn(
    join,
    `(async () => {
      document.getElementById('code').value = '12';
      document.getElementById('enter').click();
      await new Promise(r => setTimeout(r, 300));
      return document.getElementById('msg').textContent;
    })()`,
  );
  log('3. short code rejected:', bad);

  // Valid code -> meeting.start -> room
  await evalIn(
    join,
    `(async () => {
      document.getElementById('code').value = '123456789';
      document.getElementById('enter').click();
      await new Promise(r => setTimeout(r, 1200));
      return document.getElementById('msg').textContent;
    })()`,
  );
  const room = await findTarget((u) => u.includes('inmeeting/room/page.html'));
  log('4. room page opened');

  // Wait for media + loopback negotiation
  await sleep(3500);
  const media = await evalIn(
    room,
    `JSON.stringify({
      title: document.getElementById('meetingTitle').textContent,
      status: document.getElementById('status').textContent,
      statusOk: document.getElementById('status').dataset.ok,
      conn: document.getElementById('connectionState').textContent,
      localStream: !!(document.getElementById('localVideo').srcObject),
      remoteStream: !!(document.getElementById('remoteVideo').srcObject),
      members: [...document.querySelectorAll('#members li')].map(li => li.textContent),
    })`,
  );
  const m = JSON.parse(media);
  log('5. meetingTitle:', m.title);
  log('   status     :', m.status, '(ok=' + m.statusOk + ')');
  log('   PC state   :', m.conn);
  log('   local stream:', m.localStream);
  log('   remote track:', m.remoteStream, '  ← WebRTC ontrack');
  log('   members    :', JSON.stringify(m.members));

  // Controls
  const toggles = await evalIn(
    room,
    `(async () => {
      document.getElementById('toggleMute').click();
      document.getElementById('toggleCamera').click();
      await new Promise(r => setTimeout(r, 500));
      const s = await window.native.call('meeting', 'getState');
      return JSON.stringify({ muted: s.muted, cameraOn: s.cameraOn, members: s.members });
    })()`,
  );
  log('6. after mute+camera toggles:', toggles);

  // Screen-share source enumeration (native, via desktopCapturer)
  const sources = await evalIn(
    room,
    `(async () => {
      const s = await window.native.call('device', 'getDisplaySources');
      return JSON.stringify({ count: s.length, first: s[0]?.name ?? null });
    })()`,
  );
  log('7. display sources (main/native):', sources);

  // Leave
  const left = await evalIn(
    room,
    `(async () => {
      document.getElementById('leave').click();
      await new Promise(r => setTimeout(r, 800));
      return 'left';
    })()`,
  );
  log('8.', left);

  // Records page (SQLite)
  const welcome2 = await findTarget((u) => u.includes('home/welcome/page.html'));
  await evalIn(welcome2, `window.native.openPage('openmeet://page/records')`);
  const records = await findTarget((u) => u.includes('meetlog/records/page.html'));
  await sleep(900);
  const table = await evalIn(
    records,
    `JSON.stringify({
      err: document.getElementById('err').textContent,
      rows: [...document.querySelectorAll('#rows tr')].map(tr => [...tr.children].map(td => td.textContent)),
    })`,
  );
  const t = JSON.parse(table);
  log('9. records err:', t.err || '(none)');
  for (const row of t.rows) log('   row:', row.join(' | '));
  log('   total records:', t.rows.length);
  log('DONE');
  process.exit(0);
})().catch((e) => {
  console.error('DRIVER FAILED:', e.message);
  process.exit(1);
});
