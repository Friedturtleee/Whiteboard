import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

// The parts of the Worker runtime that a room uses, so the server's real code runs here.
registerHooks({
    resolve: (specifier, context, next) => specifier === 'cloudflare:workers'
        ? { url: 'data:text/javascript,export class DurableObject { constructor(ctx) { this.ctx = ctx; } }', shortCircuit: true }
        : next(specifier, context)
});
globalThis.WebSocketRequestResponsePair = class {};

/** Messages under way. They arrive when a test calls deliver(), so edits before that happen at the same moment. */
const network = [];
async function deliver() {
    for (let steps = 0; network.length; steps++) {
        assert.ok(steps < 5000, 'the same messages are sent again and again');
        await network.shift()();
    }
}

/** The browser's end of a connection; its ticket names the client it belongs to. */
class ClientSocket {
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    listeners = {};
    constructor(url) {
        const client = this.client = clients.get(url.searchParams.get('ticket'));
        client.socket = this;
        network.push(() => {
            if (this.readyState !== 0) return;
            this.server = client.room.accept(this);
            this.readyState = ClientSocket.OPEN;
            this.emit('open');
        });
    }
    addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
    emit(type, event) { for (const handler of this.listeners[type] || []) handler(event); }
    send(data) {
        if (this.readyState !== ClientSocket.OPEN || typeof data === 'string') return;
        this.client.largestMessage = Math.max(this.client.largestMessage, data.byteLength);
        network.push(() => this.client.room.webSocketMessage(this.server, data));
    }
    close(code = 1000, reason = '') {
        if (this.readyState === ClientSocket.CLOSED) return;
        this.readyState = ClientSocket.CLOSED;
        this.server?.leave();
        this.emit('close', { code, reason });
    }
}
globalThis.WebSocket = ClientSocket;
const clients = new Map();

const { WhiteboardRoom } = await import('../server/src/index.js');
const { BoardCollaboration } = await import('../js/network/BoardCollaboration.js');
const { CloudBoards } = await import('../js/network/CloudBoards.js');
const { InlineEditingModule } = await import('../js/app/InlineEditing.js');
const { ElementDialogsModule } = await import('../js/app/ElementDialogs.js');
const { LayerManager } = await import('../js/core/LayerManager.js');
const { stackingPositions } = await import('../js/core/ElementOrder.js');
const { buildElement } = await import('../js/core/Serializer.js');
const { MatrixElement } = await import('../js/elements/MatrixElement.js');
const { GraphElement } = await import('../js/graph/GraphElement.js');
const { TreeElement } = await import('../js/tree/TreeElement.js');

function openRoom() {
    const storage = new DatabaseSync(':memory:');
    const sockets = [];
    const exec = (query, ...values) => {
        const statement = storage.prepare(query);
        if (/^\s*SELECT/.test(query)) return statement.all();
        return statement.run(...values.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value));
    };
    const anyBoard = { prepare: () => ({ bind: () => ({ first: async () => ({ owner_user_id: 'ann' }), run: async () => {} }) }) };
    const room = new WhiteboardRoom({
        storage: { sql: { exec }, transactionSync: action => action() },
        setWebSocketAutoResponse() {}, getWebSockets: () => sockets
    }, { DB: anyBoard });
    room.accept = client => {
        let attachment = { userId: 'ann', role: 'owner', peerId: `p${sockets.length}`, rateWindowStartedAt: Date.now(), messageCount: 0 };
        const socket = {
            readyState: 1,
            serializeAttachment(value) { attachment = value; },
            deserializeAttachment: () => attachment,
            send(data) {
                const copy = data.slice().buffer;
                network.push(() => { if (client.readyState === ClientSocket.OPEN) client.emit('message', { data: copy }); });
            },
            close(code, reason) {
                this.leave();
                client.client.refusals.push(`${code} ${reason}`);
                network.push(() => client.close(code, reason));
            },
            leave() {
                this.readyState = 3;
                if (sockets.includes(this)) sockets.splice(sockets.indexOf(this), 1);
            }
        };
        sockets.push(socket);
        return socket;
    };
    return room;
}

const context = { font: '', save() {}, restore() {}, measureText: text => ({ width: text.length * 8 }) };

