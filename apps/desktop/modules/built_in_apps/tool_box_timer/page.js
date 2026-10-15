const timeEl = document.getElementById('time');
const presetEl = document.getElementById('preset');
const customEl = document.getElementById('custom');

let remaining = Number(presetEl.value);
let handle = null;
let deadline = 0;

function fmt(seconds) {
  const m = Math.floor(Math.max(0, seconds) / 60);
  const s = Math.max(0, seconds) % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function render() {
  timeEl.textContent = fmt(Math.round((deadline - Date.now()) / 1000));
  if (deadline - Date.now() <= 0 && handle) {
    clearInterval(handle);
    handle = null;
    timeEl.dataset.running = 'false';
    timeEl.textContent = '00:00';
  }
}

function start() {
  const seconds = Number(customEl.value || presetEl.value);
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  remaining = seconds;
  deadline = Date.now() + remaining * 1000;
  if (handle) clearInterval(handle);
  handle = setInterval(render, 250);
  timeEl.dataset.running = 'true';
}

document.getElementById('start').addEventListener('click', start);

document.getElementById('pause').addEventListener('click', () => {
  if (!handle) return;
  remaining = Math.round((deadline - Date.now()) / 1000);
  clearInterval(handle);
  handle = null;
  timeEl.dataset.running = 'false';
  render();
});

document.getElementById('reset').addEventListener('click', () => {
  if (handle) clearInterval(handle);
  handle = null;
  remaining = Number(presetEl.value);
  deadline = Date.now() + remaining * 1000;
  timeEl.dataset.running = 'false';
  timeEl.textContent = fmt(remaining);
});

document.getElementById('back').addEventListener('click', () => {
  window.native.openPage('openmeet://page/welcome');
});

// Show that this module really contributed to the app toolbar extension point.
(async () => {
  try {
    const items = await window.native.getExtensions('contributes:app.toolbar');
    document.getElementById('contribution').textContent =
      `contributes:app.toolbar 当前贡献者：${items.map((i) => i.module).join('、') || '（无）'}`;
  } catch (e) {
    document.getElementById('contribution').textContent = `无法读取扩展点：${e.message}`;
  }
})();

render();
