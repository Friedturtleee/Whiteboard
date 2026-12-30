// What is kept outside the running app: offline copy, stored boards, backups, exported files, and the tools around them.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AutosaveModule } from '../js/app/Autosave.js';
import { BackupModule } from '../js/app/Backup.js';
import { LocalBoardsModule } from '../js/app/LocalBoards.js';
import { OtherTabsModule } from '../js/app/OtherTabs.js';
import { installAppModules } from '../js/app/index.js';
import { AutosaveStore, isLargeBoardNote } from '../js/core/AutosaveStore.js';
import { withStore } from '../js/core/BrowserDatabase.js';
import { FIRST_BOARD_KEY, LocalBoardIndex } from '../js/core/LocalBoardIndex.js';
import { Serializer, buildElement } from '../js/core/Serializer.js';
import { deleteLargeBoard, readBoard, readLargeBoard, writeLargeBoard } from '../js/core/StoredBoard.js';
import { summarizeResult } from '../js/import/ExternalBridge.js';
import { ImportService, createDefaultRegistry } from '../js/import/index.js';
import { translateText } from '../js/ui/I18n.js';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const settle = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
const rect = (id, x = 0) => ({ type: 'rectangle', id, x, y: 0, width: 10, height: 10 });
const stored = (...elements) => JSON.stringify({ version: 1, elements });

// ── A browser's storage ─────────────────────────────────────────────────

class MemoryStorage {
    constructor(limit = Infinity) { Object.assign(this, { map: new Map(), limit }); }
    get length() { return this.map.size; }
    key(index) { return [...this.map.keys()][index] ?? null; }
    getItem(key) { return this.map.get(key) ?? null; }
    setItem(key, value) {
        if (value.length > this.limit) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
        this.map.set(key, String(value));
    }
    removeItem(key) { this.map.delete(key); }
}

/** Just enough IndexedDB for js/core/BrowserDatabase.js. `frozen`: the page is closing, no answer arrives any more. */
const database = {
    stores: new Map(), committed: 0, frozen: false, broken: false,
    open() {
        if (this.broken) throw new Error('damaged');
        const result = { objectStoreNames: { contains: name => this.stores.has(name) }, createObjectStore: name => this.stores.set(name, new Map()), transaction: name => this.transaction(name) };
        const request = { result };
        setImmediate(() => { request.onupgradeneeded(); request.onsuccess(); });
        return request;
    },
    transaction(name) {
        const records = this.stores.get(name), copy = value => value && { ...value, ...(value.files && { files: structuredClone(value.files) }) };
        const matching = range => [...records.keys()].filter(key => typeof range === 'string' ? key === range : key >= range.lower && key <= range.upper).sort();
        const store = {
            put: value => { records.set(value.key, copy(value)); return {}; },
            get: key => ({ result: copy(records.get(key)) }),
            getAll: range => ({ result: matching(range).map(key => copy(records.get(key))) }),
            delete: range => { for (const key of matching(range)) records.delete(key); return {}; }
        };
        const transaction = { objectStore: () => store, commit: () => { this.committed++; } };
        if (!this.frozen) setImmediate(() => transaction.oncomplete());
        return transaction;
    }
};

const locks = { last: Promise.resolve(), request(_name, run) { return this.last = this.last.catch(() => {}).then(run); } };
const globals = {
    indexedDB: database, IDBKeyRange: { bound: (lower, upper) => ({ lower, upper }) }, navigator: { userAgent: 'Chrome', locks },
    localStorage: new MemoryStorage(), sessionStorage: new MemoryStorage(), confirm: () => false
};
for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

/** Forget everything the browser has stored. */
function newBrowser({ limit } = {}) {
    globalThis.localStorage = new MemoryStorage(limit);
    globalThis.sessionStorage = new MemoryStorage();
    for (const records of database.stores.values()) records.clear();
    Object.assign(database, { committed: 0, frozen: false, broken: false });
}

