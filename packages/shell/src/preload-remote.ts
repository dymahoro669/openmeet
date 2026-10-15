import { contextBridge, ipcRenderer } from 'electron';

/**
 * Restricted preload for non-first-party pages: `native.call` is the ONLY
 * exposed API, and the host applies the per-origin allowlist on every call.
 * (WeMeet analogue: remote pages get `window.__wmJSCallNativeTemp` and the
 * `com.wemeet.jsbridge.*` namespaces, filtered by `CheckJsApi` — docs 05 §3.)
 */
contextBridge.exposeInMainWorld('native', {
  call: (domain: string, method: string, payload?: unknown): Promise<unknown> =>
    ipcRenderer.invoke('bridge:call', domain, method, payload),
});
