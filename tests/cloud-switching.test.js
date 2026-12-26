import test from 'node:test';
import assert from 'node:assert/strict';

const webStorage = values => ({
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key), key: index => [...values.keys()][index] ?? null, get length() { return values.size; }
});
const storage = new Map(), tabStorage = new Map();
globalThis.localStorage = webStorage(storage);
globalThis.sessionStorage = webStorage(tabStorage);
const downloads = [];
const openDialogs = [];
globalThis.document = {
    body: { classList: { toggle() {} } }, getElementById: () => null, querySelectorAll: () => openDialogs, addEventListener() {},
    createElement: () => ({ click() { downloads.push(this.download); } })
};
class FakeSocket {
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    listeners = {};
    constructor() { FakeSocket.last = this; }
    addEventListener(type, handler) { this.listeners[type] = handler; }
    send() {}
    close() { this.readyState = FakeSocket.CLOSED; }
    receive(...bytes) { this.listeners.message({ data: new Uint8Array(bytes).buffer }); }
    /** The server has an empty board and nothing to say but that. */
    connect() {
        this.readyState = FakeSocket.OPEN;
        this.listeners.open();
        this.receive(0, 1, 2, 0, 0);
    }
}
globalThis.WebSocket = FakeSocket;

const { CloudBoards } = await import('../js/network/CloudBoards.js');
const { BoardCollaboration } = await import('../js/network/BoardCollaboration.js');
const { AutosaveModule } = await import('../js/app/Autosave.js');
const { OtherTabsModule } = await import('../js/app/OtherTabs.js');
const { LocalBoardsModule } = await import('../js/app/LocalBoards.js');
const { AutosaveStore } = await import('../js/core/AutosaveStore.js');
const { buildElement } = await import('../js/core/Serializer.js');
const { PendingUpdates } = await import('../js/network/PendingUpdates.js');
const { currentSyncCode, forgetSharedBoard, forgetSyncCode, markSyncCodeNoted, rememberSharedBoard, sharedBoards, syncCodes, useSyncCode } =
    await import('../js/network/CloudIdentity.js');

const LOCAL = 'local-board-2', BOARD = 'a'.repeat(32), OTHER_BOARD = 'b'.repeat(32);
const ACKNOWLEDGED = 2;
const CODE = 'A'.repeat(25), TOKEN = 't'.repeat(43);
const rect = (id, x = 0) => ({ id, type: 'rectangle', shapeType: 'rectangle', x, y: 0, width: 10, height: 10 });
const largeImage = id => ({ id, type: 'image', x: 0, y: 0, width: 10, height: 10, src: 'data:image/gif;base64,' + 'A'.repeat(4_600_000) });
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const cloudKeys = () => [...storage.keys()].filter(key => key.startsWith('cp_whiteboard_cloud_v1'));
const drafts = () => cloudKeys().filter(key => key.includes('_recovery_')).length;
const linkHasEnded = async () => { throw Object.assign(new Error('Share link is invalid or expired.'), { status: 404 }); };
const idsIn = key => JSON.parse(storage.get(key)).elements.map(element => element.id).join(' ');

