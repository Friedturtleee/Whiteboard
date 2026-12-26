import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

// The parts of the Worker runtime that a room uses, so its real code runs here.
registerHooks({
    resolve: (specifier, context, next) => specifier === 'cloudflare:workers'
        ? { url: 'data:text/javascript,export class DurableObject { constructor(ctx) { this.ctx = ctx; } }', shortCircuit: true }
        : next(specifier, context)
});
globalThis.WebSocketRequestResponsePair = class {};

const Y = await import('../server/node_modules/yjs/dist/yjs.mjs');
const { default: worker, WhiteboardRoom } = await import('../server/src/index.js');
const { consumeConnectTicket, getCurrentRole, handleApiRequest } = await import('../server/src/api.mjs');
const { getUserId } = await import('../server/src/auth.mjs');
const { validateWhiteboardElement } = await import('../js/core/WhiteboardElementValidation.js');
const { Camera } = await import('../js/canvas/Camera.js');
const { Presence } = await import('../js/network/Presence.js');

const box = { x: 0, y: 0, width: 10, height: 10 };
const rect = { ...box, id: 'r', type: 'rectangle' };

function openRoom(storage = new DatabaseSync(':memory:')) {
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
    const join = () => {
        let attachment = { userId: 'ann', role: 'owner', peerId: `p${sockets.length}`, rateWindowStartedAt: Date.now(), messageCount: 0 };
        const socket = {
            readyState: 1, closed: null, cursors: [],
            serializeAttachment(value) { attachment = value; },
            deserializeAttachment: () => attachment,
            send(data) { if (data[0] === 1) this.cursors.push(JSON.parse(new TextDecoder().decode(data.subarray(2)))); },
            close(code) { this.readyState = 3; this.closed = code; }
        };
        sockets.push(socket);
        return {
            socket,
            ask: () => room.webSocketMessage(socket, message([0, 0], new Uint8Array([0]))),
            update: update => room.webSocketMessage(socket, message([0, 2], update)),
            cursor: value => room.webSocketMessage(socket, message([1], new TextEncoder().encode(JSON.stringify(value))))
        };
    };
    const storedBytes = () => storage.prepare('SELECT TOTAL(LENGTH(data)) AS bytes FROM update_chunks').get().bytes;
    return { room, join, storage, storedBytes };
}

function message(header, payload) {
    let length = payload.length;
    for (; length > 127; length >>>= 7) header.push(length & 127 | 128);
    return new Uint8Array(Buffer.concat([Buffer.from([...header, length]), payload]));
}

/** A document whose changes are returned one by one, like the messages of a client. */
function editor(from = null) {
    const doc = new Y.Doc();
    if (from) Y.applyUpdate(doc, Y.encodeStateAsUpdate(from));
    let last;
    doc.on('update', update => { last = update; });
    return change => { doc.transact(() => change(doc.getMap('elements'), doc)); return last; };
}

function shared(value) {
    if (Array.isArray(value)) return Y.Array.from(value.map(shared));
    return value && typeof value === 'object' ? sharedMap(value, shared) : value;
}

function sharedMap(record, convert = value => value) {
    return new Y.Map(Object.entries(record).map(([key, value]) => [key, convert(value)]));
}

function quietly(t) {
    t.mock.method(console, 'warn', () => {});
    t.mock.method(console, 'error', () => {});
}

test('a room accepts everything the shared validator accepts', async () => {
    const path = Array.from({ length: 200 }, (_, index) => `${index + 1} ${index + 2}`).join('\n');
    const elements = [
        { ...box, id: 'e', type: 'matrix', rows: 100, cols: 100, data: Array.from({ length: 100 }, () => Array(100).fill(1e9)),
            highlights: Object.fromEntries(Array.from({ length: 10000 }, (_, index) => [`${Math.floor(index / 100)},${index % 100}`, '#58a6f5'])) },
        { ...box, id: 'e', type: 'tree', inputMode: 'rooted', inputText: `201\n${path}`, nodeValueOverrides: { [`r${'.0'.repeat(200)}`]: 1e9 } },
        { ...box, id: 'e', type: 'tree', inputText: '', _relOffsetX: undefined }
    ];
    const forms = {
        'shared types': shared,
        'plain values': sharedMap,
        'JSON text': data => sharedMap(data, value => value && typeof value === 'object' ? `\u0000cpwb-array-v1:${JSON.stringify(value)}` : value)
    };
    for (const element of elements) {
        validateWhiteboardElement(element);
        for (const [form, convert] of Object.entries(forms)) {
            const { join, room } = openRoom(), client = join();
            await client.update(editor()(map => map.set('e', convert(element))));
            assert.equal(client.socket.closed, null, `${element.type} as ${form}`);
            assert.equal(room.doc.getMap('elements').size, 1);
        }
    }
});