/** One tab: the modules that store boards, on an app without a screen. */
function openTab() {
    class Tab {}
    installAppModules(Tab, [AutosaveModule, BackupModule, LocalBoardsModule, OtherTabsModule]);
    const none = () => {};
    const tab = Object.assign(Object.create(Tab.prototype), {
        elements: [], camera: { x: 0, y: 0, zoom: 1 }, toasts: [], autosaveStore: new AutosaveStore(), localBoards: new LocalBoardIndex({ session: new MemoryStorage() }),
        history: { clear: none }, selectionManager: { clear: none, selectedElements: [] }, renderer: { markDirty: none }, layerManager: { _reindex: none }, toolbar: { setTool: none },
        _keepOpenEdits: none, _updateConnectedLines: none, _updateHistoryButtons: none, _refreshUI: none, _updatePanels: none, _initCamera: none, _scheduleBackup: none,
        _requestPersistentStorage: none, _activePointerId: null, _toast(text) { this.toasts.push(text); }
    });
    Object.defineProperties(tab, { _updateBoardName: { value: none }, _setAutosaveStatus: { value: none } });
    tab.autosaveKey = tab.localBoards.keyOf(tab.localBoards.currentId);
    tab._tryLoadAutosave();
    tab.draw = (...ids) => { tab.elements.push(...ids.map(id => buildElement(rect(id)))); };
    return tab;
}
const titles = tab => tab.localBoards.list().map(board => tab._boardTitle(board));

// ── Large boards ────────────────────────────────────────────────────────

test('a large board is stored in pieces small enough to survive a page that closes', async () => {
    newBrowser();
    const text = '圖'.repeat(100_000), key = 'board';
    await writeLargeBoard(key, text);
    assert.equal(database.committed, 1, 'without commit() a closing page loses the write');
    // Chrome keeps values above 64 KB elsewhere, and only in the background.
    for (const piece of database.stores.get('snapshots').values()) assert.ok(JSON.stringify(piece).length * 2 < 64 * 1024);
    await writeLargeBoard('board_2', 'other');
    assert.equal(await readLargeBoard(key), text);
    await writeLargeBoard(key, 'small');
    assert.equal(await readLargeBoard(key), 'small', 'nothing is left of the longer one');
    await deleteLargeBoard(key);
    assert.deepEqual([await readLargeBoard(key), await readLargeBoard('board_2')], [null, 'other']);
});

test('a large board stored by an earlier version still opens', async () => {
    newBrowser();
    const text = stored(rect('a'));
    await withStore('snapshots', 'readwrite', store => store.put({ key: 'board', text, savedAt: 1 }));
    new AutosaveStore().markLarge('board');
    assert.equal(await readBoard('board'), text);
    localStorage.setItem('damaged', '{"elements":[');
    assert.equal(await readBoard('damaged'), '{"elements":[', 'damaged data is handed over as it is');
});

test('closing a tab right after an edit tells the other tabs that a large board changed', async () => {
    newBrowser({ limit: 300 });
    const tab = openTab();
    tab.draw('a', 'b', 'c', 'd');
    assert.ok(tab._flushAutosave() && await tab._largeBoardSave);
    const note = localStorage.getItem(tab.autosaveKey);
    await settle(5);
    tab.draw('last');
    database.frozen = true;
    tab._flushAutosave({ closing: true });
    await settle(5);
    database.frozen = false;
    assert.notEqual(localStorage.getItem(tab.autosaveKey), note);
    assert.match(await readBoard(tab.autosaveKey), /"last"/);
});

// ── Boards ──────────────────────────────────────────────────────────────

