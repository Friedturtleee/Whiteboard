// Self-hosted bundle of the same Yjs/lib0 versions the Worker uses (Docs/main.md explains how to rebuild it).
import * as Y from '../vendor/yjs.js';
import { buildElement } from '../core/Serializer.js';
import { elementsInPaintOrder, sortByPosition, stackingPositions } from '../core/ElementOrder.js';
import { decodeValue, encodeValue, joinElement, mergesLetters, splitElement } from '../core/SharedElement.js';
import { validateWhiteboardElement } from '../core/WhiteboardElementValidation.js';
import { validateTreeElementSource } from '../core/TreeSourceValidation.js';
import { Presence } from './Presence.js';
import { MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM } from '../canvas/Camera.js';

const MAX_ELEMENTS = 10000;
const MAX_BOARD_BYTES = 25 * 1024 * 1024;
const MAX_ELEMENT_BYTES = 4 * 1024 * 1024;
// The server refuses messages above 5 MB.
const MAX_UPDATE_BATCH_BYTES = 2 * 1024 * 1024;
const MAX_UPDATE_BATCH_ELEMENTS = 1000;
const SYNC_STEP1 = 0;
const SYNC_STEP2 = 1;
const SYNC_UPDATE = 2;
const MAX_UNDO_STACK_ITEMS = 200;
const UNDO_CAPTURE_TIMEOUT_MS = 500;
// The server closes with these codes when it cannot use a message; sending it again would not help.
const PROTOCOL_CLOSE_CODES = [1003, 1009];
const MAX_PROTOCOL_FAILURES = 3;
// The server answers 'ping' without waking the room. A socket that stays silent is dead even if the
// browser still reports it as open (sleep, Wi-Fi change), so it is dropped and reopened.
const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;
const SAVE_PENDING_DELAY_MS = 250;
const REJECTED_CLOSE_REASON = /update was rejected/i;

function isValidCamera(value) {
    return Boolean(value) && [value.x, value.y, value.zoom].every(Number.isFinite) &&
        Math.abs(value.x) <= 100_000_000 && Math.abs(value.y) <= 100_000_000 &&
        value.zoom >= MIN_CAMERA_ZOOM && value.zoom <= MAX_CAMERA_ZOOM;
}

const byteLength = text => new TextEncoder().encode(text).byteLength;