/** The real network code around a board without a user interface. */
function openClient(room, options = {}) {
    const ticket = String(clients.size);
    const client = { room, refusals: [], largestMessage: 0, online: true };
    clients.set(ticket, client);
    const app = client.app = Object.assign(Object.create({
        ...Object.fromEntries([InlineEditingModule, ElementDialogsModule].flatMap(module =>
            Object.getOwnPropertyNames(module.prototype).map(name => [name, module.prototype[name]])))
    }), {
        elements: [], toasts: [], ctx: context, _activePointerId: null, canvas: { getBoundingClientRect: () => ({ left: 0, top: 0 }), focus() {} },
        camera: { x: 0, y: 0, zoom: 1, worldToScreen: (x, y) => ({ x, y }) },
        renderer: { markDirty() {} }, propertyPanel: { update() {} }, layerPanel: { update() {} },
        selectionManager: { selectedElements: [], clear() { this.selectedElements = []; }, select(element) { this.selectedElements = [element]; } },
        history: { push: () => client.connection.markUndoBoundary() },
        _autosave() { this.cloudBoards.onLocalChange(); }, _refreshUI() { this._autosave(); }, _updateZoomDisplay() {}, _updateConnectedLines() {},
        _toast(text) { this.toasts.push(text); }, _revealMatrixCell: () => false, _pushCreation: () => client.connection.markUndoBoundary(),
        _createOffsetCopy(source, dx, dy) { const { id, ...data } = source; return buildElement({ ...data, x: data.x + dx, y: data.y + dy }); }
    });
    app.layerManager = new LayerManager(app);
    app.cloudBoards = Object.assign(Object.create(CloudBoards.prototype), {
        app, isCloudBoard: true, isReadOnly: false, syncTimer: null,
        renderStatus() {}, updateUndoControls() {}, onConnectionSynced() {},
        reconnect: connection => { if (client.online) network.push(() => connection.reconnect(ticket)); }
    });
    const connection = client.connection = app.cloudBoards.connection = new BoardCollaboration(app, {
        apiBaseUrl: 'https://cloud.example', board: { id: 'b1', role: 'owner' }, ticket, ...options
    });
    return Object.assign(client, {
        get: id => app.elements.find(element => element.id === id),
        ids: () => app.elements.map(element => element.id).join(' '),
        /** One command by this user. It leaves the device at once, unless `wait` keeps it for the usual moment. */
        do(change, { wait = false } = {}) {
            change(app);
            app.layerManager._reindex();
            connection.markUndoBoundary();
            app._autosave();
            if (!wait) app.cloudBoards._flushPendingLocalChange(connection);
        },
        add(...records) { client.do(() => app.elements.push(...records.map(buildElement))); },
        goOffline() { client.online = false; client.socket.close(1006); },
        goOnline() { client.online = true; connection.reconnect(ticket); },
        close() { clearTimeout(app.cloudBoards.syncTimer); connection.disconnect(); }
    });
}

async function openBoard(t, count) {
    const room = openRoom(), board = { room };
    board.clients = Array.from({ length: count }, () => openClient(room));
    t.after(() => board.clients.forEach(client => client.close()));
    await deliver();
    return board;
}

const box = { x: 0, y: 0, width: 100, height: 50 };
const rect = (id, more) => ({ ...box, id, type: 'rectangle', shapeType: 'rectangle', ...more });
const image = (id, bytes) => ({ ...box, id, type: 'image', src: `data:image/png;base64,${'A'.repeat(bytes)}` });
const text = (id, value) => ({ ...box, id, type: 'text', text: value, baseWidth: 100, baseHeight: 50 });
const stateOf = client => JSON.stringify(client.app.elements.map(element => element.serialize()));
const MB = 1024 * 1024;

// ── Large changes ───────────────────────────────────────

test('work done offline arrives, however much it is', async t => {
    const { room, clients: [ann, bob] } = await openBoard(t, 2);
    ann.goOffline();
    for (let index = 0; index < 300; index++) ann.add(rect(`r${index}`));
    ann.add(image('a', 2.8 * MB));
    ann.add(image('b', 2.8 * MB));
    ann.goOnline();
    await deliver();
    assert.equal(room.doc.getMap('elements').size, 302);
    assert.equal(bob.app.elements.length, 302);
    assert.deepEqual([ann.connection.status, ann.connection.hasUnconfirmed, ann.refusals], ['saved', false, []]);
    assert.ok(ann.largestMessage < 5 * MB, `${ann.largestMessage} bytes in one message`);
    assert.ok(ann.socket.server.deserializeAttachment().messageCount < 10, 'small changes travel together');
});

