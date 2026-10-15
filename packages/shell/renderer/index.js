const result = document.getElementById('result');

function render(value, ok) {
  result.textContent = value;
  result.dataset.ok = String(ok);
}

window.native
  .ping()
  .then((v) => render(v, v === 'pong'))
  .catch((e) => render(`error: ${e.message}`, false));