/** The real cloud, autosave and other-tab code around a board without a user interface. */
function setUp(context, ...elements) {
    storage.clear();
    tabStorage.clear();
    storage.set('cp_whiteboard_sync_codes', JSON.stringify([{ code: CODE, id: 'u1' }]));
    downloads.length = 0;
    const app = {
        elements: [], camera: { x: 0, y: 0, zoom: 1 }, autosaveKey: LOCAL, autosaveStore: new AutosaveStore(), toasts: [],
        history: { clear() {} }, selectionManager: { selectedElements: [], clear() {} }, renderer: { markDirty() {} },
        propertyPanel: { update() {} }, layerPanel: { update() {} }, layerManager: { _reindex() {} }, _activePointerId: null,
        _finishTextEditing() {}, _updateHistoryButtons() {}, _updateConnectedLines() {}, _initCamera() {}, _updateZoomDisplay() {},
        _toast(text) { this.toasts.push(text); }, _refreshUI() { this._autosave(); }
    };
    for (const { prototype } of [OtherTabsModule, AutosaveModule]) {
        for (const name of Object.getOwnPropertyNames(prototype)) if (name !== 'constructor') app[name] ??= prototype[name];
    }
    app.add = (...records) => { app.elements.push(...records.map(buildElement)); app._autosave(); };
    app.ids = () => app.elements.map(element => element.id).join(' ');
    const cloud = app.cloudBoards = Object.assign(Object.create(CloudBoards.prototype), {
        app, config: { apiBaseUrl: 'https://cloud.example' },
        boardOpenRevision: 0, access: null, isCloudBoard: false, isReadOnly: false, statusOverride: '', activeBoard: null, connection: null, errors: [],
        _showError(error) { this.errors.push(error.message); }, _renderPanel: async () => {}, closePanel() {},
        _api: async path => ({ board: { id: /boards\/(\w+)/.exec(path)[1], title: 'Cloud', role: 'owner' }, ticket: 't' })
    });
    const questions = [];
    globalThis.confirm = question => { questions.push(question); return cloud.answers.shift(); };
    context.after(() => {
        clearTimeout(app._autosaveTimer);
        clearTimeout(cloud.syncTimer);
        cloud.connection?.disconnect();
    });
    context.mock.method(console, 'warn', () => {});                // there is no IndexedDB in Node
    app.add(...elements);
    app._flushAutosave();
    return { app, cloud, questions };
}

async function openCloud(cloud) {
    await cloud.openBoard({ id: BOARD, role: 'owner' });
    FakeSocket.last.connect();
}

/** The connection breaks, and the browser tries once to get it back. */
async function loseLine(cloud) {
    cloud.reconnectDelay = 1;
    FakeSocket.last.close();
    FakeSocket.last.listeners.close({ code: 1006, reason: '' });
    await new Promise(resolve => setTimeout(resolve, 30));
}

/** The same browser after the page was loaded again. */
function setUpAgain(cloud) {
    return Object.assign(Object.create(CloudBoards.prototype), {
        app: { ...cloud.app }, config: cloud.config, boardOpenRevision: 0, access: null, isCloudBoard: false, connection: null, statusOverride: '',
        _api: (...request) => cloud._api(...request), _showError: cloud._showError, errors: []
    });
}

test('edits the cloud does not take keep the board marked as unsynced until they fit', async context => {
    const { app, cloud } = setUp(context);
    await openCloud(cloud);
    const { connection } = cloud;
    app.add(rect('small'));
    connection.syncLocalState();
    FakeSocket.last.receive(ACKNOWLEDGED);
    assert.deepEqual([cloud._statusLabel(), cloud._hasUnsavedEdits()], ['雲端已同步', false]);

    app.add(largeImage('image'), rect('later'));
    assert.equal(connection.syncLocalState(), false);
    FakeSocket.last.receive(ACKNOWLEDGED);
    assert.deepEqual([cloud._statusLabel(), cloud._hasUnsavedEdits()], ['同步失敗', true]);
    assert.match(cloud._statusProblem(), /單一元素超出/);

    app.elements = app.elements.filter(element => element.id !== 'image');
    assert.equal(connection.syncLocalState(), true);
    FakeSocket.last.receive(ACKNOWLEDGED);
    assert.deepEqual([cloud._statusLabel(), cloud._statusProblem(), cloud._hasUnsavedEdits()], ['雲端已同步', '', false]);
});

test('leaving a board whose edits cannot be kept takes a download and a second yes', async context => {
    const { app, cloud, questions } = setUp(context, rect('local'));
    await openCloud(cloud);
    app.add(largeImage('image'));

    cloud.answers = [false];
    await assert.rejects(cloud.returnToLocal(), /尚未同步/);
    assert.match(questions[0], /單一元素超出[^]*離開後就會消失/);
    cloud.answers = [true, false];
    await assert.rejects(cloud.openBoard({ id: OTHER_BOARD }), /尚未同步/);
    assert.deepEqual([downloads.length, app.ids(), cloud.isReadOnly], [1, 'image', false]);

    cloud.answers = [true, true];
    assert.equal(await cloud.returnToLocal(), true);
    assert.deepEqual([app.ids(), cloud.isCloudBoard, cloud._hasUnsavedEdits()], ['local', false, false]);
});