test('large work from an earlier session is kept on the device in parts that can be sent', async t => {
    const { room, clients: [ann] } = await openBoard(t, 1);
    const disk = new Map();
    const store = key => ({
        key, async save(update) { disk.set(key, update); return true; }, async remove(keys = [key]) { keys.forEach(item => disk.delete(item)); }
    });
    ann.connection.pendingUpdates = store('first');
    ann.goOffline();
    ann.add(image('a', 2.8 * MB));
    ann.add(image('b', 2.8 * MB));
    assert.equal(await ann.connection.savePending(), true);
    const again = openClient(room, { pendingUpdates: store('second'), unsentRecords: [...disk].map(([key, update]) => ({ key, update })) });
    t.after(() => again.close());
    await deliver();
    assert.equal(again.ids(), 'a b');
    assert.deepEqual([room.doc.getMap('elements').size, again.refusals, disk.size], [2, [], 0]);
});

test('undoing a large deletion stays connected and is one step', async t => {
    const { room, clients: [ann, bob] } = await openBoard(t, 2);
    ann.add(rect('small'));
    ann.add(image('a', 2.2 * MB), image('b', 2.2 * MB), image('c', 2.2 * MB));
    ann.do(app => { app.elements = app.elements.filter(element => element.id === 'small'); });
    await deliver();
    assert.equal(bob.ids(), 'small');
    ann.connection.undo();
    await deliver();
    assert.equal(bob.ids(), 'small a b c');
    ann.connection.redo();
    await deliver();
    assert.equal(bob.ids(), 'small');
    ann.connection.undo();
    ann.connection.undo();
    await deliver();
    assert.equal(bob.ids(), 'small');
    assert.equal(room.doc.getMap('elements').size, 1);
    assert.deepEqual([ann.connection.status, ann.refusals], ['saved', []]);
});

test('undoing a large step does not reach the one before when someone deleted a part of it', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    ann.add(rect('before'));
    ann.add(image('a', 2.2 * MB), image('b', 2.2 * MB));
    await deliver();
    bob.do(app => { app.elements = app.elements.filter(element => element.id !== 'a'); });
    await deliver();
    ann.connection.undo();
    await deliver();
    assert.equal(bob.ids(), 'before');
});

test('a message the server cannot take is not sent forever', async t => {
    const { room, clients: [ann] } = await openBoard(t, 1);
    room.webSocketMessage = async socket => socket.close(1009, 'Message too large.');
    ann.add(rect('a'));
    await deliver();
    assert.equal(ann.connection.status, 'error');
    assert.ok(ann.refusals.length <= 3, `${ann.refusals.length} attempts`);
});

test('a board saved to the cloud arrives complete and in the order it had', async t => {
    const room = openRoom();
    const elements = ['c', 'a', 'b'].map(id => rect(id)).concat(image('d', 2.8 * MB), image('e', 2.8 * MB));
    const ann = openClient(room, { seedData: { elements, camera: { x: 5, y: 6, zoom: 2 } } });
    await deliver();
    const bob = openClient(room);
    await deliver();
    t.after(() => [ann, bob].forEach(client => client.close()));
    assert.deepEqual([ann.ids(), bob.ids(), ann.refusals], ['c a b d e', 'c a b d e', []]);
    assert.equal(bob.app.camera.zoom, 2);
    assert.equal(ann.connection.undoManager.undoStack.length, 0);
});

// ── Undo and stacking order ─────────────────────────────

test('undo and redo keep working while others draw', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    ann.add(rect('a1'));
    ann.add(rect('a2'));
    await deliver();
    bob.add(rect('b1'));
    await deliver();
    const steps = [];
    for (const action of ['undo', 'undo', 'redo', 'redo']) {
        ann.connection[action]();
        ann.connection.syncLocalState();          // the synchronization that follows every change of the screen
        await deliver();
        assert.equal(ann.ids(), bob.ids());
        steps.push(ann.ids());
    }
    assert.deepEqual(steps, ['a1 b1', 'b1', 'a1 b1', 'a1 a2 b1']);
});

