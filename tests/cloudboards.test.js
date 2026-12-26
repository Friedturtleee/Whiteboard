import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudBoards } from '../js/network/CloudBoards.js';
import { PendingUpdates } from '../js/network/PendingUpdates.js';
import { forgetSyncCode, rememberSharedBoard, sharedBoards, useSyncCode } from '../js/network/CloudIdentity.js';
import { i18n } from '../js/ui/I18n.js';

function deferred() {
    let resolve, reject;
    const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
}

function fakeNode() {
    return {
        children: [],
        listeners: {},
        hidden: false,
        append(...children) {
            for (const child of children) if (child && typeof child === 'object') child.parentElement = this;
            this.children.push(...children);
        },
        replaceChildren(...children) {
            for (const child of this.children) {
                if (child && typeof child === 'object') child.parentElement = null;
            }
            this.children = [];
            this.append(...children);
        },
        insertBefore(child, anchor) {
            const index = this.children.indexOf(anchor);
            if (child && typeof child === 'object') child.parentElement = this;
            if (index < 0) this.children.push(child);
            else this.children.splice(index, 0, child);
        },
        addEventListener(name, callback) { this.listeners[name] = callback; },
        remove() {
            if (!this.parentElement) return;
            this.parentElement.children = this.parentElement.children.filter(child => child !== this);
            this.parentElement = null;
        }
    };
}

const CODE = 'A'.repeat(25), OTHER_CODE = 'B'.repeat(25);
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

/** A browser with one sync code that keeps things only until the test ends. */
function useBrowser(context) {
    const values = new Map();
    globalThis.localStorage = {
        getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)),
        removeItem: key => values.delete(key), key: index => [...values.keys()][index] ?? null, get length() { return values.size; }
    };
    context.after(() => delete globalThis.localStorage);
    context.mock.method(console, 'warn', () => {});                // there is no IndexedDB in Node
    useSyncCode(CODE);
}

/** The open cloud dialog. Every request waits in `requests` until the test answers it. */
function openPanel(context) {
    useBrowser(context);
    const nodes = new Map(['cloud-board-list', 'cloud-error', 'cloud-return-local'].map(id => [id, fakeNode()]));
    globalThis.document = { getElementById: id => nodes.get(id) || null, createElement: () => fakeNode(), createTextNode: textContent => ({ textContent }) };
    context.after(() => delete globalThis.document);
    const requests = [];
    const manager = Object.assign(Object.create(CloudBoards.prototype), {
        panelRenderRevision: 0, modal: { isConnected: true }, isCloudBoard: false,
        _api: path => { const request = { path, ...deferred() }; requests.push(request); return request.promise; },
        _boardRow: board => Object.assign(fakeNode(), { textContent: board.title }),
        _showError: error => { throw error; }
    });
    return { manager, requests, error: nodes.get('cloud-error'), rows: () => nodes.get('cloud-board-list').children };
}

/** The user does not want to leave a board whose edits would be lost. */
function stayOnBoard(context) {
    globalThis.confirm = () => false;
    context.after(() => delete globalThis.confirm);
}

test('a list that arrives late does not replace that of the sync code in use now', async context => {
    const { manager, requests, rows } = openPanel(context);
    const oldRender = manager._renderPanel();
    await nextTurn();
    useSyncCode(OTHER_CODE);
    const currentRender = manager._renderPanel();
    await nextTurn();
    requests[1].resolve({ boards: [{ title: 'Board of B' }] });
    await currentRender;
    requests[0].resolve({ boards: [{ title: 'Board of A' }] });
    await oldRender;
    assert.deepEqual(rows().map(row => row.textContent), ['Board of B']);
});

test('without a sync code nothing is asked of the server, and a late list stays away', async context => {
    const { manager, requests, rows } = openPanel(context);
    const oldRender = manager._renderPanel();
    await nextTurn();
    forgetSyncCode(CODE);
    await manager._renderPanel();
    requests[0].resolve({ boards: [{ title: 'Private board' }] });
    await oldRender;
    assert.equal(requests.length, 1);
    assert.match(rows()[0].textContent, /還沒有雲端白板/);
});

