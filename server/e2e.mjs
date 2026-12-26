/**
 * End-to-end check of the Worker on this computer: `npm run test:cloud` in server/.
 * Starts `wrangler dev` with a throw-away D1 database and drives the API and the sync protocol like two browsers
 * would. Nothing touches Cloudflare.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';

const WRANGLER = process.env.WRANGLER || 'npx --yes wrangler@4.176.2';
const PORT = 8799;
const API = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'http://localhost:8080';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'whiteboard-e2e-'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

if (await fetch(API).then(() => true, () => false)) {
    console.error(`Port ${PORT} is in use. Stop the program using it (perhaps an earlier run) and try again.`);
    process.exit(1);
}

// ── Local Worker ────────────────────────────────────────────────────────────
const configFile = 'wrangler.local.toml';
const envFile = path.join(work, 'vars.env');
fs.writeFileSync(configFile, `${fs.readFileSync('wrangler.toml', 'utf8').replace(/\r/g, '')
    .replace(/^#.*\n/gm, '').replace(/^account_id.*\n/m, '').replace(/\[\[d1_databases\]\]\n(?:[^\n[][^\n]*\n?)*/, '')}
[[d1_databases]]
binding = "DB"
database_name = "whiteboard-metadata"
database_id = "00000000-0000-0000-0000-000000000000"
`);
fs.writeFileSync(envFile, [
    `TICKET_HASH_SECRET="${randomBytes(32).toString('hex')}"`,
    `ALLOWED_ORIGINS="${ORIGIN}"`
].join('\n'));
const run = args => `${WRANGLER} ${args} -c ${configFile} --persist-to "${work}"`;
const options = { shell: true, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' } };
const migration = spawnSync(run('d1 migrations apply whiteboard-metadata --local'), { ...options, encoding: 'utf8' });
assert.equal(migration.status, 0, migration.stdout + migration.stderr);
const log = fs.openSync(path.join(work, 'worker.log'), 'w');
const worker = spawn(run(`dev --port ${PORT} --ip 127.0.0.1 --env-file "${envFile}" --show-interactive-dev-session=false`),
    { ...options, stdio: ['ignore', log, log], detached: process.platform !== 'win32' });
function stopWorker() {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(worker.pid), '/t', '/f']);
    else try { process.kill(-worker.pid, 'SIGKILL'); } catch { /* already gone */ }
    fs.rmSync(configFile, { force: true });
}

for (const event of ['SIGINT', 'uncaughtException']) {
    process.on(event, error => { if (error instanceof Error) console.error(error); stopWorker(); process.exit(1); });
}

// ── Test client ─────────────────────────────────────────────────────────────
const SYNC_CODES = { ann: 'A'.repeat(25), bob: 'B'.repeat(25) };

async function api(user, route, method = 'GET', body) {
    const response = await fetch(API + route, {
        method, body: body && JSON.stringify(body),
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...(user && { Authorization: `Bearer ${SYNC_CODES[user]}` }) }
    });
    return { status: response.status, body: response.status === 204 ? null : await response.json().catch(() => null) };
}

class Client {
    constructor() {
        this.doc = new Y.Doc();
        this.elements = this.doc.getMap('elements');
        this.sent = this.acks = 0;
        this.synced = false;
        this.closed = null;
        this.peers = [];
        this.presence = [];
    }

    async open(id, ticket, headers = {}) {
        const socket = this.socket = new WebSocket(`ws://127.0.0.1:${PORT}/api/boards/${id}/connect?ticket=${ticket}`,
            { headers: { Origin: ORIGIN, ...headers } });
        socket.binaryType = 'arraybuffer';
        socket.onmessage = event => this.receive(event.data);
        socket.onclose = event => { this.closed = { code: event.code, reason: event.reason }; };
        this.doc.on('update', (update, origin) => { if (origin !== 'remote' && socket.readyState === 1) this.send(2, update); });
        await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('refused')); });
        this.send(0, Y.encodeStateVector(this.doc));
        this.sent = 0;
        assert.ok(await this.until(() => this.synced), 'initial sync');
        return this;
    }

    send(type, payload) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, 0);
        encoding.writeVarUint(encoder, type);
        encoding.writeVarUint8Array(encoder, payload);
        this.sent++;
        this.socket.send(encoding.toUint8Array(encoder));
    }

    receive(data) {
        if (typeof data === 'string') { this.text = data; return; }
        const decoder = decoding.createDecoder(new Uint8Array(data));
        while (decoding.hasContent(decoder)) {
            const kind = decoding.readVarUint(decoder);
            if (kind === 2) { this.acks++; continue; }
            if (kind === 1) {
                const value = JSON.parse(new TextDecoder().decode(decoding.readVarUint8Array(decoder)));
                if (value.peers) this.peers = value.peers;
                else this.presence.push(value);
                continue;
            }
            const type = decoding.readVarUint(decoder);
            const payload = decoding.readVarUint8Array(decoder);
            if (type === 0) continue;
            Y.applyUpdate(this.doc, payload, 'remote');
            if (type === 1) this.synced = true;
        }
    }

    sendPresence(value) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, 1);
        encoding.writeVarUint8Array(encoder, new TextEncoder().encode(JSON.stringify(value)));
        this.socket.send(encoding.toUint8Array(encoder));
    }

    put(record) {
        this.doc.transact(() => {
            const map = new Y.Map();
            for (const [key, value] of Object.entries(record)) {
                map.set(key, Array.isArray(value) ? `\u0000cpwb-array-v1:${JSON.stringify(value)}` : value);
            }
            this.elements.set(record.id, map);
        });
    }

    async until(condition, timeout = 10_000) {
        const end = Date.now() + timeout;
        while (!condition()) {
            if (Date.now() > end) return false;
            await sleep(10);
        }
        return true;
    }

    saved() { return this.until(() => this.acks === this.sent && !this.closed); }
}

