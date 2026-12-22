// Self-hosted bundle of the same Yjs/lib0 versions the Worker uses (Docs/main.md explains how to rebuild it).
import * as Y from '../vendor/yjs.js';
import { Serializer } from '../core/Serializer.js?v=2';
import { validateWhiteboardElement } from '../core/WhiteboardElementValidation.js?v=2';
import { validateTreeElementSource } from '../core/TreeSourceValidation.js';
import { Presence } from './Presence.js';
import { MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM } from '../canvas/Camera.js';

const MAX_ELEMENTS = 10000;
const MAX_BOARD_BYTES = 25 * 1024 * 1024;
const MAX_ELEMENT_BYTES = 4 * 1024 * 1024;
const MAX_UPDATE_BATCH_BYTES = 2 * 1024 * 1024;
const MAX_UPDATE_BATCH_ELEMENTS = 50;
const ARRAY_VALUE_PREFIX = '\u0000cpwb-array-v1:';
const SYNC_STEP1 = 0;
const SYNC_STEP2 = 1;
const SYNC_UPDATE = 2;
const MAX_UNDO_STACK_ITEMS = 200;
const UNDO_CAPTURE_TIMEOUT_MS = 500;
const MAX_PROTOCOL_FAILURES = 3;
// The server answers 'ping' without waking the room. A socket that stays silent is dead even if the
// browser still reports it as open (sleep, Wi-Fi change), so it is dropped and reopened.
const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;
// Large opaque strings (image data URLs) are replaced as a whole, never merged character by character.
const ATOMIC_TEXT_KEYS = new Set(['src']);
const SAVE_PENDING_DELAY_MS = 250;
const REJECTED_CLOSE_REASON = /update was rejected/i;

function isValidCamera(value) {
    return Boolean(value) && [value.x, value.y, value.zoom].every(Number.isFinite) &&
        Math.abs(value.x) <= 100_000_000 && Math.abs(value.y) <= 100_000_000 &&
        value.zoom >= MIN_CAMERA_ZOOM && value.zoom <= MAX_CAMERA_ZOOM;
}

function toShared(value, key = '') {
    if (typeof value === 'string') {
        if (ATOMIC_TEXT_KEYS.has(key)) return value;
        const text = new Y.Text();
        if (value) text.insert(0, value);
        return text;
    }
    // Fixed-index arrays (matrix cells, graph edges, stack items) are atomic
    // fields: Y.Array sequence merges can insert items and corrupt dimensions
    // when two people edit separate indexes at the same time.
    if (Array.isArray(value)) return ARRAY_VALUE_PREFIX + JSON.stringify(value);
    if (value && typeof value === 'object') {
        const map = new Y.Map();
        for (const [key, child] of Object.entries(value)) map.set(key, toShared(child, key));
        return map;
    }
    return value;
}

function toPlain(value) {
    if (value instanceof Y.Text) return value.toString();
    if (value instanceof Y.Array) return value.toArray().map(toPlain);
    if (value instanceof Y.Map) return Object.fromEntries([...value.entries()].map(([key, child]) => [key, toPlain(child)]));
    if (Array.isArray(value)) return value.map(toPlain);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, toPlain(child)]));
    if (typeof value === 'string' && value.startsWith(ARRAY_VALUE_PREFIX)) {
        let parsed;
        try { parsed = JSON.parse(value.slice(ARRAY_VALUE_PREFIX.length)); }
        catch { throw new Error('同步資料格式無效。'); }
        if (!Array.isArray(parsed)) throw new Error('同步資料格式無效。');
        return parsed;
    }
    return value;
}

function valueType(value) {
    if (typeof value === 'string') return 'text';
    if (Array.isArray(value)) return 'array';
    if (value && typeof value === 'object') return 'map';
    return 'scalar';
}