test('boards of others and drafts are listed even when the server cannot be reached', async context => {
    const { manager, requests, rows, error } = openPanel(context);
    const { locale } = i18n;
    i18n.locale = 'zh-TW';
    context.after(() => { i18n.locale = locale; });
    rememberSharedBoard({ id: 'c'.repeat(32), title: 'Theirs', role: 'editor', token: 'token' });
    manager._storeDraft('guest', { id: 'd'.repeat(32), title: 'Draft' }, { elements: [] });
    const opened = [];
    manager.openBoard = async (board, { shareToken }) => { opened.push([board.id, shareToken]); };
    const rendering = manager._renderPanel();
    await nextTurn();
    requests[0].reject(new Error('連不到雲端伺服器，請檢查網路。'));
    await rendering;
    const [heading, theirs, draft] = rows();
    assert.equal(rows().length, 3);
    assert.equal(heading.textContent, '別人分享給我的白板');
    assert.equal(theirs.children[0].children[0].textContent, 'Theirs');
    assert.equal(draft.children[0].children[0].children[1].textContent, 'Draft');
    assert.equal(error.textContent, '無法載入雲端清單：連不到雲端伺服器，請檢查網路。');
    theirs.children[1].children[0].listeners.click();
    assert.deepEqual(opened, [['c'.repeat(32), 'token']]);
});

test('the sync code travels only in a header, and never with a share link', async context => {
    useBrowser(context);
    const sent = [];
    context.mock.method(globalThis, 'fetch', async (url, { headers, body }) => {
        sent.push({ code: headers.get('Authorization'), rest: url + (body ?? '') });
        return new Response('{}', { status: 200 });
    });
    const manager = Object.assign(Object.create(CloudBoards.prototype), { config: { apiBaseUrl: 'https://cloud.example/' } });
    await manager._api('/api/boards');
    await manager._requestTicket({ code: OTHER_CODE }, 'b');
    await manager._requestTicket({ shareToken: 'token' }, 'b');
    assert.deepEqual(sent.map(({ code }) => code), [`Bearer ${CODE}`, `Bearer ${OTHER_CODE}`, null]);
    assert.deepEqual(sent.map(({ rest }) => rest), [
        'https://cloud.example/api/boards', 'https://cloud.example/api/boards/b/connect-ticket{}', 'https://cloud.example/api/share/access{"token":"token"}'
    ]);
});

