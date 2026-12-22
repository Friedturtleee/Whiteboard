import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from '../js/vendor/yjs.js';

const { BoardCollaboration } = await import('../js/network/BoardCollaboration.js');
const { Serializer } = await import('../js/core/Serializer.js');
const { validateWhiteboardElement } = await import('../js/core/WhiteboardElementValidation.js');
const { validateTreeElementSource } = await import('../js/core/TreeSourceValidation.js');
const { Element } = await import('../js/core/Element.js');

class FakeSocket {
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    static instances = [];
    constructor() {
        this.readyState = 0;
        this.listeners = {};
        this.sent = [];
        FakeSocket.instances.push(this);
    }
    addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
    send(data) { this.sent.push(data); }
    close() { this.readyState = FakeSocket.CLOSED; }
    emit(type, event = {}) { (this.listeners[type] || []).forEach(handler => handler(event)); }
}
globalThis.WebSocket = FakeSocket;

function rect(id) {
    return { id, type: 'rectangle', shapeType: 'rectangle', x: 0, y: 0, width: 10, height: 10 };
}

function toMap(record) {
    const map = new Y.Map();
    for (const [key, value] of Object.entries(record)) map.set(key, value);
    return map;
}

function makeCollab() {
    const calls = { reconnect: 0 };
    const app = {
        elements: [],
        camera: { x: 0, y: 0, zoom: 1 },
        selectionManager: { selectedElements: [], clear() {} },
        layerManager: { _reindex() {} },
        propertyPanel: { update() {} },
        layerPanel: { update() {} },
        renderer: { markDirty() {} },
        _autosave() {},
        _updateZoomDisplay() {},
        cloudBoards: {
            renderStatus() {},
            updateUndoControls() {},
            reconnect() { calls.reconnect++; }
        }
    };
    const collab = new BoardCollaboration(app, {
        apiBaseUrl: 'https://example.test', board: { id: 'b1', role: 'editor' }, ticket: 't'
    });
    return { collab, app, calls, socket: FakeSocket.instances.at(-1) };
}

test('local Yjs transactions are skipped while remote ones are applied', () => {
    const { collab, app } = makeCollab();
    collab.doc.transact(() => collab.elementsMap.set('local1', toMap(rect('local1'))), collab.localOrigin);
    assert.equal(app.elements.length, 0, 'local origin must not be re-applied');
    collab.doc.transact(() => collab.elementsMap.set('remote1', toMap(rect('remote1'))), collab.remoteOrigin);
    assert.deepEqual(app.elements.map(element => element.id), ['remote1']);
    collab.disconnect();
});

test('one malformed shared element does not abort applying the others', () => {
    const { collab, app } = makeCollab();
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
        collab.doc.transact(() => {
            const bad = toMap(rect('bad'));
            bad.set('broken', '\u0000cpwb-array-v1:{not json');
            collab.elementsMap.set('bad', bad);
            collab.elementsMap.set('good', toMap(rect('good')));
        }, collab.remoteOrigin);
    } finally {
        console.warn = originalWarn;
    }
    assert.deepEqual(app.elements.map(element => element.id), ['good']);
    collab.disconnect();
});

test('repeated 1003 closes stop reconnecting and 4001 reasons are distinguished', () => {
    const { collab, calls, socket } = makeCollab();
    let current = socket;
    for (let attempt = 0; attempt < 5; attempt++) {
        current.emit('close', { code: 1003, reason: 'Invalid whiteboard data.' });
        if (collab.status === 'error') break;
        collab.reconnect('ticket');
        current = FakeSocket.instances.at(-1);
    }
    assert.equal(collab.status, 'error');
    assert.ok(calls.reconnect < 3, `reconnect requested ${calls.reconnect} times`);
    collab.disconnect();

    const rejected = makeCollab();
    rejected.socket.emit('close', { code: 4001, reason: 'Whiteboard update was rejected.' });
    assert.equal(rejected.collab.status, 'revoked');
    assert.equal(rejected.collab.closeReason, 'rejected');
    rejected.collab.disconnect();

    const revoked = makeCollab();
    revoked.socket.emit('close', { code: 4001, reason: 'Whiteboard access changed.' });
    assert.equal(revoked.collab.closeReason, 'revoked');
    revoked.collab.disconnect();
});

test('undo history is capped', () => {
    const { collab } = makeCollab();
    for (let index = 0; index < 260; index++) {
        collab.doc.transact(() => collab.elementsMap.set(`e${index}`, toMap(rect(`e${index}`))), collab.localOrigin);
        collab.undoManager.stopCapturing();
    }
    assert.ok(collab.undoManager.undoStack.length <= 200);
    collab.disconnect();
});

