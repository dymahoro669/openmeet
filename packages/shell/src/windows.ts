import { BrowserWindow } from 'electron';
import path from 'node:path';
import { DEFAULT_URL_POLICY, UrlGuard, type UrlPolicy } from '@openmeet/bridge';

/**
 * Open a window for a module page document, e.g.
 * `openmeet://app/modules/home/welcome/page.html`.
 */
export function openModulePage(url: string): Promise<void> {
  const win = new BrowserWindow({
    width: 1000,
    height: 700,
    title: 'OpenMeet',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  applyNavigationPolicy(win, url);
  return win.loadURL(url).then(() => undefined);
}

/**
 * Open a non-first-party page with the *restricted* preload: the only exposed
 * API is `native.call`, and the host enforces the per-origin allowlist.
 *
 * `extraOrigins` widens the URL policy for deliberately hosted pages (the
 * loopback guest demo); it never relaxes the bridge API allowlist.
 */
export function openRemotePage(
  url: string,
  title = 'Guest',
  extraOrigins: string[] = [],
): Promise<void> {
  const policy: UrlPolicy = extraOrigins.length
    ? { ...DEFAULT_URL_POLICY, allowedOrigins: [...DEFAULT_URL_POLICY.allowedOrigins, ...extraOrigins] }
    : DEFAULT_URL_POLICY;
  new UrlGuard(policy).assertAllowed(url);

  const win = new BrowserWindow({
    width: 900,
    height: 640,
    title,
    webPreferences: {
      preload: path.join(__dirname, 'preload-remote.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  applyNavigationPolicy(win, url, new UrlGuard(policy));
  return win.loadURL(url).then(() => undefined);
}

function applyNavigationPolicy(
  win: BrowserWindow,
  entryUrl: string,
  guard: UrlGuard = new UrlGuard(),
): void {
  // Stay on the entry page: any attempt to navigate elsewhere must pass the
  // URL policy (WeMeet analogue: `CheckLawfulScheme` + URL allowlist).
  win.webContents.on('will-navigate', (event, target) => {
    if (target === entryUrl) return;
    if (!guard.isAllowed(target)) {
      event.preventDefault();
      console.warn('[openmeet] navigation blocked by URL policy:', target);
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}