test('cloud board roles follow the selected language without translating board titles', () => {
    const previousDocument = globalThis.document;
    const previousLocale = i18n.locale;
    globalThis.document = { createElement: () => fakeNode() };
    try {
        i18n.locale = 'zh-TW';
        const manager = Object.create(CloudBoards.prototype);
        const row = manager._boardRow({
            id: 'board_a', title: 'Owner', role: 'owner', updated_at: 0
        });
        const [title, metadata] = row.children[0].children;

        assert.equal(title.textContent, 'Owner');
        assert.ok(metadata.children[0].textContent);
        assert.equal(manager._roleLabel('editor'), '編輯者');
        i18n.locale = 'en';
        assert.equal(manager._roleLabel('viewer'), 'Viewer');
    } finally {
        i18n.locale = previousLocale;
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('cloud board dates follow the selected interface language', () => {
    const previousDocument = globalThis.document;
    const previousLocale = i18n.locale;
    const nativeToLocaleString = Date.prototype.toLocaleString;
    const requestedLocales = [];
    let dateLabel;
    Date.prototype.toLocaleString = function (locale) {
        requestedLocales.push(locale);
        return `date:${locale}`;
    };
    globalThis.document = {
        createElement: () => fakeNode(),
        querySelectorAll: () => dateLabel ? [dateLabel] : []
    };

    try {
        const manager = Object.create(CloudBoards.prototype);
        i18n.locale = 'en';
        const row = manager._boardRow({ id: 'board_a', title: 'Owner', role: 'owner', updated_at: 0 });
        dateLabel = row.children[0].children[1].children[0];
        assert.equal(dateLabel.textContent, 'date:en-US');
        assert.equal(dateLabel.dateTime, new Date(0).toISOString());
        i18n.locale = 'zh-TW';
        manager._refreshLocalizedDates();
        assert.equal(dateLabel.textContent, 'date:zh-TW');
        assert.deepEqual(requestedLocales, ['en-US', 'zh-TW']);
    } finally {
        Date.prototype.toLocaleString = nativeToLocaleString;
        i18n.locale = previousLocale;
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('cloud status labels follow the selected language while preserving board titles', () => {
    const previousDocument = globalThis.document;
    const previousLocale = i18n.locale;
    const status = fakeNode(); status.dataset = {};
    const trigger = fakeNode(); trigger.dataset = {};
    globalThis.document = {
        getElementById: id => id === 'cloud-status' ? status : id === 'btn-cloud-boards' ? trigger : null,
        createElement: () => fakeNode()
    };
    try {
        const manager = Object.create(CloudBoards.prototype);
        Object.assign(manager, {
            isCloudBoard: true,
            isReadOnly: true,
            connection: { status: 'saved' },
            activeBoard: { title: 'Owner' },
            statusOverride: ''
        });

        i18n.locale = 'en';
        manager._renderStatus();
        assert.deepEqual(status.children.map(child => child.textContent), [
            'Cloud board synced', ' · ', 'Owner', ' · ', 'Viewer'
        ]);
        assert.equal(status.children[2].className, 'whiteboard-user-content');

        i18n.locale = 'zh-TW';
        manager._renderStatus();
        assert.deepEqual(status.children.map(child => child.textContent), [
            '雲端已同步', ' · ', 'Owner', ' · ', '檢視者'
        ]);
    } finally {
        i18n.locale = previousLocale;
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('cloud board pages load before recovery drafts until the list is complete', async () => {
    const previousDocument = globalThis.document;
    const errorBox = fakeNode();
    globalThis.document = {
        createElement: () => fakeNode(),
        getElementById: id => id === 'cloud-error' ? errorBox : null
    };
    try {
        const manager = Object.create(CloudBoards.prototype);
        const list = fakeNode();
        const firstBoard = fakeNode(); firstBoard.textContent = 'Board 1';
        const recovery = fakeNode(); recovery.textContent = 'Recovery draft';
        list.append(firstBoard, recovery);
        const requests = [];
        let failFirstPageRequest = true;
        manager._api = async path => {
            requests.push(path);
            if (path.endsWith('offset=200') && failFirstPageRequest) {
                failFirstPageRequest = false;
                throw new Error('temporary network failure');
            }
            if (path.endsWith('offset=200')) {
                return { boards: [{ id: '201', title: 'Board 201' }], hasMore: true, nextOffset: 400 };
            }
            return { boards: [{ id: '401', title: 'Board 401' }], hasMore: false, nextOffset: null };
        };
        manager._showError = error => { errorBox.textContent = error.message; };
        manager._boardRow = board => {
            const row = fakeNode(); row.textContent = board.title; return row;
        };
        const seenBoardIds = new Set(['1']);
        const recoveryRows = [recovery];

        manager._appendBoardPageControl(list, recoveryRows, 200, () => true, seenBoardIds);
        let moreButton = list.children.find(node => node.textContent === '載入更多白板');
        await moreButton.listeners.click();
        assert.equal(moreButton.disabled, false);
        assert.equal(errorBox.textContent, 'temporary network failure');
        await moreButton.listeners.click();
        assert.equal(errorBox.textContent, '');
        moreButton = list.children.find(node => node.textContent === '載入更多白板');
        assert.ok(moreButton);
        await moreButton.listeners.click();

        assert.deepEqual(requests, [
            '/api/boards?offset=200', '/api/boards?offset=200', '/api/boards?offset=400'
        ]);
        assert.deepEqual(list.children.map(node => node.textContent), [
            'Board 1', 'Board 201', 'Board 401', 'Recovery draft'
        ]);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('initial cloud board render offers the next page when more boards exist', async context => {
    const { manager, requests, rows } = openPanel(context);
    const rendering = manager._renderPanel();
    await nextTurn();
    requests[0].resolve({ boards: [{ id: '1', title: 'Board 1' }], hasMore: true, nextOffset: 200 });
    await rendering;
    assert.deepEqual(rows().map(row => row.textContent), ['Board 1', '載入更多白板']);
});

test('partial share URLs scrub bearer tokens while preserving unrelated URL fragments', async () => {
    const previousLocation = globalThis.location;
    const previousHistory = globalThis.history;
    const cases = [
        {
            href: 'https://whiteboard.example/?share=query-secret#section',
            search: '?share=query-secret', hash: '#section',
            expected: '/#section'
        },
        {
            href: `https://whiteboard.example/#board=${'a'.repeat(32)}&share=fragment-secret`,
            search: '', hash: `#board=${'a'.repeat(32)}&share=fragment-secret`,
            expected: '/'
        },
        {
            href: `https://whiteboard.example/?board=${'a'.repeat(32)}&share=query-secret#board=${'b'.repeat(32)}&share=stale-secret`,
            search: `?board=${'a'.repeat(32)}&share=query-secret`,
            hash: `#board=${'b'.repeat(32)}&share=stale-secret`,
            expected: '/'
        }
    ];

    try {
        const manager = Object.create(CloudBoards.prototype);
        manager._configured = () => false;
        for (const item of cases) {
            let replacedUrl = null;
            globalThis.location = { href: item.href, search: item.search, hash: item.hash };
            globalThis.history = {
                state: null,
                replaceState(_state, _title, url) { replacedUrl = url; }
            };
            await manager._openSharedUrl();
            assert.equal(replacedUrl, item.expected);
        }
    } finally {
        if (previousLocation === undefined) delete globalThis.location;
        else globalThis.location = previousLocation;
        if (previousHistory === undefined) delete globalThis.history;
        else globalThis.history = previousHistory;
    }
});

test('an error is shown in the open dialog, and as a message when there is none', context => {
    const box = Object.assign(fakeNode(), { scrolled: 0, scrollIntoView() { this.scrolled++; } }), toasts = [];
    globalThis.document = { getElementById: () => box };
    context.after(() => delete globalThis.document);
    const manager = Object.assign(Object.create(CloudBoards.prototype), { app: { _toast: text => toasts.push(text) }, modal: { hidden: false } });
    manager._showError(new Error('first'));
    manager.modal.hidden = true;
    manager._showError(new Error('second'));
    assert.deepEqual([box.textContent, box.scrolled, toasts], ['first', 1, ['second']]);
});

test('a board known by the sync code and by a link is listed once, unless the link still has edits to upload', async context => {
    const { manager, requests, rows } = openPanel(context);
    const [mine, theirs] = ['c', 'd'].map(letter => letter.repeat(32));
    for (const id of [mine, theirs]) rememberSharedBoard({ id, title: id === mine ? 'Mine' : 'Theirs', role: 'editor', token: `token-${id}` });
    let unsent = new Set();
    context.mock.method(PendingUpdates, 'boardIds', async userId => (userId === 'guest' ? unsent : new Set()));
    const list = async () => {
        const rendering = manager._renderPanel();
        await nextTurn();
        requests.at(-1).resolve({ boards: [{ id: mine, title: 'Mine (own)' }] });
        await rendering;
        return rows().slice(2).map(row => row.children[0].children.map(child => child.textContent || '').join('|'));
    };
    assert.deepEqual((await list()).map(text => text.split('|')[0]), ['Theirs']);

    unsent = new Set([mine, theirs]);
    assert.deepEqual((await list()).map(text => /尚未上傳/.test(text)), [true, true]);
    // The board is open, but by the sync code: what the link left behind is not being uploaded.
    Object.assign(manager, { activeBoard: { id: mine }, access: { code: CODE } });
    assert.deepEqual((await list()).map(text => /尚未上傳/.test(text)), [true, true]);
    Object.assign(manager, { activeBoard: { id: theirs }, access: { shareToken: `token-${theirs}` } });
    assert.deepEqual((await list()).map(text => /尚未上傳/.test(text)), [false, true]);

    // Taking a board with waiting edits off the list deletes them, so that takes a yes.
    const clear = context.mock.method(PendingUpdates, 'clear', async () => {});
    const remove = () => rows().at(-1).children[1].children[1].listeners.click();
    globalThis.confirm = () => false;
    context.after(() => delete globalThis.confirm);
    manager._renderPanel = async () => {};
    await remove();
    assert.deepEqual([clear.mock.callCount(), sharedBoards().length], [0, 2]);
    globalThis.confirm = () => true;
    await remove();
    assert.deepEqual([clear.mock.calls[0].arguments, sharedBoards().length], [['guest', mine], 1]);
});

test('edits that wait for a board deleted on another device are saved, once the whole list is known', async context => {
    const { manager, requests } = openPanel(context);
    const [listed, gone, open] = ['a', 'b', 'c'].map(letter => letter.repeat(32)), rescued = [];
    context.mock.method(PendingUpdates, 'boardIds', async userId => new Set(userId === 'guest' ? [] : [listed, gone, open]));
    manager._rescueWaitingEdits = async (userId, { id }) => { rescued.push(id); };
    manager.activeBoard = { id: open };
    for (const hasMore of [true, false]) {
        assert.deepEqual(rescued, []);
        const rendering = manager._renderPanel();
        await nextTurn();
        requests.at(-1).resolve({ boards: [{ id: listed, title: '' }], hasMore });
        await rendering;
    }
    assert.deepEqual(rescued, [gone]);
});

test('the sync code is covered again whenever it goes out of sight', () => {
    let covered = 0;
    const manager = Object.assign(Object.create(CloudBoards.prototype), {
        modal: { setAttribute() {} }, syncCodePanel: { root: {}, reset() { covered++; } }
    });
    manager._showBoardList(true);
    assert.equal(covered, 0);
    manager._showBoardList(false);
    assert.equal(covered, 1);
    manager.closePanel();
    assert.equal(covered, 2);
});

test('a damaged draft is still listed, and clearing it leaves the cached board alone', async () => {
    const previousDocument = globalThis.document;
    const previousLocalStorage = globalThis.localStorage;
    const previousConfirm = globalThis.confirm;
    const boardId = 'b'.repeat(32);
    const manager = Object.create(CloudBoards.prototype);
    const cacheKey = manager._cloudCacheKey('user_a', boardId);
    const recoveryKey = `${cacheKey}_recovery_1`;
    const values = new Map([[cacheKey, '{"elements":[]}'], [recoveryKey, '{damaged']]);
    const makeNode = () => ({
        children: [],
        listeners: {},
        append(...children) {
            this.children.push(...children);
            this.textContent = (this.textContent || '') + children.map(child => child.textContent || '').join('');
        },
        addEventListener(name, handler) { this.listeners[name] = handler; }
    });
    globalThis.document = {
        createElement: makeNode,
        createTextNode: textContent => ({ textContent }),
        getElementById: () => null
    };
    globalThis.localStorage = {
        get length() { return values.size; },
        key(index) { return [...values.keys()][index] || null; },
        getItem(key) { return values.get(key) ?? null; },
        removeItem(key) { values.delete(key); }
    };
    globalThis.confirm = () => true;
    let downloaded = null;
    Object.assign(manager, {
        _renderPanel: async () => {},
        _downloadRecoveryDraft(key, id) { downloaded = [key, id]; }
    });

    try {
        const [row] = manager._draftRows();
        assert.ok(row);
        const info = row.children[0];
        const actions = row.children[1];
        assert.equal(info.children[0].textContent, '未同步草稿：白板復原草稿');
        assert.equal(actions.children.length, 2);
        actions.children[0].listeners.click();
        assert.deepEqual(downloaded, [recoveryKey, boardId]);
        await actions.children[1].listeners.click();
        assert.deepEqual([...values.keys()], [cacheKey]);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
        if (previousLocalStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = previousLocalStorage;
        if (previousConfirm === undefined) delete globalThis.confirm;
        else globalThis.confirm = previousConfirm;
    }
});

test('undo and redo can flush a pending local cloud change before history runs', () => {
    const manager = Object.create(CloudBoards.prototype);
    let synced = 0;
    const connection = { syncLocalState() { synced++; return true; } };
    Object.assign(manager, {
        connection,
        isReadOnly: false,
        syncTimer: setTimeout(() => {}, 60_000)
    });

    assert.equal(manager._flushPendingLocalChange(connection), true);
    assert.equal(synced, 1);
    assert.equal(manager.syncTimer, null);
    assert.equal(manager._flushPendingLocalChange(connection), true);
    assert.equal(synced, 1);

    manager.syncTimer = setTimeout(() => {}, 60_000);
    connection.syncLocalState = () => false;
    assert.equal(manager._flushPendingLocalChange(connection), false);
    assert.equal(manager.syncTimer, null);
});

test('opening another cloud board blocks edits while flushing and restores access on failure', async context => {
    stayOnBoard(context);
    useBrowser(context);
    let resolveFlush;
    const readOnlyStates = [];
    const manager = Object.create(CloudBoards.prototype);
    const app = {
        elements: [],
        camera: { x: 0, y: 0, zoom: 1 },
        autosaveKey: 'cloud-a',
        _finishInlineEditing() {},
        _finishTextEditing() {},
        _dismissPendingDialogs() {},
        _flushAutosave() {}
    };
    Object.assign(manager, {
        app,
        activeBoard: { id: 'board-a', role: 'owner' },
        access: { userId: 'user-1', code: CODE },
        boardOpenRevision: 0,
        isCloudBoard: true,
        isReadOnly: false,
        connection: {
            everSynced: true, hasUnconfirmed: true, syncLocalState() { return true; }, async savePending() { return false; },
            flush() { return new Promise(resolve => { resolveFlush = resolve; }); }
        },
        _cloudCacheKey() { return 'cloud-b'; },
        _setReadOnly(readOnly) { readOnlyStates.push(readOnly); }
    });

    const opening = manager.openBoard({ id: 'board-b', role: 'owner' });
    assert.equal(manager.isReadOnly, true);
    assert.deepEqual(readOnlyStates, [true]);
    resolveFlush(false);
    await assert.rejects(opening, /尚未同步/);
    assert.equal(manager.isReadOnly, false);
    assert.deepEqual(readOnlyStates, [true, false]);
});

test('saving a cloud copy blocks edits until creation completes and unlocks after failure', async context => {
    useBrowser(context);
    const creating = deferred();
    const readOnlyStates = [];
    const originalPrompt = globalThis.prompt;
    globalThis.prompt = () => 'copy';
    const manager = Object.create(CloudBoards.prototype);
    Object.assign(manager, {
        app: {
            elements: [],
            camera: { x: 0, y: 0, zoom: 1 },
            _finishInlineEditing() {},
            _finishTextEditing() {},
            _dismissPendingDialogs() {}
        },
        isCloudBoard: false,
        isReadOnly: false,
        connection: null,
        _api: () => creating.promise,
        _setReadOnly(readOnly) { readOnlyStates.push(readOnly); },
        _showError() {}
    });

    try {
        const saving = manager.saveCurrentBoard();
        assert.equal(manager.isReadOnly, true);
        assert.deepEqual(readOnlyStates, [true]);
        creating.reject(new Error('create failed'));
        await saving;
        assert.equal(manager.isReadOnly, false);
        assert.deepEqual(readOnlyStates, [true, false]);
    } finally {
        if (originalPrompt === undefined) delete globalThis.prompt;
        else globalThis.prompt = originalPrompt;
    }
});

test('returning to local restores autosave state when the saved local snapshot is invalid', async () => {
    const manager = Object.create(CloudBoards.prototype);
    const connection = { status: 'saved', async flush() { return true; }, disconnect() {} };
    const app = {
        autosaveKey: 'cloud-board-key',
        _skipAutosave: false,
        _finishTextEditing() {},
        _dismissPendingDialogs() {},
        _flushAutosave() {},
        _refreshUI() {},
        _tryLoadAutosave() {}
    };
    Object.assign(manager, {
        app,
        boardOpenRevision: 0,
        isCloudBoard: true,
        isReadOnly: false,
        connection,
        activeBoard: { id: 'board-a', role: 'owner' },
        localSnapshot: { elements: [null] },
        localAutosaveKey: 'local-board-key',
        modal: null,
        _setReadOnly() {}
    });

    await assert.rejects(manager.returnToLocal(), /無效的白板物件/);
    assert.equal(app._skipAutosave, false);
    assert.equal(app.autosaveKey, 'cloud-board-key');
    assert.equal(manager.isCloudBoard, true);
    assert.equal(manager.connection, connection);
});

test('returning to local blocks edits until cloud changes are acknowledged', async context => {
    stayOnBoard(context);
    let resolveFlush;
    const connection = {
        status: 'saved',
        everSynced: true, hasUnconfirmed: true, syncLocalState() { return true; }, async savePending() { return false; },
        flush() { return new Promise(resolve => { resolveFlush = resolve; }); },
        disconnect() {}
    };
    const manager = Object.create(CloudBoards.prototype);
    Object.assign(manager, {
        app: {
            autosaveKey: 'cloud-board-key',
            _finishTextEditing() {},
            _dismissPendingDialogs() {},
            _flushAutosave() {}
        },
        boardOpenRevision: 0,
        isCloudBoard: true,
        isReadOnly: false,
        connection,
        localSnapshot: { elements: [] },
        localAutosaveKey: 'local-board-key',
        _setReadOnly() {}
    });
    const pendingReturn = manager.returnToLocal();

    assert.equal(manager.isReadOnly, true);
    manager.onLocalChange();
    assert.equal(manager.syncTimer ?? null, null);
    resolveFlush(false);
    await assert.rejects(pendingReturn, /尚未同步/);
    assert.equal(manager.isReadOnly, false);
    assert.equal(manager.isCloudBoard, true);
    assert.equal(manager.connection, connection);
});

test('returning to local restores edit access when the cloud flush rejects', async () => {
    const flushError = new Error('socket send failed');
    const connection = {
        status: 'saved',
        async flush() { throw flushError; },
        disconnect() {}
    };
    const manager = Object.create(CloudBoards.prototype);
    Object.assign(manager, {
        app: {
            autosaveKey: 'cloud-board-key',
            _finishTextEditing() {},
            _dismissPendingDialogs() {},
            _flushAutosave() {}
        },
        boardOpenRevision: 0,
        isCloudBoard: true,
        isReadOnly: false,
        connection,
        _setReadOnly() {}
    });

    await assert.rejects(manager.returnToLocal(), error => error === flushError);
    assert.equal(manager.isReadOnly, false);
    assert.equal(manager.isCloudBoard, true);
    assert.equal(manager.connection, connection);
});

test('returning to local restores the saved board before disconnecting the cloud session', async () => {
    let disconnected = false;
    let inlineEditFinished = false;
    let autosaveSawFinishedEdit = false;
    let flushSawFinishedEdit = false;
    const connection = {
        status: 'saved',
        async flush() { flushSawFinishedEdit = inlineEditFinished; return true; },
        disconnect() { disconnected = true; }
    };
    const app = {
        elements: [{ id: 'cloud-element' }],
        camera: { x: 20, y: 30, zoom: 2 },
        autosaveKey: 'cloud-key',
        _skipAutosave: false,
        selectionManager: { clear() {} },
        history: { clear() {} },
        renderer: { markDirty() {} },
        layerManager: { _reindex: () => app.elements.forEach((element, index) => {
            element.zIndex = index;
        }) },
        _finishTextEditing() {},
        _finishInlineEditing() { inlineEditFinished = true; },
        _dismissPendingDialogs() {},
        _flushAutosave() { autosaveSawFinishedEdit = inlineEditFinished; },
        _refreshUI() {},
        _tryLoadAutosave() {}
    };
    const manager = Object.create(CloudBoards.prototype);
    Object.assign(manager, {
        app,
        boardOpenRevision: 0,
        isCloudBoard: true,
        isReadOnly: false,
        connection,
        activeBoard: { id: 'board-a', role: 'owner' },
        localSnapshot: {
            elements: [{ id: 'local-element', type: 'rectangle', x: 1, y: 2, width: 10, height: 12 }],
            camera: { x: 3, y: 4, zoom: 1 }
        },
        localAutosaveKey: 'local-key',
        _setReadOnly() {}
    });

    assert.equal(await manager.returnToLocal(), true);
    assert.equal(inlineEditFinished, true);
    assert.equal(autosaveSawFinishedEdit, true);
    assert.equal(flushSawFinishedEdit, true);
    assert.equal(disconnected, true);
    assert.equal(manager.isCloudBoard, false);
    assert.equal(manager.connection, null);
    assert.equal(app.autosaveKey, 'local-key');
    assert.deepEqual(app.elements.map(element => element.id), ['local-element']);
    assert.deepEqual(app.camera, { x: 3, y: 4, zoom: 1 });
    assert.equal(app._skipAutosave, false);
});

test('without a connection, edits kept on this device let the user leave the board', async () => {
    const toasts = [];
    const boards = Object.assign(Object.create(CloudBoards.prototype), { app: { _toast: text => toasts.push(text) } });
    const connection = {
        everSynced: true, hasUnconfirmed: true, localDirty: false, stored: true,
        async flush() { return false; }, syncLocalState() { return true; }, async savePending() { return this.stored; }
    };
    boards.connection = connection;
    assert.equal(await boards._flushOrKeep(), true);
    assert.match(toasts[0], /下次開啟/);
    connection.stored = false;
    assert.equal(await boards._flushOrKeep(), false, 'nothing on disk: stay on the board');
    connection.everSynced = false;
    connection.localDirty = true;
    assert.equal(await boards._flushOrKeep(), false, 'edits made before the first synchronization are not in the document');
});