test('objects that others add or delete are no edit of the ones above them', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    ann.add(rect('a'), rect('b'), rect('c'));
    await deliver();
    bob.do(app => { app.elements.splice(0, 1); app.elements.unshift(buildElement(rect('back'))); });
    await deliver();
    let updates = 0;
    ann.connection.doc.on('update', () => updates++);
    assert.equal(ann.connection.syncLocalState(), true);
    assert.deepEqual([ann.ids(), updates], ['back b c', 0]);
});

test('everyone sees the same stacking order, whoever reorders, adds or deletes at the same moment', async t => {
    const { clients: everyone } = await openBoard(t, 3);
    const random = randomNumbers(4);
    everyone[0].add(...Array.from({ length: 8 }, (_, index) => rect(`e${index}`)));
    await deliver();
    for (let round = 0; round < 60; round++) {
        for (const [index, client] of everyone.entries()) client.do(app => {
            const { elements } = app, at = random(elements.length);
            const kind = random(5);
            if (kind === 0) elements.splice(at, 0, buildElement(rect(`n${round}-${index}`)));
            else if (kind === 1 && elements.length > 5) elements.splice(at, 1);
            else elements.splice(random(elements.length), 0, ...elements.splice(at, 1));
        });
        if (round % 3 === 0) everyone[0].do(app => app.elements.reverse());
        await deliver();
        assert.equal(everyone[1].ids(), everyone[0].ids());
        assert.equal(everyone[2].ids(), everyone[0].ids());
    }
    assert.deepEqual(everyone.flatMap(client => client.refusals), []);
});

test('only what is really moved gets a new position in the stack', () => {
    const known = new Map([['a', 0], ['b', 1], ['c', 2], ['d', 3]]);
    const place = ids => Object.fromEntries(stackingPositions(ids.split(' '), known));
    assert.deepEqual(place('a b c d'), { a: 0, b: 1, c: 2, d: 3 });
    assert.deepEqual(place('d a b c'), { d: -1, a: 0, b: 1, c: 2 });
    assert.deepEqual(place('b c d a'), { b: 1, c: 2, d: 3, a: 4 });
    assert.deepEqual(place('a new b d'), { a: 0, new: 0.5, b: 1, d: 3 });
    known.set('b', Number.EPSILON);                                    // no room is left between a and b
    assert.deepEqual(place('a new b c'), { a: 0, new: 2 / 3, b: 4 / 3, c: 2 });
});

// ── Two people, one object ──────────────────────────────

/** Repeatable random whole numbers below a limit. */
function randomNumbers(seed) {
    return limit => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return Math.floor(seed / 2147483648 * limit);
    };
}