test('content that a board never shows is refused', async t => {
    quietly(t);
    const addListItem = map => Y.Array.prototype.push.call(map, ['x']);
    const hidden = {
        'list items among the elements': map => addListItem(map),
        'list items among the metadata': (map, doc) => addListItem(doc.getMap('meta')),
        'list items in an element': map => addListItem(map.get('r')),
        'formats in a text': map => map.get('r').get('label').format(0, 1, { bold: 'x' }),
        'attributes of a text': map => map.get('r').get('label').setAttribute('a', 'x'),
        'a second value of a field': (map, doc) => new Y.Item(Y.createID(doc.clientID, Y.getState(doc.store, doc.clientID)),
            null, null, null, null, map.get('r'), 'opacity', new Y.ContentAny(['x', 1])).integrate(doc._transaction, 0)
    };
    for (const [name, change] of Object.entries(hidden)) {
        const { join, storedBytes } = openRoom(), client = join(), edit = editor();
        await client.update(edit(map => map.set('r', sharedMap({ ...rect, label: new Y.Text('a') }))));
        assert.equal(client.socket.closed, null);
        const before = storedBytes();
        await client.update(edit(change));
        assert.equal(client.socket.closed, 4001, name);
        assert.equal(storedBytes(), before, name);
    }
});

test('replaced content is cleared away, and what stays in the stored document is limited', async t => {
    quietly(t);
    const megabytes = count => 'A'.repeat(count * 1_000_000);
    const images = openRoom(), painter = images.join(), edit = editor();
    for (let index = 0; index < 14; index++) {
        const image = { ...box, id: 'i', type: 'image', src: `data:image/png;base64,${megabytes(4)}` };
        await painter.update(edit(map => map.set('i', sharedMap(image))));
    }
    assert.equal(painter.socket.closed, null);
    assert.ok(images.storedBytes() < 10_000_000);

    // The name of a deleted field remains in the document for good, although the board looks empty.
    const names = openRoom(), client = names.join(), write = editor();
    for (let index = 0; index < 12 && !client.socket.closed; index++) {
        const name = megabytes(4.8) + index;
        await client.update(write(map => { map.set(name, 1); map.delete(name); }));
    }
    assert.equal(client.socket.closed, 4001);
    assert.ok(names.storedBytes() <= 50 * 1024 * 1024);
});

test('an update with missing parts never blocks later edits', async t => {
    quietly(t);
    const first = openRoom(), client = first.join(), edit = editor();
    await client.update(edit(map => map.set('r', sharedMap(rect))));
    for (let x = 1; x < 99; x++) await client.update(edit(map => map.get('r').set('x', x)));
    // The 100th update triggers compaction. Half of it depends on a change the room never received.
    const other = editor(first.room.doc);
    other(map => map.get('r').set('y', 1));
    const dependent = other(map => map.get('r').set('y', 2));
    await client.update(Y.mergeUpdates([edit(map => map.get('r').set('x', 100)), dependent]));
    assert.equal(client.socket.closed, 1012);

    const reopened = openRoom(first.storage), owner = reopened.join();
    assert.equal(reopened.room.doc.getMap('elements').get('r').get('x'), 100);
    await owner.update(editor(reopened.room.doc)(map => map.get('r').set('x', 7)));
    assert.equal(owner.socket.closed, null);

    const broken = reopened.join();
    await broken.update(dependent.slice(0, -1));
    assert.equal(broken.socket.closed, 1003);
    await owner.update(editor(reopened.room.doc)(map => map.get('r').set('x', 8)));
    assert.equal(owner.socket.closed, null);
});

test('a cursor beyond the board is hidden instead of ending the connection', async t => {
    const { join } = openRoom(), a = join(), b = join();
    await a.cursor({ x: 5, y: 5 });
    await a.cursor({ x: 1.2e8, y: 0 });
    assert.equal(a.socket.closed, null);
    assert.deepEqual(b.socket.cursors, [{ id: 'p0', x: 5, y: 5 }, { id: 'p0', gone: true }]);

    t.mock.timers.enable({ apis: ['setTimeout'] });
    const sent = [], camera = Object.assign(new Camera(), { zoom: 0.00001 });
    const presence = Object.assign(Object.create(Presence.prototype), {
        app: { camera, canvas: { getBoundingClientRect: () => ({ left: 0, top: 0 }) } },
        canSend: true, sentGone: true, peers: new Map([['p1', {}]]), send: value => sent.push(value)
    });
    for (const clientX of [500, 1280, 1290, 600]) {
        presence._moved({ clientX, clientY: 0 });
        t.mock.timers.tick(200);
    }
    assert.deepEqual(sent, [{ x: 50_000_000, y: 0 }, { gone: true }, { x: 60_000_000, y: 0 }]);
});

