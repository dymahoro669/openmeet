import { contextBridge, ipcRenderer } from 'electron';

// Design reference: rebuild/docs/07-electron-design.md §7.2
// The WeMeet analogue is window.__wmJSCallNativeTemp.sendMessage(json) with
// results delivered via __tbsRecieveNativeResult__ (docs 05 §3.1); here the
// round trip is a plain ipcRenderer.invoke Promise.
contextBridge.exposeInMainWorld('native', {
  ping: (): Promise<string> => ipcRenderer.invoke('native:ping'),
  /** Namespaced bridge call (docs 05 §3.2 analogue). */
  call: (domain: string, method: string, payload?: unknown): Promise<unknown> =>
    ipcRenderer.invoke('bridge:call', domain, method, payload),
  openPage: (url: string): Promise<string> =>
    ipcRenderer.invoke('navigate', url),
  /** Fire a scene/event in the kernel bus; resolves after lazy activations. */
  fireEvent: (event: string): Promise<string> =>
    ipcRenderer.invoke('events:fire', event),
  /** Read contributions of an extension point (docs 03 §4). */
  getExtensions: (
    pointId: string,
  ): Promise<{ module: string; pointId: string; item: { extension: string } }[]> =>
    ipcRenderer.invoke('extensions:get', pointId),
  onExtensionsChanged: (cb: () => void): (() => void) => {
    const handler = (): void => cb();
    ipcRenderer.on('extensions:changed', handler);
    return () => ipcRenderer.off('extensions:changed', handler);
  },
  /** Call a service hosted in a utilityProcess (docs 06 §1-§3). */
  callService: (
    service: string,
    method: string,
    payload?: unknown,
  ): Promise<unknown> => ipcRenderer.invoke('service:call', service, method, payload),
  /** PID of a running service host process (diagnostics / crash tests). */
  servicePid: (host: string): Promise<number | null> =>
    ipcRenderer.invoke('service:pid', host),
  /** Open the loopback guest demo page (restricted preload + allowlist). */
  openGuest: (): Promise<string> => ipcRenderer.invoke('demo:openGuest'),

  /** Resource environment: OS theme, locale and density bucket. */
  resourcesEnv: (): Promise<{ dark: boolean; lang: string; density: string }> =>
    ipcRenderer.invoke('resources:env'),
  /** Localised, interpolated string from a module's i18n bundle. */
  formatString: (
    module: string,
    key: string,
    params?: Record<string, string | number>,
  ): Promise<string> => ipcRenderer.invoke('strings:format', module, key, params),
  /** Resolve a qualifier-qualified asset to a loadable URL. */
  resolveResource: (
    module: string,
    name: string,
  ): Promise<{ url: string; entry: { path: string }; env: unknown }> =>
    ipcRenderer.invoke('resources:resolve', module, name),
  onSystemThemeChanged: (cb: () => void): (() => void) => {
    const handler = (): void => cb();
    ipcRenderer.on('resources:theme', handler);
    return () => ipcRenderer.off('resources:theme', handler);
  },
});
