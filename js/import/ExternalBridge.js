/**
 * External API for browser extensions and scripts.
 *
 *   window.CPWhiteboard.import(payload, options) → Promise<result>
 *   window.CPWhiteboard.registerImporter(importer) → unregister()
 *
 * postMessage bridge (for extension content scripts, which run in an
 * isolated world and cannot see window.CPWhiteboard):
 *   in : { source: 'cp-whiteboard-extension', type: 'import', payload, options?, requestId }
 *        { source: 'cp-whiteboard-extension', type: 'ping', requestId }
 *   out: { source: 'cp-whiteboard', type: 'import-result', requestId, ok, error?, result? }
 *        { source: 'cp-whiteboard', type: 'pong' | 'ready', version }
 * Only messages posted from this same window are accepted (a content script
 * shares the page's window); other frames/windows and other `source` values
 * are ignored. Payloads are validated like any other import.
 */
export const API_VERSION = '1.0';
export const BRIDGE_IN = 'cp-whiteboard-extension';
export const BRIDGE_OUT = 'cp-whiteboard';
const MAX_PENDING = 16;

function cleanRequestId(value) {
    if (typeof value === 'string' && value.length <= 128) return value;
    if (Number.isSafeInteger(value)) return value;
    return undefined;
}

/** Plain, structured-clone-safe summary of an import result. */
export function summarizeResult(result) {
    return {
        mode: result.mode,
        importer: result.importer,
        count: result.count,
        elementIds: result.elementIds.slice(0, 10000),
        alternatives: (result.alternatives || []).map(({ id, label }) => ({ id, label }))
    };
}

/** True when the event is a bridge request this window should handle. */
export function isBridgeRequest(event, win) {
    const data = event?.data;
    return Boolean(event) && event.source === win && Boolean(data) && typeof data === 'object' &&
        !Array.isArray(data) && data.source === BRIDGE_IN && typeof data.type === 'string';
}

/**
 * Create the `message` listener. `importFn(payload, options)` returns a promise.
 * `onResult(result)` / `onError(error)` let the UI show feedback.
 */
export function createBridgeHandler({ win, importFn, onResult, onError }) {
    let pending = 0;
    return function handleBridgeMessage(event) {
        if (!isBridgeRequest(event, win)) return false;
        const data = event.data;
        const requestId = cleanRequestId(data.requestId);
        const targetOrigin = event.origin && event.origin !== 'null' ? event.origin : '*';
        const reply = message => {
            try {
                event.source.postMessage({ source: BRIDGE_OUT, requestId, ...message }, targetOrigin);
            } catch { /* the window went away */ }
        };
        if (data.type === 'ping') {
            reply({ type: 'pong', ok: true, version: API_VERSION });
            return true;
        }
        if (data.type !== 'import') {
            reply({ type: 'error', ok: false, error: '不支援的訊息類型。' });
            return true;
        }
        if (pending >= MAX_PENDING) {
            reply({ type: 'import-result', ok: false, error: '匯入請求過多，請稍後再試。' });
            return true;
        }
        pending++;
        Promise.resolve()
            .then(() => importFn(data.payload, data.options))
            .then(result => {
                onResult?.(result);
                reply({ type: 'import-result', ok: true, result: summarizeResult(result) });
            }, error => {
                onError?.(error);
                reply({ type: 'import-result', ok: false, error: String(error?.message || error || '匯入失敗。').slice(0, 500) });
            })
            .finally(() => { pending--; });
        return true;
    };
}

/** Build the frozen `window.CPWhiteboard` object. */
export function createPublicApi(service, { onResult, onError } = {}) {
    return Object.freeze({
        version: API_VERSION,
        import(payload, options) {
            return service.import(payload, options).then(result => {
                onResult?.(result);
                return result;
            }, error => {
                onError?.(error);
                throw error;
            });
        },
        registerImporter(importer, options) {
            return service.registry.register(importer, options);
        },
        listImporters() {
            return service.registry.list().map(({ id, label }) => ({ id, label }));
        },
        canImport() {
            return !service.readOnly;
        }
    });
}

/** Install window.CPWhiteboard and the message bridge. Returns an uninstall function. */
export function installExternalBridge(win, service, hooks = {}) {
    const api = createPublicApi(service, hooks);
    Object.defineProperty(win, 'CPWhiteboard', { value: api, configurable: true, enumerable: false, writable: false });
    const handler = createBridgeHandler({ win, importFn: api.import });
    win.addEventListener('message', handler);
    try {
        const origin = win.location?.origin && win.location.origin !== 'null' ? win.location.origin : '*';
        win.postMessage({ source: BRIDGE_OUT, type: 'ready', version: API_VERSION }, origin);
    } catch { /* ignore */ }
    return () => {
        win.removeEventListener('message', handler);
        if (win.CPWhiteboard === api) delete win.CPWhiteboard;
    };
}