// ── Share links ─────────────────────────────────────────────────────────────

const BOARD = 'b'.repeat(32), ANN = 'A'.repeat(25), BOB = 'B'.repeat(25);
const annId = await getUserId(new Request('https://w.test', { headers: { Authorization: `Bearer ${ANN}` } }));

function openDatabase() {
    const database = new DatabaseSync(':memory:');
    for (const file of ['0001_boards.sql', '0002_links_that_edit.sql']) {
        database.exec(readFileSync(new URL(`../server/migrations/${file}`, import.meta.url), 'utf8'));
    }
    database.prepare('INSERT INTO boards (id, owner_user_id, title, created_at, updated_at) VALUES (?, ?, ?, 0, 0)').run(BOARD, annId, 'Board');
    const prepare = (sql, values = []) => {
        const statement = database.prepare(sql);
        const run = async () => /^\s*SELECT|\bRETURNING\b/.test(sql)
            ? { results: statement.all(...values), meta: { changes: 0 } }
            : { results: [], meta: { changes: Number(statement.run(...values).changes) } };
        return { bind: (...bound) => prepare(sql, bound), run, all: run, first: async () => (await run()).results[0] ?? null };
    };
    return { database, DB: { prepare, batch: statements => Promise.all(statements.map(statement => statement.run())) } };
}

/** The API with a real database. `room` collects what the room of the board is told. */
function openApi() {
    const { database, DB } = openDatabase();
    const room = [];
    const env = {
        DB, TICKET_HASH_SECRET: 's'.repeat(32), ALLOWED_ORIGINS: 'https://app.test',
        WHITEBOARD_ROOM: { idFromName: name => name, get: () => ({ fetch: async request => { room.push(request); return new Response(null, { status: 204 }); } }) }
    };
    const call = async (method, path, { code = ANN, body, address = '192.0.2.1' } = {}) => {
        const response = await handleApiRequest(new Request(`https://w.test/api/${path}`, {
            method, body: body && JSON.stringify(body),
            headers: { 'CF-Connecting-IP': address, ...(code && { Authorization: `Bearer ${code}` }) }
        }), env);
        return { status: response.status, ...(response.status === 204 ? {} : await response.json()) };
    };
    return { database, env, room, call };
}

test('the owner sees an active share link however many newer ones have ended', async () => {
    const { database, call } = openApi();
    const insert = database.prepare('INSERT INTO share_links (id, board_id, token_hash, expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    const link = (id, expires, revoked, created) => insert.run(id, BOARD, id.padStart(64, '0'), expires, revoked, created);
    const later = Date.now() + 86_400_000;
    link('active', later, null, 1);
    for (let index = 0; index < 60; index++) {
        link(`revoked${index}`, later, 5, 2);
        link(`expired${index}`, 5, null, 2);
    }
    assert.deepEqual((await call('GET', `boards/${BOARD}/links`)).links.map(({ id, role }) => [id, role]), [['active', 'viewer']]);
});

test('opening a board does not change its date', async () => {
    const { database, call } = openApi();
    assert.equal((await call('POST', `boards/${BOARD}/connect-ticket`, { body: {} })).status, 200);
    assert.equal(database.prepare('SELECT updated_at FROM boards WHERE id = ?').get(BOARD).updated_at, 0);
});

test('a link gives what it was made for and nothing else, until it is revoked', async () => {
    const { env, room, call } = openApi();
    const enter = async ticket => {
        const response = await worker.fetch(new Request(`https://w.test/api/boards/${BOARD}/connect?ticket=${ticket}`, {
            headers: { Origin: 'https://app.test', Upgrade: 'websocket' }
        }), env);
        return response.ok ? room.pop().headers.get('X-Whiteboard-Role') : response.status;
    };
    for (const role of ['editor', 'viewer']) {
        const { link } = await call('POST', `boards/${BOARD}/links`, { body: { role } });
        const access = () => call('POST', 'share/access', { code: null, body: { token: link.token } });
        const { board, ticket } = await access();
        assert.deepEqual(board, { id: BOARD, title: 'Board', role });
        assert.equal(await enter(ticket), role);

        const waiting = await access();
        assert.equal((await call('DELETE', `boards/${BOARD}/links/${link.id}`)).status, 204);
        assert.deepEqual(await room.pop().json(), { shareLinkId: link.id, all: false });
        assert.equal(await enter(waiting.ticket), 401);
        assert.equal((await access()).status, 404);
    }
    assert.equal((await call('POST', `boards/${BOARD}/links`, { body: { role: 'owner' } })).status, 400);
});

test('a link ends on its own when its time is over', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 1) });
    const { env, call } = openApi();
    for (const expiresInDays of [0, -1, 91, 'x']) {
        assert.equal((await call('POST', `boards/${BOARD}/links`, { body: { expiresInDays } })).status, 400, String(expiresInDays));
    }
    const { link } = await call('POST', `boards/${BOARD}/links`, { body: { role: 'editor', expiresInDays: 1 } });
    const access = () => call('POST', 'share/access', { code: null, body: { token: link.token } });
    const role = () => getCurrentRole(env, { boardId: BOARD, shareLinkId: link.id });
    t.mock.timers.tick(86_400_000 - 1);
    const { status, ticket } = await access();
    assert.deepEqual([status, await role()], [200, 'editor']);
    t.mock.timers.tick(1);
    assert.deepEqual([(await access()).status, await role(), await consumeConnectTicket(env, ticket, BOARD)], [404, null, null]);
    assert.deepEqual((await call('GET', `boards/${BOARD}/links`)).links, []);
});

