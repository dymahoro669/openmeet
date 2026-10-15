const codeEl = document.getElementById('code');
const nickEl = document.getElementById('nick');
const serverEl = document.getElementById('server');
const msgEl = document.getElementById('msg');
const enterBtn = document.getElementById('enter');
const probeBtn = document.getElementById('probe');
const modeEl = document.getElementById('mode');
const localEl = document.getElementById('localUrls');
const probeEl = document.getElementById('probeResult');

function setMsg(text, ok) {
  msgEl.textContent = text;
  msgEl.dataset.ok = String(ok);
}

// --- host / guest role ------------------------------------------------------
// Every OpenMeet process starts a signalling + SFU service for itself (docs 09
// §9), so "this machine has a service running" says nothing about whether it
// hosts the meeting. Pre-filling loopback made that mistake invisible: the
// guest machine connected to its *own* service, formed its own private group,
// and both sides waited forever. The address is therefore never guessed —
// either you explicitly host here, or you explicitly name the host.
let localUrls = ['ws://127.0.0.1:9369'];

(async () => {
  try {
    const ep = await window.native.callService('meeting_signal', 'getEndpoint');
    localUrls = (ep && ep.urls) || localUrls;
  } catch {
    /* fall back to the default port; the field stays empty on purpose */
  }
  serverEl.value = '';
  modeEl.dataset.role = 'choose';
  modeEl.textContent =
    '请选择本场会议由谁主持：点「用本机地址」由本机主持（媒体经本机转发），' +
    '或在下方填写主持人的信令地址加入别人的会议。';
  localEl.textContent = `本机地址：${localUrls.join('   ')}`;
})();

document.getElementById('useLocal').addEventListener('click', () => {
  serverEl.value = localUrls[0];
  modeEl.dataset.role = 'host';
  modeEl.textContent = '本机将主持本场会议：对方请在加入页填写上面的本机地址。';
});

// --- connectivity probe ------------------------------------------------------
// Connecting is not enough: the guest must reach the *host's* service. A probe
// that reports the peer's room population makes "we are each in our own
// group" obvious before the meeting starts, instead of after.
probeBtn.addEventListener('click', async () => {
  const server = serverEl.value.trim();
  if (!/^ws:\/\/[\w.-]+:\d+$/.test(server)) {
    probeEl.textContent = '地址形如 ws://127.0.0.1:9369';
    probeEl.dataset.ok = 'false';
    return;
  }
  probeEl.textContent = '正在测试…';
  probeEl.dataset.ok = 'true';
  probeBtn.disabled = true;
  try {
    const result = await new Promise((resolve) => {
      const ws = new WebSocket(server);
      const done = (v) => {
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        resolve(v);
      };
      const timer = setTimeout(() => done({ ok: false, detail: '连接超时' }), 4000);
      ws.onopen = () => {
        clearTimeout(timer);
        // login + a join we immediately abandon: the reply carries the peer
        // list, which is exactly what "is the host's room already there" means.
        ws.send(JSON.stringify({ id: 1, op: 'login', params: { user_id: `probe_${Date.now()}` } }));
        ws.onmessage = (e) => {
          const msg = JSON.parse(e.data);
          if (msg.id !== 1) return;
          clearTimeout(timer);
          ws.send(
            JSON.stringify({
              id: 2,
              op: 'joinGroup',
              params: {
                group_id: codeEl.value.replace(/\s+/g, '') || 'PROBE',
                user_id: `probe_${Date.now()}`,
                nickname: 'probe',
              },
            }),
          );
          if (msg.id === 1) return;
          done({
            ok: true,
            members: (msg.result && msg.result.members) || [],
          });
        };
      };
      ws.onerror = () => {
        clearTimeout(timer);
        done({ ok: false, detail: '无法连接（地址不通，或被防火墙拦截）' });
      };
    });
    if (result.ok) {
      const others = result.members.filter((m) => m.nickname !== 'probe');
      probeEl.dataset.ok = 'true';
      probeEl.textContent = `连接成功，该会议已有 ${others.length} 人${
        others.length ? `（${others.map((m) => m.nickname).join('、')}）` : ''
      }`;
    } else {
      probeEl.dataset.ok = 'false';
      probeEl.textContent = `连接失败：${result.detail}`;
    }
  } finally {
    probeBtn.disabled = false;
  }
});

enterBtn.addEventListener('click', async () => {
  const code = codeEl.value.replace(/\s+/g, '');
  if (code.length < 6) {
    setMsg('会议号至少 6 位', false);
    return;
  }
  const server = serverEl.value.trim();
  if (!/^ws:\/\/[\w.-]+:\d+$/.test(server)) {
    setMsg('信令服务器地址形如 ws://127.0.0.1:9369', false);
    return;
  }

  setMsg('正在开始会议…', true);
  try {
    // meeting.start writes the meetlog record (Phase 6).
    const started = await window.native.call('meeting', 'start', {
      meetingId: code,
      title: `会议 ${code}`,
      signalServer: server,
      nickname: nickEl.value.trim() || '我',
    });
    // In-meeting modules are lazily loaded on the in-meeting scene
    // (activation_events, docs 03 §5) — fire it before routing there.
    await window.native.fireEvent('scene:in_meeting');
    setMsg(`已创建会议记录 #${started.recordId}，正在进入…`, true);
    setTimeout(() => window.native.openPage('openmeet://page/inmeeting'), 400);
  } catch (e) {
    setMsg(`无法开始会议：${e.message}`, false);
  }
});

codeEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') enterBtn.click();
});
serverEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') probeBtn.click();
});

document.getElementById('back').addEventListener('click', () => {
  window.native.openPage('openmeet://page/welcome');
});