test('what is drawn on a board with a damaged autosave becomes its own board when another one is opened', async () => {
    newBrowser();
    localStorage.setItem(FIRST_BOARD_KEY, '{"elements":[{"type":');
    const tab = openTab();
    const second = tab.localBoards.add('two');
    tab.draw('work');
    await tab._switchLocalBoard(second.id);
    assert.equal(tab.localBoards.currentId, second.id);
    assert.deepEqual(titles(tab), ['白板 1', 'two', '白板 1 (2)'].map(title => title.replace('白板', translateText('白板', 'en'))));
    assert.match(localStorage.getItem(tab.localBoards.keyOf(tab.localBoards.list()[2].id)), /"work"/);
    assert.equal(localStorage.getItem(FIRST_BOARD_KEY), '{"elements":[{"type":', 'the damaged original stays');
    // Looking at the damaged board again without drawing leaves nothing behind.
    await tab._switchLocalBoard('first');
    await tab._switchLocalBoard(second.id);
    assert.equal(titles(tab).length, 3);
});

test('without room for that drawing the board stays open', async () => {
    newBrowser();
    localStorage.setItem(FIRST_BOARD_KEY, '{');
    const tab = openTab(), second = tab.localBoards.add('two');
    tab.draw('work');
    tab._storeNewBoard = async () => { throw new Error('full'); };
    await tab._switchLocalBoard(second.id);
    assert.deepEqual([tab.localBoards.currentId, tab.elements.length], ['first', 1]);
});

// ── Backup ──────────────────────────────────────────────────────────────

/** A folder the user could have picked. `write` runs while a file is being written. */
function folder() {
    const files = new Map();
    const handle = {
        files, write: async () => {}, queryPermission: async () => 'granted',
        async getFileHandle(name, { create } = {}) {
            if (!files.has(name) && !create) throw Object.assign(new Error(name), { name: 'NotFoundError' });
            let text = '';
            return { createWritable: async () => ({ write: async part => { text += part; await handle.write(); }, close: async () => { files.set(name, text); } }) };
        },
        removeEntry: async name => { files.delete(name); }
    };
    return handle;
}

/** A tab that continues the automatic backup into `handle`. */
async function backupTab(handle) {
    globalThis.window = { showDirectoryPicker: async () => handle };
    const tab = openTab();
    await tab._initBackup();
    return tab;
}

test('two tabs write one file for each board, not two', async () => {
    newBrowser();
    const handle = folder(), first = await backupTab(handle);
    first.localBoards.update('first', { title: 'one' });
    first.draw('a');
    await first._chooseBackupFolder();
    const second = await backupTab(handle);
    assert.equal(second._backupState, 'on');
    const board = first.localBoards.add('two');
    localStorage.setItem(first.localBoards.keyOf(board.id), stored(rect('b')));
    await Promise.all([first._runBackup(), second._runBackup()]);
    assert.deepEqual([...handle.files.keys()].sort(), ['one.json', 'two.json']);
    localStorage.setItem(first.localBoards.keyOf(board.id), stored(rect('later')));
    await second._runBackup();
    assert.match(handle.files.get('two.json'), /later/);
});

test('a stopped backup stays off: during a run, at the next visit and in other tabs', async () => {
    newBrowser();
    const handle = folder(), tab = await backupTab(handle);
    tab.draw('a');
    await tab._chooseBackupFolder();
    const other = await backupTab(handle);
    tab.draw('b');
    let stopped;
    handle.write = async () => { stopped ??= tab._stopBackup(); };
    await tab._runBackup();
    await stopped;
    assert.equal(tab._backupState, 'off');
    assert.equal((await backupTab(handle))._backupState, 'off');
    await other._runBackup();
    assert.equal(other._backupState, 'off');
    assert.equal((await backupTab(handle))._backupState, 'off');
});

test('a browser database that cannot be read is no reason to report a backup nobody set up', async t => {
    t.mock.method(console, 'warn', () => {});
    newBrowser();
    const handle = { ...folder(), queryPermission: async () => { throw new Error('gone'); } };
    const saved = await backupTab(handle);
    await saved._chooseBackupFolder();
    assert.deepEqual((await backupTab(handle)).toasts, ['自動備份失敗，請確認資料夾還在，並重新選擇。']);
    const tab = openTab();
    tab._savedBackup = async () => { throw new Error('damaged'); };
    await tab._initBackup();
    assert.deepEqual([tab._backupState, tab.toasts], ['off', []]);
});