test('nobody but the owner reaches a board, its links or its name', async () => {
    const { database, room, call } = openApi();
    const { link } = await call('POST', `boards/${BOARD}/links`, { body: { role: 'editor' } });
    const requests = [
        ['GET', ''], ['PATCH', '', { title: 'Mine' }], ['DELETE', ''], ['POST', '/connect-ticket', {}],
        ['GET', '/links'], ['POST', '/links', { role: 'editor' }], ['DELETE', `/links/${link.id}`]
    ];
    // A link is no sync code, and neither is the hash that the database keeps of one.
    for (const [code, status] of [[BOB, 404], [null, 401], [link.token, 401], [annId, 401], ['a'.repeat(25), 401]]) {
        for (const [method, path, body] of requests) {
            assert.equal((await call(method, `boards/${BOARD}${path}`, { code, body })).status, status, `${method} ${path}`);
        }
    }
    assert.equal((await call('GET', 'boards', { code: BOB })).boards.length, 0);
    assert.deepEqual([room.length, database.prepare('SELECT title FROM boards').get().title], [0, 'Board']);
    assert.equal(JSON.stringify(database.prepare('SELECT * FROM boards').all()).includes(ANN), false);
});

test('new boards are limited per network and day, however many sync codes there are', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 1, 12) });
    const { database, call } = openApi();
    const create = async (address, index = 0) =>
        (await call('POST', 'boards', { code: '0123456789ABCDEFGHJKMNPQR'.replace('0', index % 10), address, body: { title: 'New' } })).status;
    for (let index = 0; index < 30; index++) assert.equal(await create(`2001:db8:0:1::${index}`, index), 201);
    assert.equal(await create('2001:DB8:0:1:ffff:0:0:1'), 429);
    assert.equal(await create('2001:db8::1:0:0:0:1'), 429, 'the same network, written differently');
    assert.equal(await create('2001:db8:0:2::1'), 201);
    assert.equal(await create('192.0.2.7'), 201);
    assert.equal(JSON.stringify(database.prepare('SELECT * FROM board_creations').all()).includes('192.0.2.7'), false);

    t.mock.timers.tick(86_400_000);
    assert.equal(await create('2001:db8:0:1::1'), 201);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM board_creations').get().n, 1, 'yesterday is forgotten');
});

test('a sync code cannot have more than 500 boards, and a deleted one makes room', async () => {
    const { database, call } = openApi();
    const insert = database.prepare('INSERT INTO boards (id, owner_user_id, title, created_at, updated_at) VALUES (?, ?, ?, 0, 0)');
    for (let index = 1; index < 500; index++) insert.run(String(index).padStart(32, '0'), annId, 'Board');
    const create = async () => (await call('POST', 'boards', { body: { title: 'One more' } })).status;
    assert.equal(await create(), 409);
    assert.equal((await call('DELETE', `boards/${BOARD}`)).status, 204);
    assert.equal(await create(), 201);
});

test('a database that does not answer is no mistake of the client', async t => {
    quietly(t);
    const { room, join } = openRoom();
    const ann = join(), edit = editor();
    room.env = { DB: { prepare: () => { throw new Error('D1 is unavailable'); } } };
    room.roleCache = new WeakMap();
    await ann.update(edit(elements => elements.set('r', sharedMap(rect))));
    assert.equal(ann.socket.closed, 1011);          // the client tries again; after three 1003 it gives up
});