const structure = (Class, input, more) => {
    const element = new Class();
    element.buildFromText(input, more);
    return element.serialize();
};
const grid = (rows, cols, more) => {
    const matrix = new MatrixElement();
    Object.assign(matrix, { rows, cols, data: Array.from({ length: rows }, (_, row) => Array.from({ length: cols }, (__, col) => `${row}${col}`)) });
    matrix.updateTextFromData();
    return { ...matrix.serialize(), ...more };
};
const line = (x, more) => ({ x, y: 5, width: 80, height: -40, connections: { p1: null, p2: null }, ...more });
/** Per type: valid states that differ in everything that has to fit together. */
const STATES = {
    rectangle: [{ ...box }, { ...box, width: 9_000_000, height: 2 }],
    circle: [{ ...box }, { ...box, height: 100 }],
    ellipse: [{ ...box }, { ...box, width: 3 }],
    line: [line(0), line(1e8, { width: -80 }), line(3, { connections: { p1: { elementId: 'other', portId: 'top' }, p2: null } })],
    arrow: [line(0), line(-1e8, { height: 7 }), line(3, { connections: { p1: null, p2: { elementId: 'other', portId: 'left' } } })],
    pen: [{ ...box, points: [{ x: 0, y: 0 }, { x: 100, y: 50 }] }, { ...box, x: 7, width: 1, height: 1, points: [{ x: 7, y: 0, p: 0.5 }, { x: 8, y: 1, p: 1 }] }],
    matrix: [grid(3, 3), grid(2, 5, { highlights: { '1,4': '#ff0000' } }), grid(0, 0), grid(40, 40)],
    stack: [{ ...box, items: ['1', '2'], inputText: '1 2' }, { ...box, items: [], cellHeight: 60, highlights: { 0: '#00ff00' } }],
    queue: [{ ...box, items: ['1', '2'], inputText: '1 2' }, { ...box, items: ['9'], cellWidth: 90, maxDisplay: 5 }],
    graph: [structure(GraphElement, '3 2\n1 2\n2 3'), structure(GraphElement, 'a b\nb c\nc a'), structure(GraphElement, '6 5\n1 2\n1 3\n2 4\n2 5\n3 6', { layout: 'tree' })],
    tree: [structure(TreeElement, '3\n1 2\n1 3'), structure(TreeElement, '5 3 8', 'values'), structure(GraphElement, '2 1\n1 2'),
        { ...structure(TreeElement, '4\n1 2\n2 3\n3 4'), nodeValueOverrides: { 'r.0.0.0': 'deep' } }],
    text: [{ text: 'one', baseWidth: 24, baseHeight: 20 }, { text: 'one two\nthree', baseWidth: 60, baseHeight: 40, fontSize: 30, isBold: true, textAlign: 'center' }],
    markdown: [{ markdownText: '# Title' }, { markdownText: 'x'.repeat(120_000), fontSize: 20 }, { markdownText: '# Title\n\n- a\n- b', renderWidth: 300 }],
    mermaid: [{ svgString: '<svg></svg>' }, { svgString: '<svg><g/></svg>', width: 7 }],
    image: [{ src: 'data:image/png;base64,AAAA' }, { src: 'data:image/gif;base64,BBBBBBBB', name: 'cat.gif', naturalWidth: 9, naturalHeight: 9 }]
};
const LOOKS = [
    { color: '#ff0000' }, { color: 'rgb(1, 2, 3)', fillColor: '#00ff0080' }, { opacity: 0.4, saturation: 0.1 }, { strokeWidth: 9 },
    { label: 'x'.repeat(1000) }, { label: 'y'.repeat(1020) }, { hidden: true }, { locked: true, hidden: false }, { rotation: 1 }
];
const isLine = type => type === 'line' || type === 'arrow';
const DRAWN = ['rectangle', 'circle', 'ellipse', 'line', 'arrow'];

for (const [type, states] of Object.entries(STATES)) {
    test(`two edits of one ${type} at the same moment never make it invalid`, async t => {
        const { clients: people } = await openBoard(t, 2);
        const [ann, bob] = people, random = randomNumbers(type.length), pick = list => list[random(list.length)];
        const place = () => pick([{ x: 99_999_900 }, { x: -1e8, y: 99_999_000 }, { x: 5, y: 5 }]);
        ann.add({ ...box, type, ...states[0], id: 'e' });
        ann.connection.undoManager.clear();
        await deliver();
        for (let round = 0; round < 40; round++) {
            for (const client of people) client.do(app => {
                const now = client.get('e').serialize();
                const edited = { ...now, ...pick([{}, pick(LOOKS), pick(states)]) };
                if (DRAWN.includes(type)) edited.drawStyle = pick(['stroke', 'fill', 'dashed']);
                if (!isLine(type) && type !== 'pen') Object.assign(edited, pick([{}, place()]));
                if (edited.x + edited.width > 1e8) edited.x = 1e8 - edited.width;
                if (edited.y + edited.height > 1e8) edited.y = 1e8 - edited.height;
                edited.id = 'e';
                app.elements = [buildElement(edited)];
            });
            const action = pick(['undo', 'redo', '', '']);
            if (action) pick(people).connection[action]();
            await deliver();
            assert.deepEqual(people.flatMap(client => client.refusals), []);
            assert.equal(stateOf(ann), stateOf(bob));
            assert.equal(ann.app.elements.length, 1);
        }
    });
}

test('what does not depend on each other is kept from both', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    ann.add({ ...grid(3, 3), id: 'm' }, text('note', 'The cat sat.'));
    await deliver();
    ann.do(() => { ann.get('m').insertRow(1); ann.get('note').text = 'The black cat sat.'; });
    bob.do(() => { Object.assign(bob.get('m'), { x: 400, color: '#123456' }); bob.get('note').text = 'The cat sat down.'; });
    await deliver();
    for (const client of [ann, bob]) {
        const { rows, data, x, color } = client.get('m');
        assert.deepEqual({ rows, cells: data.length, x, color }, { rows: 4, cells: 4, x: 400, color: '#123456' });
        assert.equal(client.get('note').text, 'The black cat sat down.');
    }
});