test('Serializer rejects exactly what the shared validator rejects', () => {
    const app = { elements: [], camera: { x: 0, y: 0, zoom: 1 }, selectionManager: { clear() {} }, renderer: { markDirty() {} } };
    const invalid = [
        { ...rect('a'), width: -5 },
        { ...rect('a'), opacity: 2 },
        { ...rect('a'), type: 'nope' },
        { id: 'm', type: 'matrix', x: 0, y: 0, width: 10, height: 10, rows: 2, cols: 2, data: [[1]] },
        { id: 't', type: 'tree', x: 0, y: 0, width: 10, height: 10, inputText: 'x', _relOffsetX: 1e12 },
        { id: 'g', type: 'graph', x: 0, y: 0, width: 10, height: 10, graphNodes: [], edges: [{ u: 1, v: 2 }] }
    ];
    for (const record of invalid) {
        assert.throws(() => validateWhiteboardElement(record), TypeError);
        assert.throws(() => Serializer.loadJSONData(app, { elements: [record] }), TypeError);
    }
    assert.doesNotThrow(() => Serializer.loadJSONData(app, { elements: [rect('ok')] }));
    assert.throws(() => Serializer.loadJSONData(app, { elements: [rect('d'), rect('d')] }), /duplicate|重複/);
});

test('tree source validation rejects overrides for unknown nodes', () => {
    const base = { type: 'tree', inputText: '3\n1 2\n1 3', inputMode: 'rooted' };
    assert.doesNotThrow(() => validateTreeElementSource(base));
    assert.throws(() => validateTreeElementSource({ ...base, nodeValueOverrides: { 'r.9': 'x' } }), /unknown node/);
    assert.throws(() => validateTreeElementSource({ ...base, inputText: 'garbage ???' }));
});

test('Element.deserialize ignores dangerous and method-shadowing keys', () => {
    class Probe extends Element {
        constructor() { super('probe'); }
        draw() { return 'original'; }
    }
    const element = new Probe();
    const payload = JSON.parse('{"__proto__":{"polluted":true},"constructor":"x","prototype":"y","draw":"evil","serialize":"evil","x":42,"label":"ok"}');
    payload.callback = () => 'evil';
    element.deserialize(payload);
    assert.equal(element.x, 42);
    assert.equal(element.label, 'ok');
    assert.equal(element.draw(), 'original');
    assert.equal(typeof element.serialize, 'function');
    assert.equal(element.constructor, Probe);
    assert.equal(Object.getPrototypeOf(element), Probe.prototype);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.hasOwn(element, 'callback'), false);
});

test('edits made offline are kept on disk, delivered by the next session, and only then removed', async () => {
    const disk = new Map();
    const store = key => ({
        key,
        async save(update) { disk.set(key, update); return true; },
        async remove(keys = [key]) { for (const item of keys) disk.delete(item); }
    });
    const server = new Y.Doc();
    const frame = (...parts) => {
        const encoder = Y.createEncoder();
        for (const part of parts) {
            if (part instanceof Uint8Array) Y.writeVarUint8Array(encoder, part);
            else Y.writeVarUint(encoder, part);
        }
        return Y.toUint8Array(encoder).slice().buffer;
    };
    const session = (key, unsentRecords = []) => {
        const { app } = makeCollab();
        const collab = new BoardCollaboration(app, {
            apiBaseUrl: 'https://cloud.example', board: { id: 'b1', role: 'editor' }, ticket: 't',
            pendingUpdates: store(key), unsentRecords
        });
        const socket = FakeSocket.instances.at(-1);
        // The server's half of the protocol: apply what arrives, acknowledge it, answer the handshake.
        socket.send = data => {
            if (typeof data === 'string') return;
            const decoder = Y.createDecoder(new Uint8Array(data));
            while (Y.hasContent(decoder)) {
                if (Y.readVarUint(decoder) !== 0) { Y.readVarUint8Array(decoder); continue; }
                const kind = Y.readVarUint(decoder);
                const payload = Y.readVarUint8Array(decoder);
                if (kind === 0) continue;
                Y.applyUpdate(server, payload);
                assert.equal(server.store.pendingStructs, null, 'an update must never overtake the ones it builds on');
                queueMicrotask(() => socket.emit('message', { data: frame(2) }));
            }
        };
        const connect = () => {
            socket.readyState = 1;
            socket.emit('open');
            socket.emit('message', { data: frame(
                0, 1, Y.encodeStateAsUpdate(server, Y.encodeStateVector(collab.doc)), 0, 0, Y.encodeStateVector(server)
            ) });
        };
        return { app, collab, socket, connect };
    };
    const draw = (app, id) => app.elements.push(Object.assign(new Element(id), { type: 'rectangle', serialize: () => rect(id) }));
    const settle = () => new Promise(resolve => setTimeout(resolve, 5));

    const first = session('session-1');
    first.connect();
    draw(first.app, 'online');
    first.collab.syncLocalState();
    await settle();
    assert.ok(server.getMap('elements').has('online'));
    assert.equal(first.collab.hasUnconfirmed, false);

    first.socket.readyState = FakeSocket.CLOSED;
    first.socket.emit('close', { code: 1006 });
    draw(first.app, 'offline');
    assert.equal(first.collab.syncLocalState(), true);
    assert.equal(server.getMap('elements').has('offline'), false);
    assert.equal(await first.collab.savePending(), true);
    assert.equal(first.collab.pendingStored, true);
    assert.deepEqual([...disk.keys()], ['session-1']);
    first.collab.disconnect();

    const second = session('session-2', [...disk].map(([key, update]) => ({ key, update })));
    second.connect();
    assert.equal(disk.size, 1, 'not removed before the server confirmed it');
    await settle();
    assert.deepEqual([...server.getMap('elements').keys()].sort(), ['offline', 'online']);
    assert.equal(disk.size, 0);
    second.collab.disconnect();
});