test('a room goes on from what is stored some time after a write has failed', async t => {
    quietly(t);
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const { room, join, storage } = openRoom();
    const ann = join(), edit = editor();
    await ann.update(edit(elements => elements.set('r', sharedMap(rect))));
    storage.exec('CREATE TRIGGER full BEFORE INSERT ON update_chunks BEGIN SELECT RAISE(ABORT, \'disk is full\'); END');
    await ann.update(edit(elements => elements.set('lost', sharedMap({ ...rect, id: 'lost' }))));
    assert.equal(ann.socket.closed, 1011);
    const connect = async () => (await room.fetch(new Request('https://room/', { headers: { Upgrade: 'websocket' } }))).status;
    storage.exec('DROP TRIGGER full');
    assert.equal(await connect(), 503);
    t.mock.timers.tick(31_000);
    assert.notEqual(await connect(), 503);
    assert.deepEqual([...room.doc.getMap('elements').keys()], ['r']);
});

test('a room that visitors have filled still lets its owner in, and connections that have ended do not count', async context => {
    const { room, join } = openRoom();
    let accepted;
    room.ctx.acceptWebSocket = () => { accepted = true; };
    globalThis.WebSocketPair = class { 0 = {}; 1 = {}; };
    context.after(() => delete globalThis.WebSocketPair);
    const connect = async role => {
        accepted = false;
        const person = role === 'owner' ? { 'X-Whiteboard-User': 'ann' } : { 'X-Whiteboard-Share': 'link' };
        const headers = { Upgrade: 'websocket', 'X-Whiteboard-Board': BOARD, 'X-Whiteboard-Role': role, ...person };
        const response = await room.fetch(new Request('https://room/', { headers })).catch(() => null);      // Node has no status 101
        return accepted || response.status;
    };
    const people = Array.from({ length: 50 }, join);
    assert.deepEqual([await connect('editor'), await connect('viewer'), await connect('owner')], [429, 429, true]);
    people.push(...Array.from({ length: 5 }, join));
    assert.equal(await connect('owner'), 429);
    for (const { socket } of people.slice(0, 6)) socket.readyState = 2;
    assert.equal(await connect('viewer'), true);
});

test('the whole board is sent once per connection, however often somebody asks', async t => {
    quietly(t);
    const { join } = openRoom(), ann = join(), visitor = join();
    await ann.update(editor()(map => map.set('r', sharedMap(rect))));
    let answers = 0;
    visitor.socket.send = () => { answers++; };
    await visitor.ask();
    assert.deepEqual([answers, visitor.socket.closed], [1, null]);
    await visitor.ask();
    assert.deepEqual([answers, visitor.socket.closed, ann.socket.closed], [1, 1008, null]);
});

test('the regular check of access asks the database once per link, and still ends every connection of one that is over', async () => {
    const { room } = openRoom(), asked = [];
    const roles = { good: 'viewer', over: null };
    room.env = { DB: { prepare: () => ({ bind: (...values) => ({ first: async () => { asked.push(values[0]); return { role: roles[values[0]] }; } }) }) } };
    const sockets = ['good', 'over'].flatMap(shareLinkId => Array.from({ length: 30 }, () => ({
        closed: null, deserializeAttachment: () => ({ boardId: BOARD, shareLinkId, role: 'viewer' }), close(code) { this.closed = code; }
    })));
    room.ctx.getWebSockets = () => sockets;
    room.ctx.storage.setAlarm = async () => {};
    await room.alarm();
    assert.deepEqual(asked.sort(), ['good', 'over']);
    assert.deepEqual([...new Set(sockets.map(socket => socket.closed))], [null, 4001]);
});

test('a share link visitor cannot pass as the owner', async () => {
    const { env, room, call } = openApi();
    const { link } = await call('POST', `boards/${BOARD}/links`, { body: {} });
    const { ticket } = await call('POST', 'share/access', { code: null, body: { token: link.token } });
    await worker.fetch(new Request(`https://w.test/api/boards/${BOARD}/connect?ticket=${ticket}`, {
        headers: { Origin: 'https://app.test', Upgrade: 'websocket', 'X-Whiteboard-User': annId, 'X-Whiteboard-Role': 'owner' }
    }), env);
    assert.deepEqual(Object.fromEntries(room[0].headers), {
        upgrade: 'websocket', 'x-whiteboard-board': BOARD, 'x-whiteboard-role': 'viewer', 'x-whiteboard-share': link.id
    });
});
