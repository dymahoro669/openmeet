const ping = document.getElementById('ping');
const go = document.getElementById('go');
const toolbar = document.getElementById('toolbar');
const POINT = 'contributes:app.toolbar';

function renderPing(value, ok) {
  ping.textContent = value;
  ping.dataset.ok = String(ok);
}

function labelOf(extensionId) {
  // The contribution contract carries only the extension id (docs 03 §4);
  // label resolution belongs to the host until i18n lands (Phase 5).
  const tail = extensionId.split('.').pop() || extensionId;
  return tail.replace(/_/g, ' ');
}

async function renderToolbar() {
  const items = await window.native.getExtensions(POINT);
  toolbar.textContent = '';
  if (items.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'empty';
    empty.textContent = '（暂无贡献项 — quick_actions 尚未激活）';
    toolbar.append(empty);
    return;
  }
  for (const c of items) {
    const btn = document.createElement('button');
    btn.textContent = labelOf(c.item.extension);
    btn.title = `${c.item.extension} (from ${c.module})`;
    toolbar.append(btn);
  }
}

window.native
  .ping()
  .then((v) => renderPing(v, v === 'pong'))
  .catch((e) => renderPing(`error: ${e.message}`, false));

go.addEventListener('click', () => {
  window.native.openPage('openmeet://page/about');
});

document.getElementById('goJoin').addEventListener('click', () => {
  window.native.openPage('openmeet://page/inmeeting/join');
});

document.getElementById('goRecords').addEventListener('click', () => {
  window.native.openPage('openmeet://page/records');
});

document.getElementById('goTimer').addEventListener('click', () => {
  window.native.openPage('openmeet://page/inmeeting/tool_box_timer');
});

document.getElementById('goCaption').addEventListener('click', () => {
  // caption is loaded on scene:in_meeting, so fire it before routing.
  window.native
    .fireEvent('scene:in_meeting')
    .then(() => window.native.openPage('openmeet://page/inmeeting/caption'));
});

// Phase 2 demo: fire the scene event that lazily activates
// inmeeting/quick_actions, then re-render whenever contributions change.
renderToolbar();
window.native.onExtensionsChanged(renderToolbar);
window.native.fireEvent('scene:home_tab_init').then(renderToolbar);

// Phase 3 demo: a service hosted in a separate utilityProcess, reached over
// a named pipe (docs 06 §1-§3).
const pidEl = document.getElementById('pid');
const svcEl = document.getElementById('svc');

async function refreshPid() {
  const pid = await window.native.servicePid('utility');
  pidEl.textContent = pid === null ? '未运行' : String(pid);
}

document.getElementById('openHome').addEventListener('click', async () => {
  svcEl.textContent = 'calling system_open.openHome…';
  try {
    await window.native.callService('system_open', 'openHome');
    svcEl.textContent = 'ok → 服务子进程已调用 explorer';
  } catch (e) {
    svcEl.textContent = `error: ${e.message}`;
  }
  refreshPid();
});

refreshPid();

// Phase 4 demo: bridge call from a first-party page, plus the restricted
// remote page whose API surface is limited by the per-origin allowlist.
const brEl = document.getElementById('br');

document.getElementById('callBridge').addEventListener('click', async () => {
  brEl.textContent = 'calling app.getInfo…';
  try {
    const info = await window.native.call('app', 'getInfo');
    brEl.textContent = `ok ${JSON.stringify(info)}`;
  } catch (e) {
    brEl.textContent = `error: ${e.message}`;
  }
});

document.getElementById('openGuest').addEventListener('click', async () => {
  brEl.textContent = 'opening guest page…';
  try {
    const url = await window.native.openGuest();
    brEl.textContent = `opened ${url}（该页只有 app.ping / device.platform 可用）`;
  } catch (e) {
    brEl.textContent = `error: ${e.message}`;
  }
});

// Phase 5 demo: per-module i18n (with {placeholder} interpolation) plus
// qualifier-resolved assets that follow the OS theme (docs 04 §1/§4).
async function renderResources() {
  try {
    const env = await window.native.resourcesEnv();
    const title = await window.native.formatString('welcome', 'page.title');
    document.title = title;
    document.getElementById('title').textContent = title.replace('OpenMeet', '').trim() || title;

    document.getElementById('greet').textContent = await window.native.formatString(
      'welcome',
      'app.greeting',
      { name: 'Ada', place: 'OpenMeet' },
    );

    const themeKey = env.dark ? 'theme.dark' : 'theme.light';
    document.getElementById('envline').textContent = await window.native.formatString(
      'welcome',
      'env',
      {
        lang: env.lang,
        theme: await window.native.formatString('welcome', themeKey),
        density: env.density,
      },
    );

    const icon = await window.native.resolveResource('welcome', 'icon.share');
    document.getElementById('shareIcon').src = icon.url;
  } catch (e) {
    document.getElementById('greet').textContent = `resources error: ${e.message}`;
  }
}

renderResources();
window.native.onSystemThemeChanged(renderResources);

// App-level lifecycle event: modules that declare `on_startup_finished`
// (e.g. meetlog/records) activate lazily once startup completes (docs 03 §5).
window.native.fireEvent('on_startup_finished').catch(() => undefined);