/** Whether cutting `text` at `index` would separate the two halves of an emoji or a rare character. */
function splitsCharacter(text, index) {
    return /[\uD800-\uDBFF]/.test(text.charAt(index - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(index));
}

function updateText(shared, value) {
    const oldValue = shared.toString();
    if (oldValue === value) return;
    let prefix = 0;
    const maxPrefix = Math.min(oldValue.length, value.length);
    while (prefix < maxPrefix && oldValue[prefix] === value[prefix]) prefix++;
    if (splitsCharacter(oldValue, prefix) || splitsCharacter(value, prefix)) prefix--;
    let suffix = 0;
    while (suffix < oldValue.length - prefix && suffix < value.length - prefix &&
        oldValue[oldValue.length - 1 - suffix] === value[value.length - 1 - suffix]) suffix++;
    if (splitsCharacter(oldValue, oldValue.length - suffix) || splitsCharacter(value, value.length - suffix)) suffix--;
    const removeCount = oldValue.length - prefix - suffix;
    const insertValue = value.slice(prefix, value.length - suffix);
    if (removeCount) shared.delete(prefix, removeCount);
    if (insertValue) shared.insert(prefix, insertValue);
}

/** Set the keys that differ; see js/core/SharedElement.js. */
function writeElement(shared, data) {
    const fields = splitElement(data);
    for (const [key, value] of [...shared.entries()]) if (!(key in fields) && value !== null) shared.set(key, null);
    for (const [key, value] of Object.entries(fields)) {
        const current = shared.get(key);
        if (!mergesLetters(key, value)) {
            const encoded = encodeValue(value);
            if (current !== encoded) shared.set(key, encoded);
        } else if (current instanceof Y.Text) updateText(current, value);
        else shared.set(key, new Y.Text(value));
    }
}

/** Earlier versions stored objects as nested maps. */
function toPlain(value) {
    if (value instanceof Y.Text) return value.toString();
    if (value instanceof Y.Map) return Object.fromEntries([...value.entries()].map(([key, child]) => [key, toPlain(child)]));
    return value instanceof Y.Array ? value.toArray().map(toPlain) : decodeValue(value);
}

const readElement = shared => joinElement(toPlain(shared));

/** Groups of `items` that each fit into one update. */
function toBatches(items, maxItems = MAX_UPDATE_BATCH_ELEMENTS) {
    const batches = [];
    let bytes = 0;
    for (const item of items) {
        const batch = batches[batches.length - 1];
        if (batch && batch.length < maxItems && bytes + item.bytes <= MAX_UPDATE_BATCH_BYTES) {
            batch.push(item);
            bytes += item.bytes;
        } else {
            batches.push([item]);
            bytes = item.bytes;
        }
    }
    return batches;
}

/** The same updates in as few messages as possible: hours of work offline are thousands of small ones. */
const packUpdates = updates => toBatches(updates.map(update => ({ update, bytes: update.byteLength })), Infinity)
    .map(batch => (batch.length > 1 ? Y.mergeUpdates(batch.map(item => item.update)) : batch[0].update));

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
            captureTimeout: UNDO_CAPTURE_TIMEOUT_MS,
            // Undo removes the value that was set and puts back the one before, but not when someone else set the same
            // key at that moment. The element would then be left without a position or content, so the value stays.
            deleteFilter: ({ parent, parentSub, origin }) => parentSub === null || parent === this.elementsMap || origin === null
        });
        // Y.UndoManager has no size cap of its own; drop the oldest entries so a
        // long editing session cannot grow the undo history without bound.
        this.undoManager.on('stack-item-added', ({ stackItem }) => {
            if (this.undoStep) stackItem.meta.set('step', this.undoStep);
            const stack = this.undoManager.undoStack;
            if (stack.length > MAX_UNDO_STACK_ITEMS) stack.splice(0, stack.length - MAX_UNDO_STACK_ITEMS);
        });
        this.undoStep = null;                  // what the entries of one command have in common (see _commit)
        this.socket = null;
        this.synced = false;
        this.cameraApplied = false;
        this.isApplyingRemote = false;
        this.outbox = [];                      // updates made here that the server has not confirmed, oldest first
        this.pendingAcks = 0;                  // how many of them have been sent
        this.protocolFailures = 0;
        this.closeReason = null;
        // Until the first synchronization the shared document is not known, so edits wait outside it.
        this.everSynced = false;
        this.localDirty = false;               // something on screen is not in the shared document
        this.syncError = '';                   // why the cloud does not take what is on screen
        // Edits the server has not confirmed are also kept on this device (see PendingUpdates.js).
        this.pendingUpdates = pendingUpdates;
        this.unsentRecords = unsentRecords;    // from earlier sessions; applied after the first synchronization
        this.pendingStored = false;            // everything unconfirmed is on disk
        this.changeCount = 0;
        this.savePendingTimer = null;
        this.presence = typeof document === 'undefined' || !document.body?.append ? null : new Presence(app, {
            canSend: board.role !== 'viewer', name: userName, send: value => this._sendPresence(value)
        });
        this.startNewUndoStep = false;
        this.syncedElements = new Map();       // id -> { json, bytes } of what the shared document holds
        this.unrenderableIds = new Set();      // shared elements this version could not display
        this.deletedElements = new Map();      // like syncedElements, for undo (see _rememberDeleted)
        this.deletedBytes = 0;
        this.heldUpdates = null;               // collects updates that must reach the server as one
        this.pingTimer = null;
        this.pongTimer = null;
        this.flushWaiters = new Set();
        this.status = 'connecting';
        this._onElementsChanged = this._onElementsChanged.bind(this);
        this.elementsMap.observeDeep(this._onElementsChanged);
        this.doc.on('update', (update, origin) => {
            if (origin === this.remoteOrigin) return;
            if (this.heldUpdates) this.heldUpdates.push(update);
            else this._publish(update);
        });
        this._connect();
    }

    _publish(update) {
        this._markUnconfirmed(update);
        // While reconnecting, updates wait in the outbox for the handshake.
        if (!this.synced || this.socket?.readyState !== WebSocket.OPEN) return;
        try { this._sendUpdates([update]); } catch {
            this.pendingAcks = Math.max(0, this.pendingAcks - 1);
            this.status = 'disconnected';
            this.app.cloudBoards?.renderStatus();
            this._settleFlushWaiters(false);
            return;
        }
        this.status = 'saving';
        this.app.cloudBoards?.renderStatus();
        this.app.cloudBoards?.updateUndoControls();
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
                this.closeReason = PROTOCOL_CLOSE_CODES.includes(event.code) ? 'protocol' : null;
                this.status = 'disconnected';
            }
            if (this.closeReason === 'protocol') this.protocolFailures++;
            this.pendingAcks = 0;
            this.synced = false;
            this.presence?.clear();
            this._settleFlushWaiters(false);
            this.app.cloudBoards?.renderStatus();
            if (event.code === 4001) this.discardPending();     // kept as a recovery draft by renderStatus()
            // It would otherwise reconnect and send the same message forever.
            const protocolRetriesExhausted = this.closeReason === 'protocol' && this.protocolFailures >= MAX_PROTOCOL_FAILURES;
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
        const queued = socket.bufferedAmount;          // without the ping itself, which even a dead line seems to take
        try { socket.send('ping'); } catch { /* the timeout below handles it */ }
        this.pongTimer = setTimeout(() => {
            this.pongTimer = null;
            if (this.socket !== socket) return;
            // On a slow line the ping waits behind an image that is still being sent.
            if (socket.bufferedAmount < queued) {
                this.checkConnection(socket);
                return;
            }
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

    _sendUpdates(updates) {
        for (const update of updates) {
            const encoder = Y.createEncoder();
            Y.writeVarUint(encoder, 0);
            Y.writeVarUint(encoder, SYNC_UPDATE);
            Y.writeVarUint8Array(encoder, update);
            // The server acks every one of them, in this order.
            this.pendingAcks++;
            this.socket.send(Y.toUint8Array(encoder));
        }
    }

    /** After a reconnect: what the server is missing, in one piece unless that is too large for a message. */
    _sendOutbox(serverVector) {
        if (!this.outbox.length || this.role === 'viewer') return;
        const missing = Y.encodeStateAsUpdate(this.doc, serverVector);
        this.outbox = missing.byteLength <= MAX_UPDATE_BATCH_BYTES ? [missing] : packUpdates(this.outbox);
        this.status = 'saving';
        this.app.cloudBoards?.renderStatus();
        this._sendUpdates(this.outbox);
    }

    _sendPresence(value) {
        if (!this.synced || this.socket?.readyState !== WebSocket.OPEN) return;
        const encoder = Y.createEncoder();
        Y.writeVarUint(encoder, 1);
        Y.writeVarUint8Array(encoder, new TextEncoder().encode(JSON.stringify(value)));
        try { this.socket.send(Y.toUint8Array(encoder)); } catch { /* the close event follows */ }
    }

    // ── Unconfirmed edits on this device ─────────────────────────────────

    get hasUnconfirmed() { return this.outbox.length > 0; }

    _markUnconfirmed(update) {
        this.outbox.push(update);
        this.pendingStored = false;
        this.changeCount++;
        if (this.pendingUpdates && !this.savePendingTimer) {
            this.savePendingTimer = setTimeout(() => this.savePending(), SAVE_PENDING_DELAY_MS);
        }
    }

    /** The server has stored everything this document contains. */
    _markConfirmed() {
        this.protocolFailures = 0;
        this.pendingStored = false;
        clearTimeout(this.savePendingTimer);
        this.savePendingTimer = null;
        const keys = this.unsentRecords.filter(record => record.applied).map(record => record.key);
        this.unsentRecords = this.unsentRecords.filter(record => !record.applied);
        if (this.recordWritten) keys.push(this.pendingUpdates.key);
        this.recordWritten = false;
        if (keys.length) this.pendingUpdates?.remove(keys);
    }

    /** Keys of the records whose edits are on screen now. */
    get recordsOnScreen() {
        return [this.pendingUpdates?.key, ...this.unsentRecords.filter(record => record.applied).map(record => record.key)];
    }

    /** Write the unconfirmed edits to disk. Resolves to true when nothing would be lost by closing the tab. */
    async savePending() {
        clearTimeout(this.savePendingTimer);
        this.savePendingTimer = null;
        if (!this.hasUnconfirmed || this.pendingStored) return true;
        if (!this.pendingUpdates || this.role === 'viewer') return false;
        const version = this.changeCount;
        this.recordWritten = true;
        const updates = packUpdates(this.outbox);
        if (!this.pendingAcks) this.outbox = updates;       // those already sent are confirmed one by one
        const saved = await this.pendingUpdates.save(updates);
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
            // Earlier versions stored a single update instead of a list.
            try { for (const update of [].concat(record.update)) Y.applyUpdate(this.doc, update, this.restoredOrigin); }
            catch (error) {
                record.applied = false;                // stays on this device
                console.warn('[Pending updates] unreadable record', error);
            }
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
                        if (subtype === SYNC_STEP1) {
                            this._sendOutbox(payload);
                        } else if (subtype === SYNC_STEP2 || subtype === SYNC_UPDATE) {
                            this.app.cloudBoards?.flushBeforeRemoteChange?.(this);
                            this.isApplyingRemote = true;
                            try { Y.applyUpdate(this.doc, payload, this.remoteOrigin); }
                            finally { this.isApplyingRemote = false; }
                            this._applyCameraIfAvailable();
                        } else {
                            throw new Error('收到未知的同步訊息。');
                        }
                        decoder.pos = payloadOffset + syncDecoder.pos;
                        if (subtype === SYNC_STEP2) receivedState = true;
                    } else if (type === 1) {
                        this.presence?.receive(JSON.parse(new TextDecoder().decode(Y.readVarUint8Array(decoder))));
                    } else if (type === 2) {
                        if (this.pendingAcks > 0) {
                            this.pendingAcks--;
                            this.outbox.shift();
                        }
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
        if (!this.hasUnconfirmed) this.protocolFailures = 0;
        this.everSynced = true;
        this.status = this.pendingAcks > 0 ? 'saving' : 'saved';
        this.app.cloudBoards?.onConnectionSynced?.();
        this.presence?.connected();
        this._deliverUnsentRecords();
        if (this.elementsMap.size === 0 && this.seedData && Array.isArray(this.seedData.elements)) {
            const camera = this.seedData.camera;
            if (isValidCamera(camera) && !this.metaMap.has('camera')) {
                const { x, y, zoom } = camera;
                this.doc.transact(() => this.metaMap.set('camera', new Y.Map(Object.entries({ x, y, zoom }))), this.initialOrigin);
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
            camera = sharedCamera.toJSON();
            if (!isValidCamera(camera)) throw new Error('白板視角資料無效。');
        }
        this.app._cancelCameraAnimation?.({ save: false });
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
            this.localDirty = this.app.elements.length > 0;
            return false;
        }
        let synchronized = false;
        try {
            synchronized = this._syncLocalState();
        } catch (error) {
            this._reportInvalid(error.message || '白板同步失敗。請先匯出資料。');
        }
        this.localDirty = !synchronized;
        return synchronized;
    }

    _syncLocalState() {
        const present = new Set();
        const changed = [];
        let unchangedBytes = 0;
        // Without the freehand stroke or new note that is still being made.
        const elements = elementsInPaintOrder(this.app.elements).filter(element => !element._live);
        const positions = stackingPositions(elements.map(element => element.id), this._sharedPositions());
        for (const element of elements) {
            if (this.app._elementEdit?.element === element || this.app._textEditing === element ||
                (element.type === 'tree' && this.app._inlineEdit?.element === element)) {
                present.add(element.id);           // a preview: sent when the editor is closed
                continue;
            }
            const data = element.serialize();
            data.zIndex = positions.get(element.id);
            if (present.has(data.id)) return this._reportInvalid('白板物件 ID 無效或重複。');
            present.add(data.id);
            // Most changes touch one element: skip everything the shared document already holds.
            const json = JSON.stringify(data);
            const known = this.syncedElements.get(data.id);
            if (known?.json === json) unchangedBytes += known.bytes;
            else changed.push({ data, json, bytes: byteLength(json) });
        }
        if (!this._validateElements(changed.map(item => item.data),
            { totalCount: present.size, baseBytes: unchangedBytes })) return false;
        this.syncError = '';

        if (this.startNewUndoStep) {
            this.undoManager.stopCapturing();
            this.startNewUndoStep = false;
        }
        // An element this version cannot display is missing from the canvas, but the user never deleted it.
        const obsolete = [...this.elementsMap.keys()]
            .filter(id => !present.has(id) && !this.unrenderableIds.has(id));
        this._commit([
            ...toBatches(changed).map(batch => () => batch.forEach(item => this._writeElement(item.data))),
            ...toBatches(obsolete.map(id => ({ id, bytes: this.syncedElements.get(id)?.bytes ?? MAX_UPDATE_BATCH_BYTES })))
                .map(batch => () => batch.forEach(item => this.elementsMap.delete(item.id)))
        ]);
        for (const { data, json, bytes } of changed) this.syncedElements.set(data.id, { json, bytes });
        for (const id of obsolete) {
            this._rememberDeleted(id);
            this.syncedElements.delete(id);
        }
        this.app.cloudBoards?.renderStatus();
        return true;
    }

    /** Stays until the board can be synchronized again, whatever happens to the connection meanwhile. */
    _reportInvalid(message) {
        this.syncError = message;
        this.app.cloudBoards?.renderStatus();
        return false;
    }

    _validateElements(elements, options) {
        const problem = BoardCollaboration.problemWith(elements, options);
        return !problem || this._reportInvalid(problem);
    }

    /** Why the cloud would not take these elements, or ''. */
    static problemWith(elements, { totalCount = elements.length, baseBytes = 0 } = {}) {
        if (totalCount > MAX_ELEMENTS) return '白板元素數量超出雲端上限。請匯出 JSON。';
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
            return error.message || '白板資料無法轉換。';
        }
        return bytes > MAX_BOARD_BYTES ? '白板資料超出雲端大小上限。請匯出 JSON。' : '';
    }

    _applyLocalData(elements) {
        if (!this._validateElements(elements)) return false;
        const items = elementsInPaintOrder(elements)
            .map((data, index) => ({ data: { ...data, zIndex: index }, bytes: byteLength(JSON.stringify(data)) }));
        for (const batch of toBatches(items)) {
            this.doc.transact(() => batch.forEach(item => this._writeElement(item.data)), this.initialOrigin);
        }
        return true;
    }

    /**
     * Write one command to the shared document. A large one takes several updates, and undoing it takes as many again:
     * each part is an undo entry of its own, and `undo()` takes back all those with the same `step`.
     */
    _commit(parts) {
        if (parts.length > 1) this.undoStep = {};
        for (const part of parts) {
            if (this.undoStep) this.undoManager.stopCapturing();
            this.doc.transact(part, this.localOrigin);
        }
        this.undoStep = null;
    }

    _writeElement(data) {
        const current = this.elementsMap.get(data.id);
        if (current instanceof Y.Map) {
            writeElement(current, data);
            return;
        }
        const shared = new Y.Map();
        this.elementsMap.set(data.id, shared);
        writeElement(shared, data);
    }

    /** Where every element of the shared document is stacked (see js/core/ElementOrder.js). */
    _sharedPositions() {
        const positions = new Map();
        for (const [id, shared] of this.elementsMap.entries()) {
            const position = shared.get('zIndex');
            if (Number.isFinite(position)) positions.set(id, position);
        }
        return positions;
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
            const onlyOrder = event.path?.length === 1 && event.changes?.keys?.size === 1 && event.changes.keys.has('zIndex');
            for (const id of targetIds) {
                changedIds.add(id);
                if (!onlyOrder) contentChangedIds.add(id);
                if (event.transaction?.origin === this.remoteOrigin) remoteChangedIds.add(id);
            }
        }
        if (!changedIds.size) return;
        if (events.some(event => event.transaction?.origin === this.remoteOrigin && this._overwritesOwnContent(event))) {
            this.app._toast?.('協作者同時改了同一個物件，留下的是對方的內容。', 6000);
        }

        for (const id of changedIds) {
            const shared = this.elementsMap.get(id);
            if (!shared) this._rememberDeleted(id);
            this.syncedElements.delete(id);
            this.unrenderableIds.delete(id);
            let currentIndex = this.app.elements.findIndex(element => element.id === id);
            if (!shared) {
                if (currentIndex >= 0) {
                    const current = this.app.elements[currentIndex];
                    if (remoteChangedIds.has(id)) this._interruptEditing(current);
                    currentIndex = this.app.elements.indexOf(current);
                    if (currentIndex >= 0) this.app.elements.splice(currentIndex, 1);
                    this.app.selectionManager.selectedElements = this.app.selectionManager.selectedElements
                        .filter(element => element.id !== id);
                }
                continue;
            }
            // A new place in the stack must not interrupt someone who is dragging or editing this element.
            if (currentIndex >= 0 && !contentChangedIds.has(id)) continue;
            // One malformed shared element must not abort the whole update.
            let incoming, state;
            try {
                incoming = buildElement(readElement(shared));
                state = incoming.serialize();
            } catch (error) {
                console.warn(`Skipping invalid shared whiteboard element "${id}".`, error);
                this.unrenderableIds.add(id);
                continue;
            }
            if (currentIndex >= 0 && this.app.elements[currentIndex].type === incoming.type) {
                const current = this.app.elements[currentIndex];
                if (remoteChangedIds.has(id)) {
                    this._cancelTransformForElement(current);
                    if (this.app._mergeRemoteIntoEditor?.(current, incoming)) continue;
                    this._interruptEditing(current);
                }
                current.deserialize(state);
            } else {
                if (currentIndex >= 0) {
                    const current = this.app.elements[currentIndex];
                    if (remoteChangedIds.has(id)) this._interruptEditing(current);
                    currentIndex = this.app.elements.indexOf(current);
                    if (currentIndex >= 0) this.app.elements.splice(currentIndex, 1);
                    this.app.selectionManager.selectedElements = this.app.selectionManager.selectedElements
                        .filter(element => element.id !== id);
                }
                this.app.elements.push(incoming);
            }
            // What loading changed (a default, a rounded size) is no edit by this user.
            state.zIndex = shared.get('zIndex');
            const json = JSON.stringify(state);
            this.syncedElements.set(id, { json, bytes: byteLength(json) });
        }
        this.app.selectionManager.selectedElements = this.app.selectionManager.selectedElements
            .filter(element => !element.locked && this.app.elements.includes(element));
        sortByPosition(this.app.elements, this._sharedPositions());
        this.app.layerManager._reindex();
        this.app.propertyPanel.update();
        this.app.layerPanel.update();
        this.app._updateEmptyHint?.();
        this.app.renderer.invalidateLiveCache?.();     // show remote changes during a local stroke or drag
        this.app.renderer.markDirty();
        this.app._autosave();
        this.app.cloudBoards?.updateUndoControls();
    }

    /** All values of a matrix or graph are one key. Set by two people who did not know of each other, one of them is lost. */
    _overwritesOwnContent({ path, target, changes, transaction }) {
        const change = path?.length === 1 && changes.keys.get('content');
        if (change?.action !== 'update') return false;
        const isNew = item => item.id.clock >= (transaction.beforeState.get(item.id.client) || 0);
        let first = target._map.get('content');
        while (first?.left && isNew(first.left)) first = first.left;
        const own = first?.left;
        return own?.id.client === this.doc.clientID && !Y.compareIDs(first.origin, own.lastId) &&
            JSON.stringify(change.oldValue) !== JSON.stringify(target.get('content'));
    }

    /** Someone else deleted this element or changed what is being edited in it. */
    _interruptEditing(element) {
        this._cancelTransformForElement(element);
        this.app._dismissPendingDialogsForElement?.(element);
        this.app._cancelInlineEditForElement?.(element, { byOthers: true });
        if (this.app._textEditing === element) this.app._closeTextEditorForRemote();
    }

    _cancelTransformForElement(element) {
        const transform = this.app.transform;
        const affectsElement = this.app._nodeDrag?.graph === element || (transform?.mode &&
            (transform.targetElement === element || transform.startPositions?.some(position => position.el === element)));
        if (affectsElement) {
            // Restore the pre-gesture state before applying the remote snapshot.
            // The remote update then becomes authoritative instead of a later
            // pointermove writing stale local coordinates back to the document.
            this.app._cancelPointerInteraction?.(this.app._activePointerId ?? null);
        }
    }

    undo() { this._stepBack('undo'); }

    redo() { this._stepBack('redo'); }

    _stepBack(action) {
        if (this.role === 'viewer') return;
        if (this.app.cloudBoards &&
            !this.app.cloudBoards._flushPendingLocalChange(this)) return;
        const stack = this.undoManager[`${action}Stack`];
        if (stack.length) {
            const step = stack[stack.length - 1].meta.get('step');
            // Yjs passes over an entry that has nothing left to change; it must not reach the command before this one.
            const earlier = stack.splice(0, step ? stack.findIndex(item => item.meta.get('step') === step) : stack.length - 1);
            let changed = false;
            this.undoStep = step ?? null;
            while (stack.length) changed = this._stepOnce(action) || changed;
            this.undoStep = null;
            stack.unshift(...earlier);
            if (!changed) this.app._toast?.('協作者後來改過同一個物件，這一步沒辦法復原或重做。', 5000);
        }
        this.app.cloudBoards?.updateUndoControls();
    }

    /**
     * Yjs brings a deleted element back without the fields someone else changed at that moment. The server refuses such
     * an element, so what is missing is added from the last known version, in the same update.
     * Returns whether anything changed.
     */
    _stepOnce(action) {
        const unreadable = new Set(this.unrenderableIds);
        this.heldUpdates = [];
        try {
            const changed = this.undoManager[action]() !== null;
            const incomplete = [...this.unrenderableIds].filter(id => !unreadable.has(id));
            if (incomplete.length) this.doc.transact(() => {
                for (const id of incomplete) {
                    const known = this.deletedElements.get(id);
                    if (known) this._writeElement(JSON.parse(known.json));
                    else this.elementsMap.delete(id);
                }
            }, this.restoredOrigin);
            return changed;
        } finally {
            const updates = this.heldUpdates;
            this.heldUpdates = null;
            if (updates.length) this._publish(updates.length > 1 ? Y.mergeUpdates(updates) : updates[0]);
        }
    }

    _rememberDeleted(id) {
        const known = this.syncedElements.get(id);
        if (!known) return;
        this.deletedBytes += known.bytes - (this.deletedElements.get(id)?.bytes ?? 0);
        this.deletedElements.delete(id);
        this.deletedElements.set(id, known);
        for (const [oldest, { bytes }] of this.deletedElements) {
            if (this.deletedBytes <= MAX_BOARD_BYTES) break;
            this.deletedElements.delete(oldest);
            this.deletedBytes -= bytes;
        }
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
        this.outbox = [];
        clearTimeout(this.savePendingTimer);
        this.savePendingTimer = null;
        // The draft found no room, so the records are the only copy on disk. A new link to the board still delivers them.
        if (this.app.cloudBoards?.draftUnsaved && this.closeReason !== 'rejected') return;
        // Records that were never applied (opened as a viewer) are not part of what was refused.
        const keys = this.unsentRecords.filter(record => record.applied).map(record => record.key);
        this.unsentRecords = this.unsentRecords.filter(record => !record.applied);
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