test('before the first synchronization only something drawn is worth a question', async context => {
    const { app, cloud, questions } = setUp(context);
    await cloud.openBoard({ id: BOARD });
    app.camera.x = 50;
    cloud.connection.syncLocalState();
    assert.equal(cloud._hasUnsavedEdits(), false);
    assert.equal(await cloud.returnToLocal(), true);
    await cloud.openBoard({ id: BOARD });
    app.add(rect('early'));
    cloud.answers = [false];
    await assert.rejects(cloud.returnToLocal(), /尚未同步/);
    assert.equal(cloud._hasUnsavedEdits(), true);
    assert.equal(questions.length, 1);
});

test('a board that could not be opened leaves the local board editable', async context => {
    const { cloud } = setUp(context, rect('local'));
    const answer = cloud._api;
    cloud._api = async () => { await settle(); throw new Error('Failed to fetch'); };
    const [replaced, last] = await Promise.allSettled([cloud.openBoard({ id: BOARD }), cloud.openBoard({ id: BOARD })]);
    assert.deepEqual([replaced.value, last.status, cloud.isReadOnly], [false, 'rejected', false]);

    // What goes wrong with the first one is of no interest once another has been chosen.
    cloud._api = async path => { await settle(); return path.includes(BOARD) ? linkHasEnded() : answer(path); };
    const opening = cloud.openBoard({ id: BOARD });
    assert.equal(await cloud.openBoard({ id: OTHER_BOARD }), true);
    assert.equal(await opening, false);
    assert.deepEqual([cloud.activeBoard.id, cloud.isReadOnly], [OTHER_BOARD, false]);
});

test('a local board chosen while a cloud board is opening is neither replaced nor lost', async context => {
    const { app, cloud, questions } = setUp(context, rect('local'));
    const answer = cloud._api, requests = [];
    let respond;
    cloud._api = async (path, options) => {
        requests.push(options?.method);
        if (requests.length === 1) await new Promise(resolve => { respond = resolve; });
        return path === '/api/boards' ? { board: { id: BOARD, title: 'Copy' } } : answer(path);
    };
    Object.assign(app, {
        localBoards: { currentId: 'first', keyOf: id => id }, _boardTitle: () => '', _settleLocalBoard: async () => true,
        _switchLocalBoard: LocalBoardsModule.prototype._switchLocalBoard,
        async _showLocalBoard(id) { this.localBoards.currentId = id; this.elements = []; await settle(); this.add(rect(id)); }
    });
    const opening = cloud.openBoard({ id: BOARD });
    await settle();
    await app._switchLocalBoard('second');
    respond();
    assert.deepEqual([await opening, cloud.isCloudBoard, cloud.isReadOnly, app.ids()], [false, false, false, 'second']);

    // The same while the current board is being saved to the cloud: the copy there is removed again.
    globalThis.prompt = () => 'Copy';
    context.after(() => delete globalThis.prompt);
    requests.length = 0;
    const saving = cloud.saveCurrentBoard();
    await settle();
    await app._switchLocalBoard('third');
    respond();
    await saving;
    assert.deepEqual([requests, cloud.isCloudBoard, cloud.isReadOnly, app.ids()], [['POST', 'DELETE'], false, false, 'third']);

    // A menu that was still open when the cloud board arrived must not put a local board in its place.
    cloud.isCloudBoard = true;
    await LocalBoardsModule.prototype._removeLocalBoard.call(app);
    assert.deepEqual([questions.length, app.ids()], [0, 'third']);
    cloud.isCloudBoard = false;

    // The other way round, the cloud board waits until the local one is complete.
    const switching = app._switchLocalBoard('fourth');
    assert.equal(await cloud.openBoard({ id: BOARD }), true);
    await switching;
    await cloud.returnToLocal();
    assert.equal(app.ids(), 'fourth');
});

test('of several switches at once the last one decides, and the local board stays the right one', async context => {
    const { app, cloud } = setUp(context, rect('local'));
    const waitForServer = () => {
        const waiting = [];
        cloud.connection.flush = () => new Promise(resolve => waiting.push(resolve));
        return () => waiting.forEach(resolve => resolve(true));
    };
    await openCloud(cloud);
    let answer = waitForServer();
    const returns = [cloud.returnToLocal(), cloud.returnToLocal()];
    answer();
    await Promise.all(returns);
    assert.deepEqual([app.autosaveKey, app.ids(), cloud.isCloudBoard], [LOCAL, 'local', false]);

    await openCloud(cloud);
    answer = waitForServer();
    const both = [cloud.returnToLocal(), cloud.openBoard({ id: OTHER_BOARD })];
    answer();
    assert.deepEqual(await Promise.all(both), [false, true]);
    assert.equal(cloud.activeBoard.id, OTHER_BOARD);
    await cloud.returnToLocal();
    assert.deepEqual([app.autosaveKey, app.ids()], [LOCAL, 'local']);
});

