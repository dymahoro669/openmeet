import fs from 'node:fs';
import path from 'node:path';
import { protocol } from 'electron';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};

/**
 * Must run before app `ready` (Electron requirement for custom protocols).
 * `standard` makes `openmeet://app/...` parse with host + path so module
 * documents can resolve relative assets normally.
 */
export function registerOpenMeetScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'openmeet',
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
  ]);
}

/**
 * Serve module resources: `openmeet://app/modules/<group>/<name>/<file>`.
 * The WeMeet analogue is TBSLocalResHandler / the custom-scheme resource
 * path (docs 05 §2.3), expressed here as a plain static file server.
 */
export function handleOpenMeetProtocol(modulesRoot: string): void {
  const root = path.resolve(modulesRoot);

  protocol.handle('openmeet', (req) => {
    try {
      const u = new URL(req.url);
      let rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');

      if (!rel.startsWith('modules/')) return text('not found', 404);
      // URL: modules/<group>/<name>/<file> → dist layout: <group>/<name>/<file>
      // (tsc rootDir strips the modules/ level).
      rel = rel.slice('modules/'.length);

      const target = path.resolve(root, rel);
      if (target !== root && !target.startsWith(root + path.sep)) {
        return text('forbidden', 403);
      }
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return text('not found', 404);
      }

      const ext = path.extname(target).toLowerCase();
      return new Response(fs.readFileSync(target), {
        headers: { 'content-type': MIME[ext] ?? 'application/octet-stream' },
      });
    } catch (e) {
      return text(`protocol error: ${String(e)}`, 500);
    }
  });
}

function text(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