test('an emoji changed into a similar one arrives whole', async t => {
    const { room, clients: [ann, bob] } = await openBoard(t, 2);
    ann.add(text('t', 'ok \u{1F600}'));
    for (const value of ['ok \u{1F601}', 'ok \u{1F601}\u{1F600}', '\u{20BB7}\u{1F600}', '\u{20BB8}\u{1F600}!']) {
        ann.do(() => { ann.get('t').text = value; });
        await deliver();
        assert.equal(bob.get('t').text, value);
        assert.equal(room.doc.getMap('elements').get('t').get('text').toString(), value);
    }
});

test('an edit that has not been sent yet survives a change by someone else', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    ann.add(rect('a'), rect('b'));
    await deliver();
    ann.do(() => { ann.get('a').x = 500; }, { wait: true });
    ann.do(app => { app.elements = app.elements.filter(element => element.id !== 'b'); }, { wait: true });
    bob.do(() => { bob.get('a').color = '#ff0000'; bob.get('b').color = '#ff0000'; });
    await deliver();
    for (const client of [ann, bob]) {
        assert.equal(client.ids(), 'a');
        assert.deepEqual([client.get('a').x, client.get('a').color], [500, '#ff0000']);
    }
});

test('a change by someone else does not send half of a drag', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    ann.add(rect('a'), rect('b'));
    await deliver();
    ann.do(app => { app._activePointerId = 1; ann.get('a').x = 50; }, { wait: true });
    bob.do(() => { bob.get('b').color = '#ff0000'; });
    await deliver();
    assert.deepEqual([bob.get('a').x, ann.get('a').x, ann.get('b').color], [0, 50, '#ff0000']);
});

// ── Writing while others change the same object ─────────

/** The text box over the board, as far as the editors use it. */
function textBox(t) {
    const overlay = {
        style: {}, value: '', selectionStart: 0, selectionEnd: 0, listeners: {}, scrollLeft: 0, scrollTop: 0,
        setAttribute() {}, focus() {}, select() {}, blur() {},
        setSelectionRange(start, end) { Object.assign(this, { selectionStart: start, selectionEnd: end }); },
        addEventListener(type, handler) { this.listeners[type] = handler; },
        removeEventListener(type) { delete this.listeners[type]; },
        type(value) {
            this.setSelectionRange(value.length, value.length);
            this.value = value;
            this.listeners.input?.();
            this.oninput?.();
        }
    };
    const { document, window } = globalThis;
    globalThis.document = { getElementById: id => id === 'text-edit-overlay' ? overlay : null, activeElement: null, addEventListener() {} };
    globalThis.window = { innerWidth: 1000, innerHeight: 800 };
    t.after(() => Object.assign(globalThis, { document, window }));
    return overlay;
}

test('moving or colouring a text object does not disturb the person writing in it', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    const overlay = textBox(t);
    ann.add(text('t', 'old'), rect('r'));
    await deliver();
    ann.app._startTextEditing(ann.get('t'));
    overlay.type('a whole new paragraph');
    ann.do(() => { ann.get('r').x = 9; });                             // sends nothing of the unfinished text
    bob.do(() => Object.assign(bob.get('t'), { x: 300, color: '#ff0000' }));
    await deliver();
    assert.equal(bob.get('t').text, 'old');
    assert.equal(ann.app._textEditing, ann.get('t'));
    assert.equal(overlay.value, 'a whole new paragraph');
    assert.equal(overlay.style.color, '#ff0000');
    ann.app._finishTextEditing();
    ann.app.cloudBoards._flushPendingLocalChange(ann.connection);
    await deliver();
    const { text: value, x, color } = bob.get('t');
    assert.deepEqual({ value, x, color }, { value: 'a whole new paragraph', x: 300, color: '#ff0000' });
});