test('when access ends, a draft is made only of edits the server does not have', async context => {
    const { app, cloud } = setUp(context);
    const accessEnds = reason => FakeSocket.last.listeners.close({ code: 4001, reason });
    await openCloud(cloud);
    app.add(rect('saved'));
    cloud.connection.syncLocalState();
    FakeSocket.last.receive(ACKNOWLEDGED);
    accessEnds('Whiteboard access changed.');
    assert.deepEqual([drafts(), cloud.isReadOnly], [0, true]);

    await openCloud(cloud);
    app.add(rect('refused'));
    const leaving = cloud.returnToLocal();
    accessEnds('Whiteboard update was rejected.');
    await leaving;
    assert.equal(drafts(), 1, 'also when the user was already leaving');

    await openCloud(cloud);
    app.add(rect('refused-again'));
    accessEnds('Whiteboard update was rejected.');
    assert.equal(drafts(), 2, 'one draft never takes the place of another');
});

test('a draft that finds no room is not given up without asking', async context => {
    const { app, cloud, questions } = setUp(context);
    await openCloud(cloud);
    app.add(rect('unsent'));
    context.mock.method(localStorage, 'setItem', () => { throw new Error('full'); });
    const removal = context.mock.method(cloud.connection.pendingUpdates, 'remove', async () => {});
    FakeSocket.last.listeners.close({ code: 4001, reason: 'Whiteboard access changed.' });
    assert.equal(cloud._hasUnsavedEdits(), true);
    assert.equal(removal.mock.callCount(), 0, 'what is on disk is the only copy');
    assert.match(cloud._statusProblem(), /請立即匯出 JSON/);
    cloud.answers = [false];
    await assert.rejects(cloud.returnToLocal(), /尚未同步/);
    assert.deepEqual([questions.length, cloud.isReadOnly], [1, true]);
});

test('a link that ends while offline leaves a draft only of edits the server does not have', async context => {
    const { app, cloud } = setUp(context);
    const answer = cloud._api, requests = [];
    for (const [edits, expected] of [[[], 0], [[rect('offline')], 1]]) {
        cloud._api = async (path, options) => { requests.push([path, options.body, options.code]); return { ...await answer(`boards/${BOARD}`), board: { id: BOARD, title: 'Theirs', role: 'editor' } }; };
        await cloud.openBoard({ id: BOARD }, { shareToken: TOKEN });
        FakeSocket.last.connect();
        cloud._api = linkHasEnded;
        app.add(...edits);
        cloud.connection.syncLocalState();
        await loseLine(cloud);
        assert.deepEqual([cloud._statusLabel(), cloud.isReadOnly, drafts()], ['存取權已變更', true, expected]);
        assert.equal(await cloud.returnToLocal(), true);
    }
    assert.deepEqual(requests[0], ['/api/share/access', { token: TOKEN }, null]);
    assert.equal([...storage.keys()].some(key => key.includes(TOKEN) || key.includes(CODE)), false);
});