const rect = id => ({ id, type: 'rectangle', shapeType: 'rectangle', x: 0, y: 0, width: 10, height: 10 });
const createBoard = async user => (await api(user, '/api/boards', 'POST', { title: 'Test' })).body.board.id;
const enter = async (id, link) => new Client().open(id, (await api(null, '/api/share/access', 'POST', { token: link.token })).body.ticket);
const connect = async (user, id) => {
    const { status, body } = await api(user, `/api/boards/${id}/connect-ticket`, 'POST', {});
    assert.equal(status, 200);
    return new Client().open(id, body.ticket);
};

const tests = {
    async 'two devices see each other and every update is acknowledged'() {
        const id = await createBoard('ann');
        const [a, b] = [await connect('ann', id), await connect('ann', id)];
        a.put(rect('r1'));
        assert.ok(await b.until(() => b.elements.has('r1')));
        a.doc.getMap('meta').set('camera', new Y.Map([['x', 0], ['y', 0], ['zoom', 1]]));
        a.send(2, Y.encodeStateAsUpdate(a.doc));            // a retry that changes nothing
        assert.ok(await a.saved());
        a.socket.send('ping');
        assert.ok(await a.until(() => a.text === 'pong'));
        a.socket.close(1000);
        assert.ok(await a.until(() => a.closed));
        assert.equal(a.closed.code, 1000);
    },
    async 'a board larger than one storage row survives compaction and reopening'() {
        const id = await createBoard('ann');
        const a = await connect('ann', id);
        for (let index = 0; index < 110; index++) {
            const points = Array.from({ length: 5000 }, (_, step) => ({ x: step * 1.234567, y: Math.random() * 1000 }));
            a.put({ id: `pen${index % 60}`, type: 'pen', x: 0, y: 0, width: 10, height: 10, strokeWidth: 2, points });
            if (index % 10 === 0) assert.ok(await a.saved(), JSON.stringify(a.closed));
        }
        assert.ok(await a.saved(), JSON.stringify(a.closed));
        const b = await connect('ann', id);
        assert.equal(b.elements.size, 60);
    },
    async 'images are accepted, unknown data is refused without harming the board'() {
        const id = await createBoard('ann');
        const a = await connect('ann', id);
        a.put({ id: 'img', type: 'image', x: 0, y: 0, width: 10, height: 10, src: `data:image/png;base64,${'A'.repeat(1_200_000)}` });
        const marks = Object.fromEntries(Array.from({ length: 10_000 }, (_, index) => [`${Math.floor(index / 100)},${index % 100}`, '#58a6f5']));
        a.put({ id: 'grid', type: 'matrix', x: 0, y: 0, width: 10, height: 10, rows: 100, cols: 100,
            data: Array.from({ length: 100 }, () => Array(100).fill('1')), highlights: marks });
        assert.ok(await a.saved(), JSON.stringify(a.closed));
        const bad = await connect('ann', id);
        bad.put({ ...rect('bad'), type: 'script' });
        assert.ok(await bad.until(() => bad.closed));
        assert.equal(bad.closed.code, 4001);
        a.put(rect('after'));
        assert.ok(await a.saved());
        assert.deepEqual([...(await connect('ann', id)).elements.keys()].sort(), ['after', 'grid', 'img']);
    },
    async 'only people with access can read or write'() {
        const id = await createBoard('ann');
        assert.equal((await api(null, `/api/boards/${id}`)).status, 401);
        assert.equal((await api('bob', `/api/boards/${id}`)).status, 404);
        assert.equal((await api('bob', `/api/boards/${id}/connect-ticket`, 'POST', {})).status, 404);
        const { ticket } = (await api('ann', `/api/boards/${id}/connect-ticket`, 'POST', {})).body;
        await new Client().open(id, ticket);
        await assert.rejects(new Client().open(id, ticket), 'a ticket works once');
    },
    async 'a share link is read-only and stops working when revoked'() {
        const id = await createBoard('ann');
        const { link } = (await api('ann', `/api/boards/${id}/links`, 'POST', { expiresInDays: 1 })).body;
        const [guest, forger] = [await enter(id, link), await enter(id, link)];
        forger.put(rect('forged'));
        assert.ok(await forger.until(() => forger.closed));
        assert.equal(forger.closed.code, 1008);
        await api('ann', `/api/boards/${id}/links/${link.id}`, 'DELETE');
        assert.ok(await guest.until(() => guest.closed));
        assert.equal(guest.closed.code, 4001);
        assert.equal((await api(null, '/api/share/access', 'POST', { token: link.token })).status, 404);
        assert.equal((await connect('ann', id)).elements.size, 0);
    },
    async 'an editing link lets others draw, until it is revoked'() {
        const id = await createBoard('ann');
        const { link } = (await api('ann', `/api/boards/${id}/links`, 'POST', { role: 'editor', expiresInDays: 1 })).body;
        const [ann, friend] = [await connect('ann', id), await enter(id, link)];
        friend.put(rect('theirs'));
        assert.ok(await friend.saved() && await ann.until(() => ann.elements.has('theirs')));
        friend.sendPresence({ name: 'Bob' });
        assert.ok(await ann.until(() => ann.peers.some(peer => peer.name === 'Bob' && peer.role === 'editor')));
        await api('ann', `/api/boards/${id}/links/${link.id}`, 'DELETE');
        assert.ok(await friend.until(() => friend.closed));
        assert.equal(friend.closed.code, 4001);
        ann.put(rect('mine'));
        assert.ok(await ann.saved(), 'the owner stays connected');
        assert.deepEqual([...(await connect('ann', id)).elements.keys()].sort(), ['mine', 'theirs']);
    },
    async 'cursors are relayed under an ID the server chose; share-link visitors only watch'() {
        const id = await createBoard('ann');
        const { link } = (await api('ann', `/api/boards/${id}/links`, 'POST', { expiresInDays: 1 })).body;
        const a = await connect('ann', id);
        const b = await connect('ann', id);
        const guest = await new Client().open(id, (await api(null, '/api/share/access', 'POST', { token: link.token })).body.ticket,
            { 'X-Whiteboard-User': 'ann' });            // the room must not believe the visitor's own headers
        a.sendPresence({ name: '  Ann\n<b> ' });
        assert.ok(await b.until(() => b.peers.some(peer => peer.name === 'Ann <b>')));
        const annId = b.peers.find(peer => peer.name).id;
        a.sendPresence({ x: 1.5, y: -2, id: 'forged' });
        assert.ok(await b.until(() => b.presence.length) && await guest.until(() => guest.presence.length));
        assert.deepEqual(b.presence, [{ id: annId, x: 1.5, y: -2 }]);
        assert.equal(a.presence.length, 0, 'not echoed');
        a.sendPresence({ x: 2e8, y: 0 });
        assert.ok(await b.until(() => b.presence.some(value => value.gone)), 'a cursor outside the board is hidden');
        guest.sendPresence({ x: 1, y: 1 });
        guest.sendPresence({ name: 'Owner' });
        for (let index = 0; index < 60; index++) a.sendPresence({ x: index, y: 0 });
        a.put(rect('r1'));
        assert.ok(await a.saved() && await b.until(() => b.elements.has('r1')), 'cursor traffic never blocks edits');
        assert.ok(b.presence.length < 40, `flood is thinned out (${b.presence.length})`);
        assert.ok(b.presence.every(value => value.id === annId));
        assert.equal(b.peers.find(peer => peer.role === 'viewer').name, '');
        a.socket.close();
        assert.ok(await b.until(() => b.peers.length === 1), 'leaving is announced');
        b.sendPresence({ x: 'no' });
        assert.ok(await b.until(() => b.closed));
        assert.equal(b.closed.code, 1003);
    },
    async 'deleting a board disconnects everyone'() {
        const id = await createBoard('ann');
        const a = await connect('ann', id);
        assert.equal((await api('ann', `/api/boards/${id}`, 'DELETE')).status, 204);
        assert.ok(await a.until(() => a.closed));
        assert.equal((await api('ann', `/api/boards/${id}`)).status, 404);
    },
    async 'nobody can create boards without end'() {              // last: afterwards this computer is over its limit
        const statuses = [];
        while (statuses.length < 31 && statuses.at(-1) !== 429) statuses.push((await api('bob', '/api/boards', 'POST', { title: 'Test' })).status);
        assert.equal(statuses.pop(), 429);
        assert.ok(statuses.length && statuses.every(status => status === 201));
    }
};

let failed = 0;
try {
    for (let attempt = 0; ; attempt++) {
        try { await fetch(API); break; } catch (error) {
            if (attempt > 120) throw new Error(`Worker did not start: ${fs.readFileSync(path.join(work, 'worker.log'), 'utf8')}`);
            await sleep(500);
        }
    }
    for (const [name, test] of Object.entries(tests)) {
        try { await test(); console.log(`ok   ${name}`); }
        catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
    }
} finally {
    stopWorker();
}
console.log(failed ? `${failed} failed` : 'All cloud checks passed.');
process.exit(failed ? 1 : 0);