test('a text that someone else rewrote or deleted meanwhile is kept as a copy', async t => {
    for (const change of [client => { client.get('t').text = 'theirs'; }, client => { client.app.elements.length = 0; }]) {
        const { clients: [ann, bob] } = await openBoard(t, 2);
        const overlay = textBox(t);
        ann.add(text('t', 'old'));
        await deliver();
        ann.app._startTextEditing(ann.get('t'));
        overlay.type('mine');
        bob.do(() => change(bob));
        await deliver();
        assert.equal(ann.app._textEditing, null);
        await new Promise(resolve => setTimeout(resolve, 5));
        assert.equal(ann.app.toasts.length, 1);
        ann.app.cloudBoards._flushPendingLocalChange(ann.connection);
        await deliver();
        assert.equal(stateOf(ann), stateOf(bob));
        assert.equal(bob.app.elements.at(-1).text, 'mine');
        assert.equal(bob.get('t')?.text, bob.app.elements.length > 1 ? 'theirs' : undefined);
    }
});

test('undo stops at a step that someone else has changed since, and leaves the one before alone', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    ann.add({ ...grid(2, 2), id: 'm' });
    ann.add(rect('later'));
    const fill = (client, row, col, value) => client.do(() => {
        client.get('m').data[row][col] = value;
        client.get('m').updateTextFromData();
    });
    fill(ann, 0, 0, 'mine');
    await deliver();
    fill(bob, 1, 1, 'theirs');
    await deliver();
    ann.connection.undo();
    await deliver();
    assert.deepEqual([ann.ids(), bob.ids(), ann.app.toasts.length], ['m later', 'm later', 1]);
    assert.deepEqual(ann.get('m').data, [['mine', '01'], ['10', 'theirs']]);
    ann.connection.undo();
    await deliver();
    assert.equal(bob.ids(), 'm');
});

test('whoever loses an edit of the same matrix is told', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    ann.add({ ...grid(2, 2), id: 'm' });
    await deliver();
    const fill = (client, col, value) => client.do(() => {
        client.get('m').data[0][col] = value;
        client.get('m').updateTextFromData();
    });
    fill(ann, 0, 'a');
    await deliver();
    fill(bob, 1, 'b');
    await deliver();
    assert.deepEqual([ann.app.toasts, bob.app.toasts], [[], []]);          // one after the other: nothing is lost
    fill(ann, 0, 'a2');
    fill(bob, 1, 'b2');
    await deliver();
    assert.equal(stateOf(ann), stateOf(bob));
    const [row] = ann.get('m').data;
    assert.deepEqual([ann.app.toasts.length, bob.app.toasts.length], row[0] === 'a2' ? [0, 1] : [1, 0]);
    fill(ann, 0, 'a3');
    await deliver();
    fill(bob, 1, 'b3');
    await deliver();
    assert.equal(ann.app.toasts.length + bob.app.toasts.length, 1);
});

const valueTree = (treeType, input) => {
    const tree = Object.assign(new TreeElement(), { treeType });
    tree.buildFromText(input, 'values');
    return { ...tree.serialize(), id: 't' };
};

test('a value being written stays with its cell, item or node when others insert and remove some', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    const overlay = textBox(t);
    ann.add({ ...grid(3, 3), id: 'm' }, { ...box, id: 'q', type: 'queue', items: ['10', '20', '30', '40'], inputText: '10 20 30 40' },
        valueTree('avl', '10 20'));
    await deliver();
    const during = async (open, typed, change) => {
        open(ann.app);
        overlay.type(typed);
        bob.do(change);
        await deliver();
        ann.app._finishInlineEditing();
        ann.app._autosave();
        ann.app.cloudBoards._flushPendingLocalChange(ann.connection);
        await deliver();
        assert.equal(stateOf(ann), stateOf(bob));
    };
    const setRows = change => () => {
        const matrix = bob.get('m');
        change(matrix.data);
        matrix.rows = matrix.data.length;
        matrix.updateTextFromData();
    };
    await during(app => app._editMatrixCell(ann.get('m'), 2, 1), 'mine', setRows(data => data.unshift(['x', 'y', 'z'])));
    assert.deepEqual(bob.get('m').data.map(row => row[1]), ['y', '01', '11', 'mine']);
    await during(app => app._editMatrixCell(ann.get('m'), 0, 0), 'lost', setRows(data => data.shift()));
    assert.deepEqual(bob.get('m').data.map(row => row[0]), ['00', '10', '20']);
    assert.match(ann.app.toasts.at(-1), /「lost」/);
    assert.deepEqual(ann.app.selectionManager.selectedElements, []);        // Backspace must not delete the matrix

    await during(app => app._editSequenceItem(ann.get('q'), 2), '33', () => {
        bob.get('q').items.shift();
        bob.get('q').inputText = '20 30 40';
    });
    assert.deepEqual(bob.get('q').items, ['20', '33', '40']);

    const tree = ann.get('t');
    await during(app => app._editTreeNodeValue(tree, tree.getNodeAtPath('r.1') || tree.root.children.find(Boolean)), 'twenty', () => {
        bob.get('t').deserialize({ ...bob.get('t').serialize(), inputText: '10 20 30' });
    });
    const values = [], open = [bob.get('t').root];
    while (open.length) { const node = open.pop(); if (node) { values.push(String(node.value)); open.push(...(node.children || [])); } }
    assert.deepEqual(values.sort(), ['10', '30', 'twenty']);
});