test('edits that waited for a link which has ended meanwhile become a draft', async context => {
    const { app, cloud } = setUp(context, rect('local'));
    const removed = [], board = { id: BOARD, title: 'Theirs' }, cacheKey = cloud._cloudCacheKey('guest', BOARD);
    context.mock.method(PendingUpdates.prototype, 'load', async () => [{ key: 'mine' }, { key: 'of-another-tab' }]);
    context.mock.method(PendingUpdates.prototype, 'remove', async keys => { removed.push(...keys); });
    const cache = (...records) => storage.set(cacheKey, JSON.stringify({ elements: [rect('waiting')], records }));
    const open = async () => {
        await assert.rejects(cloud.openBoard(board, { shareToken: TOKEN }));
        return [drafts(), ...removed];
    };
    cloud._api = async () => { throw new Error('連不到雲端伺服器，請檢查網路。'); };
    cache('mine');
    assert.deepEqual(await open(), [0], 'offline, they go on waiting');

    cloud._api = linkHasEnded;
    storage.set(cacheKey, JSON.stringify({ version: 1 }));
    assert.deepEqual(await open(), [0], 'the board was too large to be cached');
    cache('something-else');
    assert.deepEqual(await open(), [0], 'another tab, without these edits, saved the board last');

    cache('mine');
    const editing = { ...board, role: 'editor', token: 'x'.repeat(43) };
    rememberSharedBoard(editing);
    assert.deepEqual(await open(), [0], 'the link they were made with may still work');
    forgetSharedBoard(editing);

    const { setItem } = localStorage;
    localStorage.setItem = (key, value) => { if (key.includes('_recovery_')) throw new Error('full'); setItem(key, value); };
    context.after(() => { localStorage.setItem = setItem; });
    assert.deepEqual(await open(), [0], 'the draft finds no room');
    localStorage.setItem = setItem;

    assert.deepEqual(await open(), [1, 'mine'], 'what the other tab left behind still waits for a new link');
    assert.equal(idsIn(cloudKeys()[0]), 'waiting');
    assert.deepEqual([app.ids(), cloud.isReadOnly], ['local', false]);
});

test('the cached board says which waiting edits it contains, and is not replaced before the board has arrived', async context => {
    const { app, cloud } = setUp(context);
    const cacheKey = cloud._cloudCacheKey('u1', BOARD), before = JSON.stringify({ elements: [rect('from-last-time')], records: ['old'] });
    storage.set(cacheKey, before);
    context.mock.method(PendingUpdates.prototype, 'load', async () => [{ key: 'old', update: [] }]);
    await cloud.openBoard({ id: BOARD });
    app._flushAutosave({ closing: true });
    assert.equal(storage.get(cacheKey), before);
    FakeSocket.last.connect();
    app.add(rect('new'));
    app._flushAutosave();
    const { records } = JSON.parse(storage.get(cacheKey));
    assert.deepEqual([idsIn(cacheKey), records], ['new', cloud.connection.recordsOnScreen]);
    assert.ok(records.includes(cloud.connection.pendingUpdates.key));

    app.add(largeImage('a'));
    context.mock.method(app.autosaveStore, 'save', (key, data) => {
        if (typeof data === 'string') return { ok: false, reason: 'quota' };
        assert.deepEqual([JSON.parse(JSON.stringify(data)).elements, data.records, data.camera.zoom], [undefined, undefined, app.camera.zoom]);
        return { ok: true };
    });
    assert.equal(app._flushAutosave(), true);
});

test('a link opens the board for what it allows, leaves the address and stays in the list', async context => {
    const { app, cloud } = setUp(context, rect('local'));
    context.after(() => { delete globalThis.location; delete globalThis.history; });
    let role;
    cloud._api = async () => ({ board: { id: BOARD, title: 'Theirs', role }, ticket: 't' });
    for (role of ['viewer', 'editor']) {
        globalThis.location = new URL(`https://app.test/#board=${BOARD}&share=${TOKEN}`);
        globalThis.history = { state: null, replaceState(state, title, url) { globalThis.location = new URL(url, 'https://app.test'); } };
        await cloud._openSharedUrl();
        assert.deepEqual([location.href, cloud.activeBoard.role, cloud.isReadOnly], ['https://app.test/', role, role === 'viewer']);
        assert.equal(sharedBoards()[0].role, role);
        await cloud.returnToLocal();
        assert.equal(app.ids(), 'local');
    }
    assert.equal(sharedBoards().length, 2);
});

test('another sync code changes the list, not the board that is open', async context => {
    const { app, cloud } = setUp(context);
    await openCloud(cloud);
    app.add(rect('mine'));
    const codes = [];
    const answer = cloud._api;
    cloud._api = async (path, options) => { codes.push(options.code); return answer(path); };
    useSyncCode('B'.repeat(25));
    await loseLine(cloud);
    assert.deepEqual([codes, cloud.isCloudBoard, app.ids(), cloud.isReadOnly], [[CODE], true, 'mine', false]);
});

