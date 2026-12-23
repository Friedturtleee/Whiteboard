import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudBoards } from '../js/network/CloudBoards.js';
import { i18n } from '../js/ui/I18n.js';

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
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

/** The user does not want to leave a board whose edits would be lost. */
function stayOnBoard(context) {
    globalThis.confirm = () => false;
    context.after(() => delete globalThis.confirm);
}

test('a stale cloud-board list response cannot replace the newly signed-in account list', async () => {
    const previousDocument = globalThis.document;
    const nodes = new Map([
        ['cloud-board-list', fakeNode()],
        ['cloud-identity', fakeNode()],
        ['cloud-error', fakeNode()],
        ['cloud-save-current', fakeNode()],
        ['cloud-return-local', fakeNode()],
        ['cloud-signout', fakeNode()]
    ]);
    globalThis.document = {
        getElementById: id => nodes.get(id) || null,
        createElement: () => fakeNode()
    };

    try {
        const manager = Object.create(CloudBoards.prototype);
        Object.assign(manager, {
            panelRenderRevision: 0,
            clerkIdentityRevision: 0,
            modal: { isConnected: true },
            clerk: { user: { id: 'user_a', fullName: 'Account A' } },
            isCloudBoard: false,
            accountRecoveryPending: false,
            _loadClerk: async function () { return this.clerk; },
            _localRecoveryRows: () => [],
            _boardRow: board => `board:${board.title}`
        });
        const requests = [];
        manager._api = () => {
            const request = deferred();
            requests.push(request);
            return request.promise;
        };

        const oldRender = manager._renderPanel();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(requests.length, 1);

        manager.clerk.user = { id: 'user_b', fullName: 'Account B' };
        manager.clerkIdentityRevision++;
        const currentRender = manager._renderPanel();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(requests.length, 2);

        requests[1].resolve({ boards: [{ title: 'B private board' }] });
        await currentRender;
        requests[0].resolve({ boards: [{ title: 'A private board' }] });
        await oldRender;

        assert.deepEqual(nodes.get('cloud-board-list').children, ['board:B private board']);
        assert.equal(nodes.get('cloud-identity').children[0].textContent, 'Account B');
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('cloud account names are wrapped as user content', () => {
    const previousDocument = globalThis.document;
    globalThis.document = { createElement: () => fakeNode() };
    try {
        const manager = Object.create(CloudBoards.prototype);
        const identity = fakeNode();
        manager._setIdentity(identity, { fullName: '設定' }, '已登入');
        assert.equal(identity.children.length, 1);
        assert.equal(identity.children[0].className, 'whiteboard-user-content');
        assert.equal(identity.children[0].textContent, '設定');

        manager._setIdentity(identity, null, '已登入');
        assert.equal(identity.children.length, 0);
        assert.equal(identity.textContent, '已登入');
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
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
        assert.equal(metadata.children[0].textContent, '擁有者');
        assert.equal(metadata.children[1].textContent, ' · ');
        assert.ok(metadata.children[2].textContent);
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
        dateLabel = row.children[0].children[1].children[2];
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

test('signing out clears the previously rendered account board list', async () => {
    const previousDocument = globalThis.document;
    const nodes = new Map([
        ['cloud-board-list', fakeNode()],
        ['cloud-identity', fakeNode()],
        ['cloud-error', fakeNode()],
        ['cloud-save-current', fakeNode()],
        ['cloud-return-local', fakeNode()],
        ['cloud-signout', fakeNode()]
    ]);
    globalThis.document = {
        getElementById: id => nodes.get(id) || null,
        createElement: () => fakeNode()
    };

    try {
        const manager = Object.create(CloudBoards.prototype);
        Object.assign(manager, {
            panelRenderRevision: 0,
            clerkUserId: 'user_a',
            clerkIdentityRevision: 4,
            clerk: { user: { id: 'user_a', fullName: 'Account A' } },
            activeUserId: null,
            modal: { isConnected: true },
            isCloudBoard: false,
            accountRecoveryPending: false,
            _loadClerk: async function () { return this.clerk; },
            _localRecoveryRows: () => [],
            _api: async () => ({ boards: [{ id: 'private-board', title: 'Private board' }] }),
            _boardRow: board => `private:${board.title}`,
            _showError: error => { throw error; }
        });

        await manager._renderPanel();
        assert.ok(nodes.get('cloud-board-list').children.includes('private:Private board'));

        manager.clerk.user = null;
        manager._handleClerkIdentityChange(null);
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(manager.clerkUserId, null);
        assert.equal(manager.clerkIdentityRevision, 5);
        assert.equal(nodes.get('cloud-identity').textContent, '登入後查看雲端白板。');
        assert.equal(nodes.get('cloud-board-list').children.includes('private:Private board'), false);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
});

test('a pending board-list response cannot restore private boards after sign-out', async () => {
    const previousDocument = globalThis.document;
    const nodes = new Map([
        ['cloud-board-list', fakeNode()],
        ['cloud-identity', fakeNode()],
        ['cloud-error', fakeNode()],
        ['cloud-save-current', fakeNode()],
        ['cloud-return-local', fakeNode()],
        ['cloud-signout', fakeNode()]
    ]);
    globalThis.document = {
        getElementById: id => nodes.get(id) || null,
        createElement: () => fakeNode()
    };

    try {
        const manager = Object.create(CloudBoards.prototype);
        Object.assign(manager, {
            panelRenderRevision: 0,
            clerkIdentityRevision: 0,
            clerkUserId: 'user_a',
            clerk: { user: { id: 'user_a', fullName: 'Account A' } },
            modal: { isConnected: true },
            isCloudBoard: false,
            accountRecoveryPending: false,
            _loadClerk: async function () { return this.clerk; },
            _localRecoveryRows: () => [],
            _boardRow: board => `private:${board.title}`,
            _showError: error => { throw error; }
        });
        const request = deferred();
        manager._api = () => request.promise;

        const oldRender = manager._renderPanel();
        await new Promise(resolve => setImmediate(resolve));
        manager.clerk.user = null;
        manager._handleClerkIdentityChange(null);
        await new Promise(resolve => setImmediate(resolve));
        request.resolve({ boards: [{ title: 'Private account board' }] });
        await oldRender;

        assert.equal(nodes.get('cloud-identity').textContent, '登入後查看雲端白板。');
        assert.equal(
            nodes.get('cloud-board-list').children.includes('private:Private account board'),
            false
        );
    } finally {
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

test('initial cloud board render offers the next page when more boards exist', async () => {
    const previousDocument = globalThis.document;
    const nodes = new Map([
        ['cloud-board-list', fakeNode()],
        ['cloud-identity', fakeNode()],
        ['cloud-error', fakeNode()],
        ['cloud-save-current', fakeNode()],
        ['cloud-return-local', fakeNode()],
        ['cloud-signout', fakeNode()]
    ]);
    globalThis.document = {
        getElementById: id => nodes.get(id) || null,
        createElement: () => fakeNode()
    };

    try {
        const manager = Object.create(CloudBoards.prototype);
        Object.assign(manager, {
            panelRenderRevision: 0,
            clerkIdentityRevision: 0,
            clerk: { user: { id: 'user_a', fullName: 'Account A' } },
            modal: { isConnected: true },
            isCloudBoard: false,
            accountRecoveryPending: false,
            _loadClerk: async function () { return this.clerk; },
            _localRecoveryRows: () => [],
            _api: async () => ({
                boards: [{ id: '1', title: 'Board 1' }],
                hasMore: true,
                nextOffset: 200
            }),
            _boardRow: board => {
                const row = fakeNode(); row.textContent = board.title; return row;
            },
            _showError: error => { throw error; }
        });

        await manager._renderPanel();

        assert.deepEqual(
            nodes.get('cloud-board-list').children.map(row => row.textContent),
            ['Board 1', '載入更多白板']
        );
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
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

test('opening a cloud board is blocked while its unsynced recovery draft is pending', async () => {
    const previousLocalStorage = globalThis.localStorage;
    const boardId = 'a'.repeat(32);
    const manager = Object.create(CloudBoards.prototype);
    let appTouched = false;
    Object.assign(manager, {
        boardOpenRevision: 0,
        accountRecoveryPending: false,
        clerk: { user: { id: 'user_a' } },
        app: { _finishTextEditing() { appTouched = true; } }
    });
    const recoveryKey = manager._cloudRecoveryKey('user_a', boardId);
    globalThis.localStorage = {
        getItem: key => key === recoveryKey ? JSON.stringify({ boardId, title: 'Unsynced' }) : null
    };

    try {
        await assert.rejects(
            manager.openBoard({ id: boardId, role: 'owner' }),
            /尚未同步/
        );
        assert.equal(appTouched, false);
    } finally {
        if (previousLocalStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = previousLocalStorage;
    }
});

test('opening a cloud board fails clearly when local storage blocks recovery checks', async () => {
    const previousLocalStorage = globalThis.localStorage;
    let appTouched = false;
    const manager = Object.create(CloudBoards.prototype);
    Object.assign(manager, {
        boardOpenRevision: 0,
        accountRecoveryPending: false,
        clerk: { user: { id: 'user_a' } },
        app: { _finishTextEditing() { appTouched = true; } }
    });
    globalThis.localStorage = { getItem() { throw new Error('storage blocked'); } };

    try {
        await assert.rejects(
            manager.openBoard({ id: 'a'.repeat(32), role: 'owner' }),
            /無法檢查本機草稿/
        );
        assert.equal(appTouched, false);
    } finally {
        if (previousLocalStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = previousLocalStorage;
    }
});

test('cloud-board cleanup preserves a cached snapshot while a recovery marker exists', () => {
    const previousLocalStorage = globalThis.localStorage;
    const values = new Map();
    const manager = Object.create(CloudBoards.prototype);
    const cacheKey = manager._cloudCacheKey('user_a', 'a'.repeat(32));
    const recoveryKey = manager._cloudRecoveryKey('user_a', 'a'.repeat(32));
    values.set(cacheKey, '{"elements":["unsynced"]}');
    values.set(recoveryKey, '{"boardId":"' + 'a'.repeat(32) + '"}');
    globalThis.localStorage = {
        getItem: key => values.get(key) || null,
        removeItem: key => values.delete(key)
    };

    try {
        assert.equal(manager._removeCloudCacheUnlessRecovery('user_a', 'a'.repeat(32)), false);
        assert.equal(values.get(cacheKey), '{"elements":["unsynced"]}');
        values.delete(recoveryKey);
        assert.equal(manager._removeCloudCacheUnlessRecovery('user_a', 'a'.repeat(32)), true);
        assert.equal(values.has(cacheKey), false);
    } finally {
        if (previousLocalStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = previousLocalStorage;
    }
});

test('a damaged recovery marker still exposes its draft for download or cleanup', async () => {
    const previousDocument = globalThis.document;
    const previousLocalStorage = globalThis.localStorage;
    const previousConfirm = globalThis.confirm;
    const boardId = 'b'.repeat(32);
    const manager = Object.create(CloudBoards.prototype);
    const cacheKey = manager._cloudCacheKey('user_a', boardId);
    const recoveryKey = manager._cloudRecoveryKey('user_a', boardId);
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
        _downloadRecoveryDraft(userId, id) { downloaded = [userId, id]; }
    });

    try {
        const [row] = manager._localRecoveryRows('user_a');
        assert.ok(row);
        const info = row.children[0];
        const actions = row.children[1];
        assert.equal(info.children[0].textContent, '未同步草稿：白板復原草稿');
        assert.equal(actions.children.length, 2);
        actions.children[0].listeners.click();
        assert.deepEqual(downloaded, ['user_a', boardId]);
        await actions.children[1].listeners.click();
        assert.equal(values.has(cacheKey), false);
        assert.equal(values.has(recoveryKey), false);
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
        activeUserId: 'user-1',
        boardOpenRevision: 0,
        clerkIdentityRevision: 0,
        clerk: { user: { id: 'user-1' } },
        isCloudBoard: true,
        isReadOnly: false,
        connection: {
            everSynced: true, hasUnconfirmed: true, syncLocalState() { return true; }, async savePending() { return false; },
            flush() { return new Promise(resolve => { resolveFlush = resolve; }); }
        },
        _hasCloudRecoveryDraft() { return false; },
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

test('saving a cloud copy blocks edits until creation completes and unlocks after failure', async () => {
    let resolveClerk;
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
        accountRecoveryPending: false,
        clerkIdentityRevision: 0,
        isCloudBoard: false,
        isReadOnly: false,
        connection: null,
        _loadClerk() { return new Promise(resolve => { resolveClerk = resolve; }); },
        _token: async () => 'owner-token',
        _api: async () => { throw new Error('create failed'); },
        _setReadOnly(readOnly) { readOnlyStates.push(readOnly); },
        _showError() {}
    });

    try {
        const saving = manager.saveCurrentBoard();
        assert.equal(manager.isReadOnly, true);
        assert.deepEqual(readOnlyStates, [true]);
        resolveClerk({ user: { id: 'user-1' } });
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
        accountRecoveryPending: false,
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
        accountRecoveryPending: false,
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
        accountRecoveryPending: false,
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
        accountRecoveryPending: false,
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