function sameJson(a, b) {
    try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

function updateText(shared, value) {
    const oldValue = shared.toString();
    if (oldValue === value) return;
    let prefix = 0;
    const maxPrefix = Math.min(oldValue.length, value.length);
    while (prefix < maxPrefix && oldValue[prefix] === value[prefix]) prefix++;
    let suffix = 0;
    while (suffix < oldValue.length - prefix && suffix < value.length - prefix &&
        oldValue[oldValue.length - 1 - suffix] === value[value.length - 1 - suffix]) suffix++;
    const removeCount = oldValue.length - prefix - suffix;
    const insertValue = value.slice(prefix, value.length - suffix);
    if (removeCount) shared.delete(prefix, removeCount);
    if (insertValue) shared.insert(prefix, insertValue);
}

function reconcile(shared, value) {
    const kind = valueType(value);
    if (kind === 'text' && shared instanceof Y.Text) {
        updateText(shared, value);
        return shared;
    }
    if (kind === 'map' && shared instanceof Y.Map) {
        const desired = new Set(Object.keys(value));
        for (const key of [...shared.keys()]) if (!desired.has(key)) shared.delete(key);
        for (const [key, child] of Object.entries(value)) {
            if (!shared.has(key)) shared.set(key, toShared(child, key));
            else {
                const current = shared.get(key);
                if (valueType(child) === 'scalar' || valueType(child) !== sharedType(current)) {
                    if (!sameJson(toPlain(current), child)) shared.set(key, toShared(child, key));
                } else {
                    const reconciled = reconcile(current, child);
                    if (reconciled !== current) shared.set(key, reconciled);
                }
            }
        }
        return shared;
    }
    if (kind === 'array' && shared instanceof Y.Array) {
        const current = shared.toArray();
        let prefix = 0;
        while (prefix < current.length && prefix < value.length && sameJson(toPlain(current[prefix]), value[prefix])) prefix++;
        let suffix = 0;
        while (suffix < current.length - prefix && suffix < value.length - prefix &&
            sameJson(toPlain(current[current.length - 1 - suffix]), value[value.length - 1 - suffix])) suffix++;
        const removeCount = current.length - prefix - suffix;
        if (removeCount) shared.delete(prefix, removeCount);
        const insertItems = value.slice(prefix, value.length - suffix);
        if (insertItems.length) shared.insert(prefix, insertItems.map(toShared));
        return shared;
    }
    if (sameJson(toPlain(shared), value)) return shared;
    return toShared(value);
}

function sharedType(value) {
    if (value instanceof Y.Text) return 'text';
    if (value instanceof Y.Array) return 'array';
    if (value instanceof Y.Map) return 'map';
    if (typeof value === 'string' && value.startsWith(ARRAY_VALUE_PREFIX)) return 'array';
    return 'scalar';
}

export class BoardCollaboration {
    constructor(app, { apiBaseUrl, board, ticket, seedData = null, preferredCamera = null,
        pendingUpdates = null, unsentRecords = [], userName = '' }) {
        this.app = app;
        this.apiBaseUrl = apiBaseUrl.replace(/\/+$/, '');
        this.board = board;
        this.role = board.role;
        this.ticket = ticket;
        this.seedData = seedData;
        this.preferredCamera = preferredCamera;
        this.doc = new Y.Doc();
        this.elementsMap = this.doc.getMap('elements');
        this.metaMap = this.doc.getMap('meta');
        this.remoteOrigin = { type: 'remote' };
        this.localOrigin = { type: 'local' };
        this.restoredOrigin = { type: 'restored' };
        this.initialOrigin = { type: 'initial' };
        this.undoManager = new Y.UndoManager(this.elementsMap, {
            trackedOrigins: new Set([this.localOrigin]),
            captureTimeout: UNDO_CAPTURE_TIMEOUT_MS
        });
        // Y.UndoManager has no size cap of its own; drop the oldest entries so a
        // long editing session cannot grow the undo history without bound.
        this.undoManager.on('stack-item-added', () => {
            const stack = this.undoManager.undoStack;
            if (stack.length > MAX_UNDO_STACK_ITEMS) stack.splice(0, stack.length - MAX_UNDO_STACK_ITEMS);
        });
        this.socket = null;
        this.synced = false;
        this.cameraApplied = false;
        this.isApplyingRemote = false;
        this.pendingAcks = 0;
        this.protocolFailures = 0;
        this.closeReason = null;
        // Until the first synchronization the shared document is not known, so edits wait outside it.
        this.everSynced = false;
        this.localDirty = false;
        // Edits the server has not confirmed are also kept on this device (see PendingUpdates.js).
        this.pendingUpdates = pendingUpdates;
        this.unsentRecords = unsentRecords;    // from earlier sessions; applied after the first synchronization
        this.confirmedVector = null;           // state vector of what the server has stored
        this.hasUnconfirmed = false;
        this.pendingStored = false;            // everything unconfirmed is on disk
        this.changeCount = 0;
        this.savePendingTimer = null;
        this.presence = typeof document === 'undefined' || !document.body?.append ? null : new Presence(app, {
            canSend: board.role !== 'viewer', name: userName, send: value => this._sendPresence(value)
        });
        this.startNewUndoStep = false;
        this.syncedElements = new Map();       // id -> { json, bytes } of what the shared document holds
        this.unrenderableIds = new Set();      // shared elements this version could not display
        this.pingTimer = null;
        this.pongTimer = null;
        this.flushWaiters = new Set();
        this.status = 'connecting';
        this._onElementsChanged = this._onElementsChanged.bind(this);
        this.elementsMap.observeDeep(this._onElementsChanged);
        this.doc.on('update', (update, origin) => {
            if (origin === this.remoteOrigin) return;
            this._markUnconfirmed();
            // While reconnecting, the handshake delivers everything the server is missing in one piece.
            if (!this.synced || this.socket?.readyState !== WebSocket.OPEN) return;
            const encoder = Y.createEncoder();
            Y.writeVarUint(encoder, 0);
            Y.writeVarUint(encoder, SYNC_UPDATE);
            Y.writeVarUint8Array(encoder, update);
            // The server acks every client message that changes its document.
            this.pendingAcks++;
            try { this.socket.send(Y.toUint8Array(encoder)); } catch {
                this.pendingAcks = Math.max(0, this.pendingAcks - 1);
                this.status = 'disconnected';
                this.app.cloudBoards?.renderStatus();
                this._settleFlushWaiters(false);
                return;
            }
            this.status = 'saving';
            this.app.cloudBoards?.renderStatus();
            this.app.cloudBoards?.updateUndoControls();
        });
        this._connect();
    }

    _connect() {
        const socketUrl = new URL(`${this.apiBaseUrl}/api/boards/${this.board.id}/connect`);
        socketUrl.protocol = socketUrl.protocol === 'https:' ? 'wss:' : 'ws:';
        socketUrl.searchParams.set('ticket', this.ticket);
        const socket = new WebSocket(socketUrl);
        socket.binaryType = 'arraybuffer';
        this.socket = socket;
        socket.addEventListener('open', () => {
            if (this.socket !== socket) return;
            this.status = 'connected';
            const encoder = Y.createEncoder();
            Y.writeVarUint(encoder, 0);
            Y.writeVarUint(encoder, SYNC_STEP1);
            Y.writeVarUint8Array(encoder, Y.encodeStateVector(this.doc));
            socket.send(Y.toUint8Array(encoder));
            this._startKeepAlive(socket);
            this.app.cloudBoards?.renderStatus();
        });
        socket.addEventListener('message', event => {
            if (this.socket !== socket) return;
            clearTimeout(this.pongTimer);
            this.pongTimer = null;
            if (event.data !== 'pong') this._onMessage(event.data);
        });
        socket.addEventListener('error', () => {
            if (this.socket !== socket) return;
            this.status = 'error';
            this.app.cloudBoards?.renderStatus();
        });
        socket.addEventListener('close', event => {
            if (this.socket !== socket) return;
            this._stopKeepAlive();
            // 4001 means either the server rejected our update or our access
            // changed; closeReason lets the UI tell them apart.
            if (event.code === 4001) {
                this.closeReason = REJECTED_CLOSE_REASON.test(String(event.reason || '')) ? 'rejected' : 'revoked';
                this.status = 'revoked';
            } else {
                this.closeReason = event.code === 1003 ? 'protocol' : null;
                this.status = 'disconnected';
            }
            if (event.code === 1003) this.protocolFailures++;
            this.pendingAcks = 0;
            this.synced = false;
            this.presence?.clear();
            this._settleFlushWaiters(false);
            this.app.cloudBoards?.renderStatus();
            if (event.code === 4001) this.discardPending();     // kept as a recovery draft by renderStatus()
            // Repeated invalid-data closes (1003) would otherwise reconnect forever.
            const protocolRetriesExhausted = event.code === 1003 && this.protocolFailures >= MAX_PROTOCOL_FAILURES;
            if (protocolRetriesExhausted) {
                this.status = 'error';
                this.app.cloudBoards?.renderStatus('同步資料持續無效，已停止自動重連；請先匯出白板 JSON。');
            } else if (!this._intentionalClose && event.code !== 4001 && event.code !== 1000) {
                this.app.cloudBoards?.reconnect(this);
            }
        });
    }

    _startKeepAlive(socket) {
        this._stopKeepAlive();
        this.pingTimer = setInterval(() => this.checkConnection(socket), PING_INTERVAL_MS);
    }

    _stopKeepAlive() {
        clearInterval(this.pingTimer);
        clearTimeout(this.pongTimer);
        this.pingTimer = null;
        this.pongTimer = null;
    }

    /** Ping the server; without an answer the socket is treated as lost and reopened. */
    checkConnection(socket = this.socket) {
        if (!socket || this.socket !== socket || socket.readyState !== WebSocket.OPEN || this.pongTimer) return;
        try { socket.send('ping'); } catch { /* the timeout below handles it */ }
        this.pongTimer = setTimeout(() => {
            this.pongTimer = null;
            if (this.socket !== socket) return;
            // A dead socket can take minutes to report 'close', so stop listening to it right away.
            this.socket = null;
            this._stopKeepAlive();
            this.pendingAcks = 0;
            this.synced = false;
            this.presence?.clear();
            this.status = 'disconnected';
            this._settleFlushWaiters(false);
            try { socket.close(); } catch { /* already gone */ }
            this.app.cloudBoards?.renderStatus();
            if (!this._intentionalClose) this.app.cloudBoards?.reconnect(this);
        }, PONG_TIMEOUT_MS);
    }

    _sendPresence(value) {
        if (!this.synced || this.socket?.readyState !== WebSocket.OPEN) return;
        const encoder = Y.createEncoder();
        Y.writeVarUint(encoder, 1);
        Y.writeVarUint8Array(encoder, new TextEncoder().encode(JSON.stringify(value)));
        try { this.socket.send(Y.toUint8Array(encoder)); } catch { /* the close event follows */ }
    }

    // ── Unconfirmed edits on this device ─────────────────────────────────

    _markUnconfirmed() {
        this.hasUnconfirmed = true;
        this.pendingStored = false;
        this.changeCount++;
        if (this.pendingUpdates && !this.savePendingTimer) {
            this.savePendingTimer = setTimeout(() => this.savePending(), SAVE_PENDING_DELAY_MS);
        }
    }

    /** The server has stored everything this document contains. */
    _markConfirmed() {
        this.confirmedVector = Y.encodeStateVector(this.doc);
        this.hasUnconfirmed = false;
        this.pendingStored = false;
        clearTimeout(this.savePendingTimer);
        this.savePendingTimer = null;
        const keys = this.unsentRecords.filter(record => record.applied).map(record => record.key);
        this.unsentRecords = this.unsentRecords.filter(record => !record.applied);
        if (this.recordWritten) keys.push(this.pendingUpdates.key);
        this.recordWritten = false;
        if (keys.length) this.pendingUpdates?.remove(keys);
    }

    /** Write the unconfirmed edits to disk. Resolves to true when nothing would be lost by closing the tab. */
    async savePending() {
        clearTimeout(this.savePendingTimer);
        this.savePendingTimer = null;
        if (!this.hasUnconfirmed || this.pendingStored) return true;
        if (!this.pendingUpdates || this.role === 'viewer') return false;
        const version = this.changeCount;
        this.recordWritten = true;
        const update = Y.encodeStateAsUpdate(this.doc, this.confirmedVector || undefined);
        const saved = await this.pendingUpdates.save(update);
        if (!this.hasUnconfirmed) {                     // confirmed while it was being written
            this.pendingUpdates.remove();
            return true;
        }
        if (saved && version === this.changeCount) {
            this.pendingStored = true;
            this.app.cloudBoards?.renderStatus();
        }
        return saved && version === this.changeCount;
    }

    /** Edits of an earlier session that was closed before the server confirmed them. */
    _deliverUnsentRecords() {
        const records = this.unsentRecords.filter(record => !record.applied);
        if (!records.length || this.role === 'viewer') return;
        const before = this.changeCount;
        for (const record of records) {
            record.applied = true;
            try { Y.applyUpdate(this.doc, new Uint8Array(record.update), this.restoredOrigin); }
            catch (error) { console.warn('[Pending updates] unreadable record', error); }
        }
        if (this.changeCount === before) {
            if (!this.hasUnconfirmed) this._markConfirmed();       // everything had already arrived
        } else this.app._toast?.('已補上之前離線時的修改。', 4000);
    }

    /** The next synchronized change starts a new undo step (called once per user command). */
    markUndoBoundary() {
        this.startNewUndoStep = true;
    }

    reconnect(ticket) {
        if (this.socket && this.socket.readyState < WebSocket.CLOSING) {
            this.socket.close(1000, 'Refreshing connection ticket.');
        }
        this.ticket = ticket;
        this.synced = false;
        this.pendingAcks = 0;
        this.closeReason = null;
        this._settleFlushWaiters(false);
        this.status = 'connecting';
        this._connect();
    }

    _onMessage(data) {
        const consume = async bytes => {
            let receivedState = false;
            try {
                const decoder = Y.createDecoder(bytes);
                while (Y.hasContent(decoder)) {
                    const type = Y.readVarUint(decoder);
                    if (type === 0) {
                        const payloadOffset = decoder.pos;
                        const syncDecoder = Y.createDecoder(bytes.subarray(payloadOffset));
                        const subtype = Y.readVarUint(syncDecoder);
                        const payload = Y.readVarUint8Array(syncDecoder);
                        const response = Y.createEncoder();
                        if (subtype === SYNC_STEP1) {
                            this.confirmedVector = payload;
                            const missing = Y.encodeStateAsUpdate(this.doc, payload);
                            Y.writeVarUint(response, 0);
                            Y.writeVarUint(response, SYNC_STEP2);
                            Y.writeVarUint8Array(response, missing);
                            if (this.role !== 'viewer' && missing.byteLength > 2) {
                                // The server acks a SYNC_STEP2 only when it changes
                                // the document; an empty one (<= 2 bytes) is a no-op
                                // and never acked, so count only non-empty ones.
                                this.pendingAcks++;
                                this.status = 'saving';
                                this.app.cloudBoards?.renderStatus();
                            }
                        } else if (subtype === SYNC_STEP2 || subtype === SYNC_UPDATE) {
                            this.isApplyingRemote = true;
                            try { Y.applyUpdate(this.doc, payload, this.remoteOrigin); }
                            finally { this.isApplyingRemote = false; }
                            this._applyCameraIfAvailable();
                        } else {
                            throw new Error('收到未知的同步訊息。');
                        }
                        decoder.pos = payloadOffset + syncDecoder.pos;
                        if (this.role !== 'viewer' && subtype === SYNC_STEP1) {
                            Y.writeVarUint(response, 0);
                            Y.writeVarUint(response, SYNC_STEP1);
                            Y.writeVarUint8Array(response, Y.encodeStateVector(this.doc));
                        }
                        if (Y.length(response) > 1) this.socket?.send(Y.toUint8Array(response));
                        if (subtype === SYNC_STEP2) receivedState = true;
                    } else if (type === 1) {
                        this.presence?.receive(JSON.parse(new TextDecoder().decode(Y.readVarUint8Array(decoder))));
                    } else if (type === 2) {
                        if (this.pendingAcks > 0) this.pendingAcks--;
                        this.status = this.pendingAcks > 0 ? 'saving' : 'saved';
                        if (this.pendingAcks === 0) {
                            this._markConfirmed();
                            this._settleFlushWaiters(true);
                        }
                        this.app.cloudBoards?.renderStatus();
                    } else {
                        this.status = 'error';
                        this.socket?.close(1003, 'Unsupported collaboration message.');
                        this.app.cloudBoards?.renderStatus();
                        return;
                    }
                }
                // Only now has our own state been sent too, so later updates never overtake it.
                if (receivedState) this._markSynced();
            } catch (error) {
                console.error('Invalid whiteboard synchronization data.', error);
                this.status = 'error';
                this.socket?.close(1003, 'Invalid whiteboard data.');
                this.app.cloudBoards?.renderStatus();
            }
        };
        if (data instanceof ArrayBuffer) consume(new Uint8Array(data));
        else if (data instanceof Blob) data.arrayBuffer().then(buffer => consume(new Uint8Array(buffer)));
    }

    _markSynced() {
        if (this.synced) return;
        this.synced = true;
        this.protocolFailures = 0;
        this.everSynced = true;
        this.status = this.pendingAcks > 0 ? 'saving' : 'saved';
        this.app.cloudBoards?.onConnectionSynced?.();
        this.presence?.connected();
        this._deliverUnsentRecords();
        if (this.elementsMap.size === 0 && this.seedData && Array.isArray(this.seedData.elements)) {
            const camera = this.seedData.camera;
            if (isValidCamera(camera) && !this.metaMap.has('camera')) {
                this.doc.transact(() => this.metaMap.set('camera', toShared(this.seedData.camera)), this.initialOrigin);
            }
            if (this._applyLocalData(this.seedData.elements)) this.seedData = null;
        }
        if (this.localDirty) this.syncLocalState();
        this._applyCameraIfAvailable();
        this.app.cloudBoards?.renderStatus();
    }

    _applyCameraIfAvailable() {
        if (this.cameraApplied) return false;
        const sharedCamera = this.metaMap.get('camera');
        let camera = this.preferredCamera;
        this.preferredCamera = null;
        if (!isValidCamera(camera)) {
            if (!sharedCamera) return false;
            camera = toPlain(sharedCamera);
            if (!isValidCamera(camera)) throw new Error('白板視角資料無效。');
        }
        this.app.camera.x = camera.x;
        this.app.camera.y = camera.y;
        this.app.camera.zoom = camera.zoom;
        this.app._updateZoomDisplay();
        this.app.renderer.markDirty();
        this.cameraApplied = true;
        return true;
    }

    syncLocalState() {
        if (this.role === 'viewer') return false;
        if (!this.everSynced) {
            this.localDirty = true;
            return false;
        }
        try {
            const synchronized = this._syncLocalState();
            if (synchronized) this.localDirty = false;
            return synchronized;
        } catch (error) {
            this.status = 'error';
            this.app.cloudBoards?.renderStatus(error.message || '白板同步失敗。請先匯出資料。');
            return false;
        }
    }

    _syncLocalState() {
        const present = new Set();
        const changed = [];
        let unchangedBytes = 0;
        for (const element of this.app.elements) {
            if (element._live) continue;           // freehand stroke or new note still being made
            if (this.app._elementEdit?.element === element) {
                present.add(element.id);           // a preview: sent when the editor is confirmed
                continue;
            }
            const data = element.serialize();
            if (present.has(data.id)) return this._reportInvalid('白板物件 ID 無效或重複。');
            present.add(data.id);
            // Most changes touch one element: skip everything the shared document already holds.
            const json = JSON.stringify(data);
            const known = this.syncedElements.get(data.id);
            if (known?.json === json) unchangedBytes += known.bytes;
            else changed.push({ data, json, bytes: new TextEncoder().encode(json).byteLength });
        }
        if (!this._validateElements(changed.map(item => item.data),
            { totalCount: present.size, baseBytes: unchangedBytes })) return false;

        if (this.startNewUndoStep) {
            this.undoManager.stopCapturing();
            this.startNewUndoStep = false;
        }
        const batches = [];
        let batch = [];
        let batchBytes = 0;
        for (const item of changed) {
            if (batch.length && (batch.length >= MAX_UPDATE_BATCH_ELEMENTS || batchBytes + item.bytes > MAX_UPDATE_BATCH_BYTES)) {
                batches.push(batch);
                batch = [];
                batchBytes = 0;
            }
            batch.push(item.data);
            batchBytes += item.bytes;
        }
        if (batch.length) batches.push(batch);
        for (const part of batches) this._syncElementBatch(part, false, this.localOrigin);
        for (const { data, json, bytes } of changed) this.syncedElements.set(data.id, { json, bytes });

        // An element this version cannot display is missing from the canvas, but the user never deleted it.
        const obsolete = [...this.elementsMap.keys()]
            .filter(id => !present.has(id) && !this.unrenderableIds.has(id));
        for (let index = 0; index < obsolete.length; index += 1000) {
            const ids = obsolete.slice(index, index + 1000);
            this.doc.transact(() => ids.forEach(id => this.elementsMap.delete(id)), this.localOrigin);
        }
        for (const id of obsolete) this.syncedElements.delete(id);
        this.app.cloudBoards?.renderStatus();
        return true;
    }

    _reportInvalid(message) {
        this.status = 'error';
        this.app.cloudBoards?.renderStatus(message);
        return false;
    }

    _validateElements(elements, { totalCount = elements.length, baseBytes = 0 } = {}) {
        if (totalCount > MAX_ELEMENTS) return this._reportInvalid('白板元素數量超出雲端上限。請匯出 JSON。');
        const ids = new Set();
        let bytes = baseBytes;
        try {
            for (const data of elements) {
                if (!data || typeof data.id !== 'string' || !data.id || ids.has(data.id)) {
                    throw new Error('白板物件 ID 無效或重複。');
                }
                ids.add(data.id);
                validateWhiteboardElement(data);
                if (data.type === 'tree') validateTreeElementSource(data);
                const size = new TextEncoder().encode(JSON.stringify(data)).byteLength;
                if (size > MAX_ELEMENT_BYTES) throw new Error('單一元素超出雲端大小上限。請匯出 JSON。');
                bytes += size;
            }
        } catch (error) {
            return this._reportInvalid(error.message || '白板資料無法轉換。');
        }
        if (bytes > MAX_BOARD_BYTES) {
            return this._reportInvalid('白板資料超出雲端大小上限。請匯出 JSON。');
        }
        return true;
    }

    _applyLocalData(elements) {
        if (!this._validateElements(elements)) return false;
        let batch = [];
        let batchBytes = 0;
        for (const data of elements) {
            const size = new TextEncoder().encode(JSON.stringify(data)).byteLength;
            if (batch.length && (batch.length >= MAX_UPDATE_BATCH_ELEMENTS || batchBytes + size > MAX_UPDATE_BATCH_BYTES)) {
                this._syncElementBatch(batch, true, this.initialOrigin);
                batch = [];
                batchBytes = 0;
            }
            batch.push(data);
            batchBytes += size;
        }
        if (batch.length) this._syncElementBatch(batch, true, this.initialOrigin);
        this._onElementsChanged([{ path: [], target: this.elementsMap, changes: { keys: new Map(elements.map(item => [item.id, { action: 'add' }])) }, transaction: { origin: this.remoteOrigin } }]);
        return true;
    }

    _syncElementBatch(elements, onlyAddMissing = false, origin = this.localOrigin) {
        this.doc.transact(() => {
            for (const data of elements) {
                const current = this.elementsMap.get(data.id);
                if (!(current instanceof Y.Map)) {
                    this.elementsMap.set(data.id, toShared(data));
                } else if (!onlyAddMissing) {
                    reconcile(current, data);
                }
            }
        }, origin);
    }

    _onElementsChanged(events) {
        const changedIds = new Set();
        const remoteChangedIds = new Set();
        const contentChangedIds = new Set();
        for (const event of events) {
            // Local edits already originate from the app state; re-applying them
            // would only re-deserialize the elements the user is editing.
            // Undo/redo (origin: the UndoManager) and remote/initial changes still apply.
            if (event.transaction?.origin === this.localOrigin) continue;
            const targetIds = event.path?.length
                ? [String(event.path[0])]
                : [...(event.changes?.keys?.keys?.() || [])].map(String);
            // Adding or deleting anything renumbers the stacking order of its neighbours.
            const onlyOrder = event.path?.length === 1 && event.changes?.keys?.size === 1 && event.changes.keys.has('zIndex');
            for (const id of targetIds) {
                changedIds.add(id);
                if (!onlyOrder) contentChangedIds.add(id);
                if (event.transaction?.origin === this.remoteOrigin) remoteChangedIds.add(id);
            }
        }
        if (!changedIds.size) return;

        for (const id of changedIds) {
            this.syncedElements.delete(id);
            this.unrenderableIds.delete(id);
            const shared = this.elementsMap.get(id);
            let currentIndex = this.app.elements.findIndex(element => element.id === id);
            if (!shared) {
                if (currentIndex >= 0) {
                    const current = this.app.elements[currentIndex];
                    if (remoteChangedIds.has(id)) {
                        this._cancelTransformForElement(current);
                        this.app._dismissPendingDialogsForElement?.(current);
                        this.app._cancelInlineEditForElement?.(current);
                    }
                    if (this.app._textEditing === current) this.app._finishTextEditing(true);
                    currentIndex = this.app.elements.indexOf(current);
                    if (currentIndex >= 0) this.app.elements.splice(currentIndex, 1);
                    this.app.selectionManager.selectedElements = this.app.selectionManager.selectedElements
                        .filter(element => element.id !== id);
                }
                continue;
            }
            if (currentIndex >= 0 && !contentChangedIds.has(id)) {
                // Must not interrupt someone who is dragging or editing this element.
                const zIndex = shared.get('zIndex');
                if (Number.isFinite(zIndex)) this.app.elements[currentIndex].zIndex = zIndex;
                continue;
            }
            // One malformed shared element must not abort the whole update.
            let incoming;
            try {
                const data = toPlain(shared);
                const scratch = {
                    elements: [], camera: { x: 0, y: 0, zoom: 1 },
                    history: { clear() {} }, selectionManager: { clear() {} }, renderer: { markDirty() {} }
                };
                Serializer.loadJSONData(scratch, { elements: [data] }, {
                    preserveExternalConnections: true
                });
                incoming = scratch.elements[0];
            } catch (error) {
                console.warn(`Skipping invalid shared whiteboard element "${id}".`, error);
                this.unrenderableIds.add(id);
                continue;
            }
            if (!incoming) continue;
            if (currentIndex >= 0 && this.app.elements[currentIndex].type === incoming.type) {
                const current = this.app.elements[currentIndex];
                if (remoteChangedIds.has(id)) {
                    this._cancelTransformForElement(current);
                    if (this.app._mergeRemoteIntoEditor?.(current, incoming)) continue;
                    this.app._dismissPendingDialogsForElement?.(current);
                    this.app._cancelInlineEditForElement?.(current);
                    if (this.app._textEditing === current) this.app._finishTextEditing(true, true);
                }
                current.deserialize(incoming.serialize());
            } else {
                if (currentIndex >= 0) {
                    const current = this.app.elements[currentIndex];
                    if (remoteChangedIds.has(id)) {
                        this._cancelTransformForElement(current);
                        this.app._dismissPendingDialogsForElement?.(current);
                        this.app._cancelInlineEditForElement?.(current);
                    }
                    if (this.app._textEditing === current) this.app._finishTextEditing(true);
                    currentIndex = this.app.elements.indexOf(current);
                    if (currentIndex >= 0) this.app.elements.splice(currentIndex, 1);
                    this.app.selectionManager.selectedElements = this.app.selectionManager.selectedElements
                        .filter(element => element.id !== id);
                }
                this.app.elements.push(incoming);
            }
        }
        this.app.selectionManager.selectedElements = this.app.selectionManager.selectedElements
            .filter(element => !element.locked && this.app.elements.includes(element));
        this.app.elements.sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
        this.app.layerManager._reindex();
        this.app.propertyPanel.update();
        this.app.layerPanel.update();
        this.app._updateEmptyHint?.();
        this.app.renderer.invalidateLiveCache?.();     // show remote changes during a local stroke or drag
        this.app.renderer.markDirty();
        this.app._autosave();
        this.app.cloudBoards?.updateUndoControls();
    }

    _cancelTransformForElement(element) {
        const transform = this.app.transform;
        if (!transform?.mode) return;
        const affectsElement = transform.targetElement === element ||
            transform.startPositions?.some(position => position.el === element);
        if (affectsElement) {
            // Restore the pre-gesture state before applying the remote snapshot.
            // The remote update then becomes authoritative instead of a later
            // pointermove writing stale local coordinates back to the document.
            this.app._cancelPointerInteraction?.(this.app._activePointerId ?? null);
        }
    }

    undo() {
        if (this.role === 'viewer') return;
        if (this.app.cloudBoards &&
            !this.app.cloudBoards._flushPendingLocalChange(this)) return;
        this.undoManager.undo();
        this.app.cloudBoards?.updateUndoControls();
    }

    redo() {
        if (this.role === 'viewer') return;
        if (this.app.cloudBoards &&
            !this.app.cloudBoards._flushPendingLocalChange(this)) return;
        this.undoManager.redo();
        this.app.cloudBoards?.updateUndoControls();
    }

    async flush(timeoutMs = 12000) {
        if (this.role === 'viewer') return true;
        if (this.socket?.readyState !== WebSocket.OPEN || !this.synced) return false;
        if (!this.syncLocalState()) return false;
        if (this.socket?.readyState !== WebSocket.OPEN) return false;
        if (this.pendingAcks === 0) return true;
        return new Promise(resolve => {
            const waiter = {
                resolve,
                timer: setTimeout(() => {
                    this.flushWaiters.delete(waiter);
                    resolve(false);
                }, timeoutMs)
            };
            this.flushWaiters.add(waiter);
        });
    }

    _settleFlushWaiters(result) {
        for (const waiter of this.flushWaiters) {
            clearTimeout(waiter.timer);
            waiter.resolve(result);
        }
        this.flushWaiters.clear();
    }

    /** Never send these edits again: the server refused them or access is gone. */
    discardPending() {
        this.hasUnconfirmed = false;
        clearTimeout(this.savePendingTimer);
        this.savePendingTimer = null;
        const keys = this.unsentRecords.map(record => record.key);
        this.unsentRecords = [];
        this.pendingUpdates?.remove([...keys, this.pendingUpdates.key]);
    }

    disconnect() {
        this._intentionalClose = true;
        clearTimeout(this.savePendingTimer);
        this.presence?.destroy();
        this._stopKeepAlive();
        this.pendingAcks = 0;
        this._settleFlushWaiters(false);
        this.elementsMap.unobserveDeep(this._onElementsChanged);
        this.undoManager.destroy();
        this.doc.destroy();
        if (this.socket && this.socket.readyState < WebSocket.CLOSING) this.socket.close(1000, 'Board changed.');
        this.socket = null;
    }
}