test('after a reload the last own board comes back, and a shared one only in the same tab', async context => {
    const { cloud } = setUp(context);
    globalThis.location = { hostname: 'localhost' };
    context.after(() => delete globalThis.location);
    const reload = async () => {
        const next = setUpAgain(cloud);
        await next._resumeLastBoard();
        const { access } = next;
        next.connection?.disconnect();
        return access;
    };
    await openCloud(cloud);
    assert.deepEqual(await reload(), { userId: 'u1', code: CODE });

    const answer = cloud._api;
    cloud._api = async path => path === '/api/share/access' ? { board: { id: BOARD, title: 'Theirs', role: 'viewer' }, ticket: 't' } : answer(path);
    await cloud.openBoard({ id: BOARD }, { shareToken: TOKEN });
    assert.deepEqual(await reload(), { userId: 'guest', shareToken: TOKEN });
    tabStorage.clear();
    assert.deepEqual(await reload(), { userId: 'u1', code: CODE });

    // This tab goes back to its local board; another one has a different board open.
    const others = JSON.stringify({ userId: 'u1', id: OTHER_BOARD });
    storage.set('cp_whiteboard_cloud_last', others);
    await cloud.returnToLocal();
    assert.deepEqual([await reload(), storage.get('cp_whiteboard_cloud_last')], [null, others]);

    tabStorage.clear();
    storage.delete('cp_whiteboard_sync_codes');
    assert.equal(await reload(), null);
    assert.equal(storage.has('cp_whiteboard_cloud_last'), false);
});

test('a server that does not answer keeps nobody from drawing after a reload', async context => {
    const { app, cloud } = setUp(context, rect('local'));
    globalThis.location = { hostname: 'localhost' };
    context.after(() => delete globalThis.location);
    storage.set('cp_whiteboard_cloud_last', JSON.stringify({ userId: 'u1', id: BOARD }));
    delete cloud._api;                                             // the real one
    const limit = new AbortController();
    const timeout = context.mock.method(AbortSignal, 'timeout', () => limit.signal);
    context.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
    }));
    const resuming = cloud._resumeLastBoard();
    await settle();
    assert.equal(cloud.isReadOnly, true);
    assert.ok(timeout.mock.calls[0].arguments[0] <= 15_000);
    limit.abort();
    await resuming;
    assert.deepEqual([cloud.isReadOnly, cloud.isCloudBoard, app.ids()], [false, false, 'local']);
    assert.match(app.toasts.at(-1), /連不到雲端伺服器|Cannot reach the cloud server/);
    assert.notEqual(storage.get('cp_whiteboard_cloud_last'), undefined, 'the next reload tries again');

    // An answer that breaks off in the middle is none.
    context.mock.method(globalThis, 'fetch', async () => new Response('{"board', { status: 200 }));
    await assert.rejects(cloud._api('/api/boards'), /連不到雲端伺服器/);
});

test('the first board saved to the cloud comes with a sync code, which survives an answer that got lost', async context => {
    const { app, cloud } = setUp(context, rect('local'));
    storage.delete('cp_whiteboard_sync_codes');
    globalThis.prompt = () => 'First';
    context.after(() => delete globalThis.prompt);
    const answer = cloud._api, used = [];
    let closed = 0;
    cloud.closePanel = () => { closed++; };
    cloud._api = async (path, options) => { used.push(options.code); throw new Error('連不到雲端伺服器，請檢查網路。'); };
    await cloud.saveCurrentBoard();
    assert.deepEqual([used, cloud.isReadOnly], [[currentSyncCode().code], false]);

    cloud._api = async (path, options) => { used.push(options.code); return path === '/api/boards' ? { board: { id: BOARD, title: 'First' } } : answer(path); };
    await cloud.saveCurrentBoard();
    assert.deepEqual([new Set(used).size, syncCodes().length, cloud.activeBoard.id], [1, 1, BOARD]);
    assert.equal(closed, 0, 'the dialog shows a code that nobody has stored yet');

    // The user closed the dialog before the board was saved: it comes back, but never on top of another dialog.
    let opened = 0;
    cloud.openPanel = async () => { opened++; };
    cloud.modal = { hidden: true, setAttribute() {} };
    await cloud.saveCurrentBoard();
    assert.equal(opened, 1);
    openDialogs.push({ getClientRects: () => [1] });
    await cloud.saveCurrentBoard();
    openDialogs.length = 0;
    assert.equal(opened, 1);
    assert.match(app.toasts.at(-1), /把同步碼存起來/);

    markSyncCodeNoted(currentSyncCode().code);
    await cloud.saveCurrentBoard();
    assert.deepEqual([opened, closed], [1, 1]);
});