test('a board that cannot be restored does not keep out the others in the same file', async () => {
    newBrowser();
    const tab = openTab(), bad = { ...rect('m'), width: 1e12 };
    const boards = [['A', rect('a')], ['B', bad], ['C', rect('c')]].map(([title, element]) => ({ title, data: { elements: [element] } }));
    const text = JSON.stringify({ kind: 'cp-whiteboard-backup', version: 1, boards });
    tab._switchLocalBoard = async () => {};
    assert.equal(await tab._restoreBackup([new File([text], 'backup.json')]), 2);
    assert.deepEqual(titles(tab).slice(1), ['A', 'C']);
    assert.match(tab.toasts[0], /^沒有還原：\nB: ./);
});

test('a backup dropped on the board adds its boards instead of being refused', async () => {
    newBrowser();
    const tab = openTab();
    tab._switchLocalBoard = async () => {};
    const service = new ImportService(tab, createDefaultRegistry(), {});
    const text = JSON.stringify({ kind: 'cp-whiteboard-backup', version: 1, boards: [{ title: 'A', data: { elements: [rect('a')] } }] });
    const result = await service.import(new File([text], 'backup.json'));
    assert.deepEqual([result.ok, summarizeResult(result)], [true, { mode: 'backup', importer: undefined, count: 0, elementIds: [], alternatives: [] }]);
    assert.deepEqual(titles(tab).slice(1), ['A']);
});

// ── Exported files ──────────────────────────────────────────────────────

test('an exported board is no larger than its autosave', async t => {
    let blob;
    t.mock.method(URL, 'createObjectURL', value => { blob = value; return 'blob:x'; });
    t.mock.method(URL, 'revokeObjectURL', () => {});
    globalThis.document = { createElement: () => ({ click() {} }) };
    const tab = openTab();
    tab.draw('a', 'b');
    Serializer.exportJSON(tab);
    delete globalThis.document;
    assert.equal(await blob.text(), JSON.stringify(tab._buildSnapshot()));
});

test('a file that is too large to import says where it can be opened, in both languages', async () => {
    const error = await Serializer.importJSON({}, { size: 26 * 1024 * 1024 }).catch(reason => reason);
    assert.match(error.message, /25 MB.*備份與還原/);
    assert.doesNotMatch(translateText(`匯入失敗：${error.message}`, 'en'), /\p{Script=Han}/u);
});

// ── Offline copy (sw.js) ────────────────────────────────────────────────

/** The service worker with a server behind it: `server.files` maps a path to its text, null cuts the connection. */
function serviceWorker(server) {
    const origin = 'https://board.test', handlers = {}, kept = new Map();
    const urlOf = request => new URL(request.url ?? request, `${origin}/`).href;
    const fetch = async (request, { cache = request.cache } = {}) => {
        const url = new URL(urlOf(request)), text = server.files[url.pathname];
        server.asked.push([url.pathname, cache].join(' '));
        if (text == null) throw new TypeError('Failed to fetch');
        if (text.type) return text;
        return new Response(text, { headers: { 'last-modified': new Date(server.published).toUTCString() } });
    };
    const cache = {
        match: async request => kept.get(urlOf(request))?.clone(),
        put: async (request, response) => { kept.set(urlOf(request), response); },
        delete: async request => kept.delete(urlOf(request)),
        keys: async () => [...kept.keys()].map(url => ({ url })),
        addAll: async urls => { const all = await Promise.all(urls.map(async url => [url, await fetch(url)])); for (const [url, response] of all) kept.set(url, response); }
    };
    const self = { registration: { scope: `${origin}/` }, location: { origin }, clients: { claim: async () => {} }, skipWaiting() {}, addEventListener: (type, run) => { handlers[type] = run; } };
    vm.runInNewContext(read('sw.js'), { self, caches: { open: async () => cache, match: cache.match, keys: async () => [] }, fetch, URL, Set, Date });
    const fire = async (type, data) => {
        const waiting = [];
        let answer = null;
        handlers[type]({ ...data, waitUntil: promise => waiting.push(promise), respondWith: promise => { answer = promise; } });
        const response = await Promise.resolve(answer).catch(error => error);
        await Promise.all(waiting);
        return response;
    };
    return {
        get: (path, options = {}) => fire('fetch', { request: { method: 'GET', headers: new Headers(), url: new URL(path, origin).href, mode: 'cors', cache: 'default', ...options } }),
        open() { return this.get('/', { mode: 'navigate' }); },
        started: version => fire('message', { data: { all: ['js/a.js', 'js/b.js', 'js/lazy.js'], version: `?v=${version}`, published: server.published } })
    };
}
const textOf = async response => response.text ? response.text() : response.message;

