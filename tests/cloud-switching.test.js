import test from 'node:test';
import assert from 'node:assert/strict';

const storage = new Map();
globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key), key: index => [...storage.keys()][index] ?? null, get length() { return storage.size; }
};
const downloads = [];
globalThis.document = {
    body: { classList: { toggle() {} } }, getElementById: () => null,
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

const LOCAL = 'local-board-2', BOARD = 'a'.repeat(32), OTHER_BOARD = 'b'.repeat(32);
const ACKNOWLEDGED = 2;
const rect = (id, x = 0) => ({ id, type: 'rectangle', shapeType: 'rectangle', x, y: 0, width: 10, height: 10 });
const largeImage = id => ({ id, type: 'image', x: 0, y: 0, width: 10, height: 10, src: 'data:image/gif;base64,' + 'A'.repeat(4_600_000) });
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const drafts = () => [...storage.keys()].filter(key => key.endsWith('_recovery')).length;
const idsIn = key => JSON.parse(storage.get(key)).elements.map(element => element.id).join(' ');

/** The real cloud, autosave and other-tab code around a board without a user interface. */
function setUp(context, ...elements) {
    storage.clear();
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
        app, config: { apiBaseUrl: 'https://cloud.example' }, clerk: { user: { id: 'u1' }, session: { getToken: async () => 'token' } },
        boardOpenRevision: 0, clerkIdentityRevision: 0, isCloudBoard: false, isReadOnly: false, accountRecoveryPending: false,
        statusOverride: '', activeBoard: null, connection: null, errors: [],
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
    await Promise.allSettled([cloud.openBoard({ id: BOARD }), cloud.openBoard({ id: BOARD })]);
    assert.equal(cloud.isReadOnly, false);

    // One that is refused at once does not stop the one still on its way.
    cloud._api = async path => { await settle(); return answer(path); };
    storage.set(cloud._cloudRecoveryKey('u1', OTHER_BOARD), '{}');
    const opening = cloud.openBoard({ id: BOARD });
    await assert.rejects(cloud.openBoard({ id: OTHER_BOARD }), /請下載 JSON 或清除草稿/);
    assert.equal(await opening, true);
    assert.deepEqual([cloud.activeBoard.id, cloud.isReadOnly], [BOARD, false]);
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
    await assert.rejects(cloud.openBoard({ id: BOARD }), /請下載 JSON 或清除草稿/);
});

test('a draft that finds no room is not given up without asking', async context => {
    const { app, cloud, questions } = setUp(context);
    await openCloud(cloud);
    app.add(rect('unsent'));
    context.mock.method(localStorage, 'setItem', () => { throw new Error('full'); });
    FakeSocket.last.listeners.close({ code: 4001, reason: 'Whiteboard access changed.' });
    assert.equal(cloud._hasUnsavedEdits(), true);
    cloud.answers = [false];
    await assert.rejects(cloud.returnToLocal(), /尚未同步/);
    assert.deepEqual([questions.length, cloud.isReadOnly], [1, true]);
});

test('changing the account while offline makes no draft of a synchronized board', async context => {
    const { app, cloud } = setUp(context);
    for (const [edits, expected] of [[[], 0], [[rect('offline')], 1]]) {
        Object.assign(cloud, { clerk: { user: { id: 'u1' } }, clerkUserId: 'u1' });
        await openCloud(cloud);
        FakeSocket.last.close();
        app.add(...edits);
        cloud.clerk.user = { id: 'u2' };
        cloud.clerkIdentityRevision++;
        await cloud._handleAccountChange('u1');
        assert.deepEqual([cloud.isCloudBoard, drafts()], [false, expected]);
    }
});

test('deleting the open board leaves nothing of it behind, but an older draft stays', async context => {
    const { app, cloud } = setUp(context);
    await openCloud(cloud);
    app.add(rect('unsent'));
    cloud._api = async () => FakeSocket.last.listeners.close({ code: 4001, reason: 'Whiteboard was deleted.' });
    cloud.answers = [true, true];
    await cloud.deleteBoard({ id: BOARD, title: 'Cloud' });
    assert.deepEqual([cloud.isCloudBoard, [...storage.keys()].filter(key => key.includes(BOARD))], [false, []]);

    storage.set(cloud._cloudRecoveryKey('u1', BOARD), '{}');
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
