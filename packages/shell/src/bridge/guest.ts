import http from 'node:http';

/**
 * Dev-only loopback guest page used to demonstrate the bridge allowlist: a
 * page on a *different origin* from the app (http://127.0.0.1:<ephemeral>),
 * so the API allowlist applies to it exactly as it would to a remote page.
 */

const GUEST_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><title>Guest · allowlist demo</title>
<style>
  body { font-family: system-ui, 'Segoe UI', 'Microsoft YaHei', sans-serif; margin: 2rem auto; max-width: 44rem; }
  li { margin: 0.4rem 0; }
  code { background: rgba(127,127,127,0.15); padding: 0.1rem 0.35rem; border-radius: 4px; }
  .ok { color: seagreen; font-weight: 600; }
  .no { color: crimson; font-weight: 600; }
  .src { color: gray; font-size: 0.85rem; }
</style></head>
<body>
  <h1>受限远程页（白名单演示）</h1>
  <p class="src">本页来自 <code>http://127.0.0.1</code>，<b>不是</b>第一方 <code>openmeet://app</code> 页面。
     preload 只暴露 <code>native.call</code>，且每次调用都按 origin 查白名单。</p>
  <ul id="results"></ul>
  <script>
    const results = document.getElementById('results');
    async function probe(domain, method, payload, expect) {
      const li = document.createElement('li');
      let ok, text;
      try {
        const value = await window.native.call(domain, method, payload);
        ok = true; text = JSON.stringify(value);
      } catch (e) {
        ok = false; text = e.message.replace(/^Error invoking remote method[^:]*:\\s*/, '');
      }
      li.innerHTML =
        '<code>' + domain + '.' + method + '</code> ' +
        '<span class="' + (ok ? 'ok">✅ 放行' : 'no">⛔ 拒绝') + '</span> — ' +
        text + ' <span class="src">（预期：' + expect + '）</span>';
      results.append(li);
    }
    probe('app', 'ping', {}, '放行');
    probe('device', 'platform', {}, '放行');
    probe('app', 'getInfo', {}, '拒绝');
    probe('navigate', 'open', { url: 'openmeet://page/about' }, '拒绝');
    probe('window', 'close', {}, '拒绝');
  </script>
</body></html>`;

export interface GuestServer {
  origin: string;
  url: string;
  close(): void;
}

export async function startGuestServer(): Promise<GuestServer> {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/guest.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(GUEST_HTML);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // Loopback only, ephemeral port — dev demo, not a public surface.
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const origin = `http://127.0.0.1:${port}`;

  return {
    origin,
    url: `${origin}/guest.html`,
    close: () => server.close(),
  };
}