test('removing the sync code takes its boards off this device, but never a draft', async context => {
    const { cloud, questions } = setUp(context);
    const kept = [cloud._cloudCacheKey('u2', BOARD), `${cloud._cloudCacheKey('u1', OTHER_BOARD)}_recovery_1`];
    for (const key of [...kept, cloud._cloudCacheKey('u1', OTHER_BOARD)]) storage.set(key, '{}');
    await openCloud(cloud);
    storage.set(cloud._cloudCacheKey('u1', BOARD), '{}');
    cloud.answers = [false];
    await cloud.forgetSyncCode(CODE);
    assert.deepEqual([syncCodes().length, cloud.isCloudBoard], [1, true]);
    cloud.answers = [true];
    await cloud.forgetSyncCode(CODE);
    assert.match(questions[1], /再也打不開/);
    assert.deepEqual([syncCodes(), cloud.isCloudBoard], [[], false]);
    assert.deepEqual(cloudKeys().sort(), kept.sort());
});

test('edits that were not uploaded keep the sync code on this device until the user gives them up', async context => {
    const { cloud, questions } = setUp(context);
    context.mock.method(PendingUpdates, 'boardIds', async () => new Set([OTHER_BOARD]));
    const clear = context.mock.method(PendingUpdates, 'clear', async () => {});
    storage.set(cloud._cloudCacheKey('u1', OTHER_BOARD), '{}');
    cloud.answers = [true, false, true, true];
    await cloud.forgetSyncCode(CODE);
    assert.deepEqual([syncCodes().length, clear.mock.callCount(), cloudKeys().length], [1, 0, 1]);
    assert.match(questions[1], /還沒上傳/);
    await cloud.forgetSyncCode(CODE);
    assert.deepEqual([syncCodes().length, clear.mock.calls[0].arguments, cloudKeys().length], [0, ['u1'], 0]);
});

test('a sync code removed in another tab takes its board off this tab too', async context => {
    const { app, cloud } = setUp(context, rect('local'));
    await openCloud(cloud);
    app.add(rect('theirs'));
    app._flushAutosave();
    cloud.connection.syncLocalState();
    FakeSocket.last.receive(ACKNOWLEDGED);
    useSyncCode('B'.repeat(25));
    await cloud._syncCodesChangedElsewhere();
    assert.deepEqual([cloud.isCloudBoard, cloudKeys().length], [true, 1], 'another code came into use');
    forgetSyncCode(CODE);
    await cloud._syncCodesChangedElsewhere();
    assert.deepEqual([cloud.isCloudBoard, app.ids(), cloudKeys()], [false, 'local', []]);
});

test('text that is still being typed when the sync code disappears becomes a draft, unless the user gave the edits up', async context => {
    for (const wasAsked of [false, true]) {
        const { app, cloud } = setUp(context, rect('local'));
        await openCloud(cloud);
        cloud.reconnect = () => {};
        FakeSocket.last.close();
        FakeSocket.last.listeners.close({ code: 1006, reason: '' });
        cloud.connection.pendingStored = wasAsked;             // the other tab asked about edits that were stored
        app._finishTextEditing = () => { app._finishTextEditing = () => {}; app.add(rect('typed')); };
        forgetSyncCode(CODE);
        await cloud._syncCodesChangedElsewhere();
        assert.deepEqual([cloud.isCloudBoard, app.ids(), drafts(), cloudKeys().length], wasAsked ? [false, 'local', 0, 0] : [false, 'local', 1, 1]);
        assert.equal(app.toasts.some(text => text.includes('下次開啟這個白板時會自動上傳')), false);
        assert.equal(app.toasts.some(text => text.includes('存成草稿')), !wasAsked);
    }
});

