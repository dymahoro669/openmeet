import { app, BrowserWindow, desktopCapturer, ipcMain, nativeTheme, session, type IpcMainInvokeEvent, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { isTrustedAppOrigin, originOf } from '@openmeet/bridge';
import { handleOpenMeetProtocol, registerOpenMeetScheme } from './protocol';
import { bootstrapModules } from './bootstrap';
import { startResources } from './resources/setup';
import { startServices } from './services/setup';
import { MeetingLogStore } from './meeting/log';
import {
  applyRemotePolicies,
  createBridge,
  type MeetingSessionState,
} from './bridge';
import { startGuestServer, type GuestServer } from './bridge/guest';
import { openModulePage, openRemotePage } from './windows';

// Must happen before `ready`.
registerOpenMeetScheme();

/**
 * Defence in depth: privileged IPC channels below are for first-party pages
 * only. Remote/guest pages get the restricted preload and can only reach
 * `bridge:call`, which applies the per-origin API allowlist.
 */
function assertFirstParty(event: IpcMainInvokeEvent): void {
  const frameUrl = event.senderFrame?.url ?? event.sender.getURL();
  const origin = originOf(frameUrl);
  if (!isTrustedAppOrigin(origin)) {
    throw new Error(`privileged channel refused for origin: ${origin}`);
  }
}

function senderOrigin(event: IpcMainInvokeEvent): string {
  return originOf(event.senderFrame?.url ?? event.sender.getURL());
}

/**
 * Resolve the app data root that holds `dist/` (staged modules) and
 * `resources/` (services.json).
 *
 *   packaged app      : <appPath>/app                (inside app.asar)
 *   versioned runtime : $OPENMEET_ROOT/app            (set by tools/launch.mjs)
 *   development       : <repo>/apps/desktop
 */
function resolveAppDir(): string {
  const runtimeRoot = process.env['OPENMEET_ROOT'];
  if (runtimeRoot) return path.join(path.resolve(runtimeRoot), 'app');

  const packaged = path.join(app.getAppPath(), 'app');
  if (fs.existsSync(packaged)) return packaged;

  const devDir = path.join(path.resolve(app.getAppPath(), '../..'), 'apps', 'desktop');
  if (fs.existsSync(devDir)) return devDir;

  throw new Error('cannot locate app directory');
}

void app.whenReady().then(async () => {
  // A packaged Windows GUI binary has no stdout/stderr, so every startup
  // message is also appended to userData/main.log — otherwise a failure in
  // the packaged app is invisible (silent death, docs 08 §7 packaging notes).
  const logFile = path.join(app.getPath('userData'), 'main.log');
  const log = (message: string, ...rest: unknown[]): void => {
    console.log('[openmeet]', message, ...rest);
    const line = `[openmeet] ${message}${
      rest.length ? ` ${rest.map((r) => (typeof r === 'string' ? r : String(r))).join(' ')}` : ''
    }\n`;
    try {
      fs.appendFileSync(logFile, line);
    } catch {
      /* logging must never break startup */
    }
  };

  ipcMain.handle('native:ping', (e) => {
    assertFirstParty(e);
    return 'pong';
  });

  const appDir = resolveAppDir();
  const modulesRoot = path.join(appDir, 'dist');
  handleOpenMeetProtocol(modulesRoot);
  log(
    `app dir: ${appDir}` +
      (process.env['OPENMEET_VERSION'] ? ` (runtime ${process.env['OPENMEET_VERSION']})` : ''),
  );

  // Media permissions: first-party pages only, media/display-capture only
  // (a denied request must produce a visible error in the page, not a silent
  // no-stream — roadmap Phase 6 verification).
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    const firstParty = isTrustedAppOrigin(originOf(wc.getURL()));
    callback(
      firstParty && (permission === 'media' || permission === 'display-capture'),
    );
  });
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      void desktopCapturer
        .getSources({ types: ['screen'] })
        .then((sources) => {
          callback({
            video: sources[0],
            audio: 'loopback',
          } as Parameters<typeof callback>[0]);
        })
        .catch(() => callback({} as Parameters<typeof callback>[0]));
    },
    { useSystemPicker: true },
  );

  const { router, bus, extensions } = await bootstrapModules(modulesRoot);

  // Renderer → main navigation goes through the kernel router (docs 07 §5).
  ipcMain.handle('navigate', (e, raw: unknown) => {
    assertFirstParty(e);
    return router.navigate(String(raw), { from: 'renderer' }).then(() => 'ok');
  });

  // Renderer fires a scene/event; awaiting lets the caller observe lazy
  // activations it causes (docs 07 §6-§7 analogues).
  ipcMain.handle('events:fire', (e, raw: unknown) => {
    assertFirstParty(e);
    return bus.emitAsync(String(raw)).then(() => 'ok');
  });

  // Extension-point read access (Phase 4 adds the per-origin allowlist).
  ipcMain.handle('extensions:get', (e, pointId: unknown) => {
    assertFirstParty(e);
    return extensions.get(String(pointId));
  });

  // Push contribution changes to every open window.
  extensions.onAnyChange(() => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('extensions:changed');
    }
  });

  // Meeting-record storage (meetlog group) — SQLite via sql.js/WASM.
  let meetingLog: MeetingLogStore | null = null;
  try {
    meetingLog = await MeetingLogStore.open(
      path.join(app.getPath('userData'), 'meetlog.sqlite'),
    );
    log(`meetlog store: ${path.join(app.getPath('userData'), 'meetlog.sqlite')}`);
  } catch (e) {
    log('meetlog store unavailable:', String(e));
  }

  // Host-side mirror of the in-meeting session (the renderer owns the real
  // media state; main keeps the record and the member list).
  let meetingSession: MeetingSessionState = {
    meetingId: null,
    recordId: null,
    startedAt: null,
    muted: false,
    cameraOn: false,
    sharing: false,
    signalServer: null,
    nickname: '我',
    members: [],
  };

  // Bridge (docs 05 §3): namespaced plugins + per-origin API allowlist.
  const bridge = createBridge({
    navigate: (url, from) => router.navigate(url, { from }),
    closeWindow: (sender) => {
      const win = BrowserWindow.fromWebContents(sender as WebContents);
      win?.close();
    },
    listRoutes: () => router.routes(),
    platform: () => process.platform,
    arch: () => process.arch,
    displaySources: async () => {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
      });
      return sources.map((s) => ({ id: s.id, name: s.name }));
    },
    meetingLog: {
      list: async (limit) => (meetingLog ? meetingLog.list(limit) : []),
      insert: async (input) => {
        if (!meetingLog) throw new Error('meetlog store unavailable');
        return meetingLog.insert(input);
      },
      end: async (id, endedAt, participants) => {
        if (!meetingLog) throw new Error('meetlog store unavailable');
        return meetingLog.end(id, endedAt, participants);
      },
    },
    session: () => meetingSession,
    patchSession: (patch) => {
      meetingSession = { ...meetingSession, ...patch };
      return meetingSession;
    },
  });

  let guest: GuestServer | null = null;
  try {
    guest = await startGuestServer();
    applyRemotePolicies(bridge, guest.origin);
    log(`guest demo page (loopback): ${guest.url}`);
  } catch (e) {
    log('guest server unavailable:', String(e));
  }

  ipcMain.handle('bridge:call', (e, domain: unknown, method: unknown, payload: unknown) =>
    bridge.call(senderOrigin(e), String(domain), String(method), payload, {
      sender: e.sender,
    }),
  );

  // Resources (docs 04 §1/§4): per-module i18n + qualifier assets, driven by
  // OS theme / locale / display scale.
  const resources = startResources(modulesRoot, log);

  ipcMain.handle('resources:env', (e) => {
    assertFirstParty(e);
    return resources.env();
  });
  ipcMain.handle(
    'strings:format',
    (e, module: unknown, key: unknown, params: unknown) => {
      assertFirstParty(e);
      return resources.formatString(
        String(module),
        String(key),
        params as Record<string, string | number> | undefined,
      );
    },
  );
  ipcMain.handle('resources:resolve', (e, module: unknown, name: unknown) => {
    assertFirstParty(e);
    return resources.resolve(String(module), String(name));
  });

  nativeTheme.on('updated', () => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('resources:theme');
    }
  });

  // Service host (docs 06 §1): services.json decides which host process runs
  // which service; `run_type: "instant"` hosts come up at boot.
  let services: Awaited<ReturnType<typeof startServices>> | null = null;
  try {
    services = await startServices(
      path.join(appDir, 'resources', 'services.json'),
      log,
    );
  } catch (e) {
    log('services unavailable:', String(e));
  }

  ipcMain.handle(
    'service:call',
    (e, service: unknown, method: unknown, payload: unknown) => {
      assertFirstParty(e);
      if (!services) return Promise.reject(new Error('services unavailable'));
      return services.host.call(String(service), String(method), payload);
    },
  );
  ipcMain.handle('service:pid', (e, host: unknown) => {
    assertFirstParty(e);
    return services ? (services.transport.pidOf(String(host)) ?? null) : null;
  });

  ipcMain.handle('demo:openGuest', async (e) => {
    assertFirstParty(e);
    if (!guest) throw new Error('guest server unavailable');
    await openRemotePage(guest.url, 'Guest · allowlist demo', [guest.origin]);
    return guest.url;
  });

  // WeMeet analogue: dispatching the entry scheme (wemeet://page/main).
  try {
    await router.navigate('openmeet://page/welcome', { from: 'shell' });
  } catch (e) {
    console.error('[openmeet] entry navigation failed:', e);
  }

  app.on('will-quit', () => {
    guest?.close();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