test('an update that is cut off leaves the offline copy as it was; a complete one replaces all of it', async () => {
    const publish = number => ({ '/': `page ${number}`, '/js/a.js': `a${number}`, '/js/b.js': `b${number}`, '/js/lazy.js': `lazy${number}` });
    const server = { files: publish(1), published: 1000, asked: [] }, worker = serviceWorker(server);
    const offline = async version => { server.files = {}; return Promise.all([worker.open(), worker.get(`/js/a.js?v=${version}`), worker.get(`/js/b.js?v=${version}`), worker.get(`/js/lazy.js?v=${version}`)].map(async item => textOf(await item))); };
    await worker.open();
    await worker.get('/js/a.js?v=1');
    await worker.started(1);
    assert.deepEqual(await offline(1), ['page 1', 'a1', 'b1', 'lazy1']);

    Object.assign(server, { files: { ...publish(2), '/js/b.js': null }, published: 2000 });
    assert.equal(await textOf(await worker.open()), 'page 2');
    await worker.get('/js/a.js?v=2');
    await worker.started(2);
    assert.deepEqual(await offline(1), ['page 1', 'a1', 'b1', 'lazy1']);

    server.files = publish(2);
    await worker.started(2);
    assert.deepEqual(await offline(2), ['page 2', 'a2', 'b2', 'lazy2']);
    assert.equal(await textOf(await worker.get('/js/a.js?v=1')), 'Failed to fetch', 'the old files are gone');
});

test('files that are downloaded again reach the server and replace what was kept', async () => {
    const server = { files: { '/js/a.js': 'outdated' }, published: 1000, asked: [] }, worker = serviceWorker(server);
    await worker.get('/js/a.js?v=1');
    server.files['/js/a.js'] = 'right';
    assert.equal(await textOf(await worker.get('/js/a.js?v=1')), 'outdated');
    assert.equal(await textOf(await worker.get('/js/a.js?v=1', { cache: 'reload' })), 'right');
    assert.equal(await textOf(await worker.get('/js/a.js?v=1')), 'right');
    assert.deepEqual(server.asked, ['/js/a.js default', '/js/a.js reload']);
});

test('an error page is never kept in place of a font', async () => {
    const hidden = { type: 'opaque', ok: false, clone() { return this; } }, server = { files: { '/css2': hidden }, published: 1000, asked: [] };
    const worker = serviceWorker(server), url = 'https://fonts.googleapis.com/css2?family=X';
    await worker.get(url, { mode: 'no-cors' });
    server.files['/css2'] = 'font';
    assert.equal(await textOf(await worker.get(url)), 'font');
    // The worker can only tell when it may read the status.
    for (const [link] of read('index.html').matchAll(/<link [^>]*fonts\.googleapis\.com[^>]*>/g)) assert.match(link, /crossorigin/);
    assert.match(read('js/core/WebFonts.js'), /crossOrigin = 'anonymous'/);
});

// ── Start and error screen (index.html) ─────────────────────────────────

