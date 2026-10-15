const rowsEl = document.getElementById('rows');
const emptyEl = document.getElementById('empty');
const errEl = document.getElementById('err');

function fmt(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString();
}

async function load() {
  errEl.textContent = '';
  rowsEl.textContent = '';
  try {
    const records = await window.native.call('meetlog', 'list', { limit: 50 });
    emptyEl.style.display = records.length === 0 ? 'block' : 'none';
    for (const r of records) {
      const tr = document.createElement('tr');
      for (const cell of [
        r.id,
        r.meeting_id,
        r.title || '—',
        fmt(r.started_at),
        r.ended_at ? fmt(r.ended_at) : '进行中',
        r.participants,
      ]) {
        const td = document.createElement('td');
        td.textContent = String(cell);
        tr.append(td);
      }
      rowsEl.append(tr);
    }
  } catch (e) {
    errEl.textContent = `读取会议记录失败：${e.message}`;
  }
}

document.getElementById('back').addEventListener('click', () => {
  window.native.openPage('openmeet://page/welcome');
});

load();