test('a sync code changed in another tab is noticed', context => {
    const listeners = {};
    globalThis.location = new URL('https://app.test/');
    globalThis.window = { addEventListener(name, listener) { listeners[name] = listener; } };
    context.after(() => { delete globalThis.location; delete globalThis.window; });
    storage.clear();
    tabStorage.clear();
    const cloud = new CloudBoards({ _toast() {} });
    const changes = context.mock.method(cloud, '_syncCodesChangedElsewhere', async () => {});
    listeners.storage({ key: 'cp_whiteboard_local_boards' });
    assert.equal(changes.mock.callCount(), 0);
    listeners.storage({ key: 'cp_whiteboard_sync_codes' });
    assert.equal(changes.mock.callCount(), 1);
});

test('deleting the open board leaves nothing of it behind, but an older draft stays', async context => {
    const { app, cloud } = setUp(context);
    await openCloud(cloud);
    app.add(rect('unsent'));
    cloud._api = async () => FakeSocket.last.listeners.close({ code: 4001, reason: 'Whiteboard was deleted.' });
    cloud.answers = [true, true];
    await cloud.deleteBoard({ id: BOARD, title: 'Cloud' });
    assert.deepEqual([cloud.isCloudBoard, [...storage.keys()].filter(key => key.includes(BOARD))], [false, []]);

    storage.set(`${cloud._cloudCacheKey('u1', BOARD)}_recovery_1`, '{}');
    await cloud.deleteBoard({ id: BOARD, title: 'Cloud' });
    assert.equal(drafts(), 1);
});

test('a board the cloud cannot hold is refused before anything is created there', async context => {
    const { app, cloud } = setUp(context, largeImage('image'));
    const requests = [];
    const answer = cloud._api;
    cloud._api = async (path, options) => { requests.push(options.method); return path === '/api/boards' ? { board: { id: BOARD, title: 'Copy' } } : answer(path); };
    globalThis.prompt = () => 'Copy';
    context.after(() => delete globalThis.prompt);
    await cloud.saveCurrentBoard();
    assert.deepEqual([requests, app.ids(), cloud.isReadOnly], [[], 'image', false]);
    assert.match(cloud.errors[0], /單一元素超出/);

    // Another board opened from the list meanwhile: no empty copy stays in the cloud.
    app.elements = [];
    app.add(rect('small'));
    let other;
    const create = cloud._api;
    cloud._api = async (path, options) => {
        const response = await create(path, options);
        if (requests.length === 2 && !other) other = cloud.openBoard({ id: OTHER_BOARD });
        return response;
    };
    await cloud.saveCurrentBoard();
    await other;
    assert.deepEqual([requests.includes('DELETE'), cloud.activeBoard.id, cloud.isReadOnly], [true, OTHER_BOARD, false]);
    assert.match(cloud.errors[1], /已改開其他白板/);
});

test('what another tab saved meanwhile is still there after returning to the local board', async context => {
    const { app, cloud } = setUp(context, rect('mine'));
    const saveInOtherTab = (...ids) => storage.set(LOCAL, JSON.stringify({ version: 1, elements: ids.map(id => rect(id)), camera: app.camera }));
    const answer = cloud._api;
    cloud._api = async path => {
        saveInOtherTab('mine', 'while-opening');
        await app._followOtherTab();                               // what the storage event does
        return answer(path);
    };
    await openCloud(cloud);
    await cloud.returnToLocal();
    app._flushAutosave();
    assert.equal(idsIn(LOCAL), 'mine while-opening');

    cloud._api = answer;
    await openCloud(cloud);
    saveInOtherTab('mine', 'while-opening', 'while-away');
    await cloud.returnToLocal();
    app._flushAutosave();
    assert.deepEqual([idsIn(LOCAL), app.ids()], ['mine while-opening while-away', 'mine while-opening while-away']);
});

test('returning to a local board that another tab deleted shows the one that is left', async context => {
    const { app, cloud } = setUp(context, rect('deleted'));
    const switched = [];
    Object.assign(app, {
        localBoards: { current: { id: 'left' }, currentId: 'deleted', keyOf: id => id }, _boardTitle: () => '',
        _leaveDeletedBoard: LocalBoardsModule.prototype._leaveDeletedBoard, _switchLocalBoard: async id => switched.push(id)
    });
    await openCloud(cloud);
    await cloud.returnToLocal();
    assert.deepEqual(switched, ['left']);
});