/** Runs the startup script of index.html with a page that records what happens to it. */
function startPage({ session = new MemoryStorage() } = {}) {
    const elements = {}, listeners = {}, page = { elements, listeners, session, reloads: 0, messages: [], questions: [], downloads: [] };
    const element = id => ({ id, style: {}, classList: { add() {} }, listeners: {}, addEventListener(type, run) { this.listeners[type] = run; }, remove() {}, focus() {},
        click() { if (this.download) page.downloads.push(this.download); } });
    const [source] = [...read('index.html').matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]).filter(text => text.includes('REFRESHED_KEY ='));
    const context = vm.createContext({
        document: {
            readyState: 'complete', fonts: { ready: Promise.resolve(), load: async () => [] }, querySelectorAll: () => [], body: { appendChild(script) { page.script = script; } },
            getElementById: id => elements[id] ??= element(id), createElement: element
        },
        WHITEBOARD_FILES: { app: 'js/app.js', all: ['js/app.js'], version: '' }, sessionStorage: session, localStorage,
        location: { hostname: 'board.test', protocol: 'https:', reload() { page.reloads++; } },
        navigator: { language: 'zh-TW', onLine: true, serviceWorker: { register: async () => {}, controller: { postMessage: data => page.messages.push(data) } } },
        fetch: async () => new Response(''), addEventListener: (type, run) => { listeners[type] = run; }, setTimeout: run => setImmediate(run), clearTimeout() {},
        confirm: text => { page.questions.push(text); return true; }, URL: { createObjectURL: () => 'blob:x' }, Blob, load: path => import(`../${path}`)
    });
    context.window = context;
    vm.runInContext(source.replaceAll('await import(', 'await load('), context);
    return Object.assign(page, {
        window: context,
        throws: () => listeners.error({ message: 'boom', filename: 'js/app.js', target: context })
    });
}

test('an app that fails late in its start is reloaded once; then the error screen appears', async () => {
    newBrowser();
    const first = startPage();
    first.window.appInstance = {};                         // set early by the App constructor
    first.throws();
    first.script.onload();                                 // fires for a module that threw as well
    await settle(20);
    assert.equal(first.reloads, 1);
    const second = startPage({ session: first.session });
    second.window.appInstance = {};
    second.throws();
    second.script.onload();
    await settle(20);
    assert.deepEqual([second.reloads, second.elements['error-overlay'].style.display], [0, 'flex']);

    const third = startPage({ session: first.session });
    third.window.appInstance = third.window.__whiteboard = { firstPicture: async () => {} };
    third.script.onload();
    assert.equal(third.session.length, 0, 'after a good start the next failure may reload again');
    assert.equal(third.messages.length, 1, 'and the worker keeps this version for offline use');
});

test('the error screen deletes the board that was open and no other, after saving its data as a file', async () => {
    newBrowser();
    const boards = new LocalBoardIndex(), second = boards.add('two'), key = boards.keyOf(second.id);
    localStorage.setItem(FIRST_BOARD_KEY, stored(rect('a')));
    localStorage.setItem(key, stored(rect('b')));
    boards.setCurrent(second.id);
    const page = startPage();
    page.window.appInstance = {};
    page.elements['err-clear-reload'].listeners.click();
    await settle(50);
    assert.deepEqual([localStorage.getItem(key), localStorage.getItem(FIRST_BOARD_KEY)], [null, stored(rect('a'))]);
    assert.deepEqual([page.downloads, page.reloads, page.window.appInstance._skipAutosave], [['two.json'], 1, true]);
    assert.match(page.questions[0], /「two」/);
});