test('a tree value that is still being written is not sent', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    const overlay = textBox(t);
    ann.add(valueTree('bst', '10 5 20'));
    await deliver();
    ann.app._editTreeNodeValue(ann.get('t'), ann.get('t').root);
    overlay.type('4');
    ann.app._autosave();                                    // as after zooming
    ann.app.cloudBoards._flushPendingLocalChange(ann.connection);
    await deliver();
    assert.equal(String(bob.get('t').root.value), '10');
    overlay.type('42');
    ann.app._finishInlineEditing();
    ann.app.cloudBoards._flushPendingLocalChange(ann.connection);
    await deliver();
    assert.equal(String(bob.get('t').root.value), '42');
    ann.connection.undo();
    await deliver();
    assert.equal(String(bob.get('t').root.value), '10');
});

test('a change by someone else ends a drag of a node, whose return would undo that change', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    ann.add({ ...structure(GraphElement, '1 2\n2 3'), id: 'g' });
    await deliver();
    let cancelled = 0;
    ann.app._nodeDrag = { graph: ann.get('g') };
    ann.app._cancelPointerInteraction = () => { cancelled++; ann.app._nodeDrag = null; };
    bob.do(() => { bob.get('g').color = '#ff0000'; });
    await deliver();
    assert.deepEqual([cancelled, ann.get('g').color], [1, '#ff0000']);
});

test('access that ended while the line was down is noticed when it comes back, a broken line is not that', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { clients: [ann] } = await openBoard(t, 1);
    for (const [status, expected] of [[200, ['connecting', ['next']]], [404, ['revoked', ['discarded']]], [401, ['revoked', ['discarded']]], [503, ['connecting', []]]]) {
        const boards = Object.assign(Object.create(CloudBoards.prototype), {
            app: ann.app, isCloudBoard: true, access: { userId: 'guest', shareToken: 'token' },
            activeBoard: { id: 'b1', role: 'editor' }, reconnectDelay: 1, _renderStatus() {},
            _api: async () => { if (status !== 200) throw Object.assign(new Error('No.'), { status }); return { ticket: 'next' }; }
        });
        const seen = [];
        const connection = boards.connection = { status: 'connecting', reconnect: ticket => seen.push(ticket), discardPending: () => seen.push('discarded') };
        await boards.reconnect(connection);
        t.mock.timers.tick(5);
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual([connection.status, seen], expected, status);
        assert.equal(boards.reconnectTimer === null, status !== 503, 'only a broken line is tried again');
        clearTimeout(boards.reconnectTimer);
    }
});

test('a cell goes on being written while someone else fills in another one', async t => {
    const { clients: [ann, bob] } = await openBoard(t, 2);
    const overlay = textBox(t);
    ann.add({ ...grid(2, 2), id: 'm' });
    await deliver();
    ann.app._editMatrixCell(ann.get('m'), 0, 0);
    overlay.type('mine');
    bob.do(() => { bob.get('m').data[1][1] = 'theirs'; bob.get('m').updateTextFromData(); });
    await deliver();
    assert.equal(overlay.value, 'mine');
    ann.app._finishInlineEditing();
    ann.app._autosave();
    ann.app.cloudBoards._flushPendingLocalChange(ann.connection);
    await deliver();
    for (const client of [ann, bob]) assert.deepEqual(client.get('m').data, [['mine', '01'], ['10', 'theirs']]);
});