test('the page for missing addresses works at any depth', () => {
    const links = [...read('404.html').matchAll(/href="([^"]+)"/g)].map(match => match[1]);
    assert.ok(links.length > 1);
    for (const link of links) assert.match(link, /^\//);
});

// ── Tools ───────────────────────────────────────────────────────────────

test('the dev server survives odd addresses and serves nothing it should hide', async t => {
    const probe = http.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const free = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    const child = spawn(process.execPath, [fileURLToPath(new URL('../dev-server.mjs', import.meta.url)), String(free)], { stdio: ['ignore', 'pipe', 'inherit'] });
    t.after(() => child.kill());
    const [, port] = /localhost:(\d+)/.exec(await new Promise(resolve => child.stdout.once('data', resolve)));     // the next one if another program was faster
    const status = (path, host = 'localhost') => new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path, headers: { host: `${host}:${port}` } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject);
    });
    assert.equal(await status('/%00'), 400);
    assert.deepEqual(await Promise.all(['/', '/js/app.js', '/no/such/page'].map(path => status(path))), [200, 200, 404]);
    for (const path of ['/server/wrangler.toml', '/SERVER/wrangler.toml', '/server::$INDEX_ALLOCATION/wrangler.toml']) {
        assert.ok([403, 404].includes(await status(path)), path);
    }
    assert.equal(await status('/', 'elsewhere.example'), 403, 'another site must not read the files through its own name');
});

test('the upload script refuses files with an unfinished merge', { skip: process.platform !== 'win32' }, t => {
    const folder = mkdtempSync(join(tmpdir(), 'whiteboard-upload-'));
    t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
    const git = (args, input) => spawnSync('git', args, { cwd: folder, encoding: 'utf8', input }).stdout.trim();
    const upload = () => spawnSync('cmd.exe', ['/d', '/c', '.\\upload-to-github.cmd'], { cwd: folder, encoding: 'utf8', input: '\r\n' }).stdout;
    copyFileSync(new URL('../upload-to-github.cmd', import.meta.url), join(folder, 'upload-to-github.cmd'));
    writeFileSync(join(folder, 'app.js'), ['<<<<<<< HEAD', 'mine', '=======', 'theirs', '>>>>>>> other', ''].join('\r\n'));
    git(['init', '-q', '-b', 'main']);
    const id = git(['hash-object', '-w', 'app.js']);
    git(['update-index', '--index-info'], [1, 2, 3].map(stage => `100644 ${id} ${stage}\tapp.js\n`).join(''));
    assert.match(upload(), /merge is not finished[\s\S]*app\.js[\s\S]*NOT UPLOADED/);
    git(['add', 'app.js']);                                // marked as solved, but both versions are still in it
    assert.match(upload(), /both versions[\s\S]*NOT UPLOADED/);
    assert.equal(git(['rev-list', '--all']), '', 'nothing was committed');
});

for (const [name, limit] of [['small', Infinity], ['large', 3000]]) {
    test(`two tabs that save a ${name} board at the same moment both keep their work`, async () => {
        newBrowser({ limit });
        const first = openTab(), later = tab => { tab._autosave = () => { tab.saveAgain = true; }; };
        first.draw('base', ...(limit === Infinity ? [] : Array.from({ length: 30 }, (_, number) => `filler${number}`)));
        const save = async tab => { tab.saveAgain = false; tab._flushAutosave(); await tab._largeBoardSave; };
        await save(first);
        const second = openTab();
        await second.restoring;
        [first, second].forEach(later);
        first.draw('from-first');
        second.draw('from-second');
        // A save by another process shows up a moment later.
        const { read } = second.autosaveStore, before = localStorage.getItem(first.autosaveKey);
        second.autosaveStore.read = () => before;
        const saves = [save(first), save(second)];
        second.autosaveStore.read = read;
        await Promise.all(saves);
        // Each tab follows what the other one stored, and stores what is still missing there.
        for (let round = 0; round < 3; round++) for (const tab of [first, second]) {
            await tab._followOtherTab();
            if (tab.saveAgain) await save(tab);
        }
        const expected = first.elements.length, drawn = tab => tab.elements.map(element => element.id).filter(id => !id.startsWith('filler')).sort();
        assert.deepEqual(drawn(first), ['base', 'from-first', 'from-second']);
        assert.deepEqual(drawn(second), drawn(first));
        assert.equal(JSON.parse(await readBoard(first.autosaveKey)).elements.length, expected);
        assert.equal(isLargeBoardNote(JSON.parse(localStorage.getItem(first.autosaveKey))), limit !== Infinity);
    });
}
