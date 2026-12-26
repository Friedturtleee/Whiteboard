import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createSyncCode, currentSyncCode, displayName, forgetSharedBoard, forgetSyncCode, formatSyncCode, markSyncCodeNoted,
    maskSyncCode, parseSyncCode, rememberSharedBoard, setDisplayName, sharedBoards, syncCodes, useSyncCode
} from '../js/network/CloudIdentity.js';
import { SharePanel } from '../js/network/SharePanel.js';
import { SyncCodePanel } from '../js/network/SyncCodePanel.js';
import { getUserId } from '../server/src/auth.mjs';

const CODE = 'A'.repeat(25), OTHER_CODE = 'B'.repeat(25);

function useStorage(context) {
    const values = new Map();
    globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) };
    context.after(() => delete globalThis.localStorage);
    return values;
}

/** Just enough of a page to fill in and press what SyncCodePanel builds. */
function usePage(context) {
    const element = tag => ({
        tag, children: [], listeners: {}, textContent: '', value: '',
        append(...children) { this.children.push(...children); },
        replaceChildren(...children) { this.children = children; },
        addEventListener(name, listener) { this.listeners[name] = listener; },
        setAttribute(name, value) { this[name] = value; },
        focus() {}, select() {}
    });
    globalThis.document = { createElement: element, getElementById: () => null };
    const questions = [];
    globalThis.confirm = question => { questions.push(question); return questions.answer; };
    const previousClipboard = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const clipboard = { text: null, async writeText(text) { if (this.refuses) throw new Error('refused'); this.text = text; } };
    Object.defineProperty(globalThis, 'navigator', { value: { clipboard }, configurable: true });
    context.after(() => {
        delete globalThis.document;
        delete globalThis.confirm;
        Object.defineProperty(globalThis, 'navigator', previousClipboard);
    });
    return { questions, clipboard };
}

const all = (node, test) => [...(test(node) ? [node] : []), ...(node.children || []).flatMap(child => all(child, test))];
const settle = () => new Promise(resolve => setImmediate(resolve));

test('a new sync code is one the server accepts, and no two are alike', async context => {
    useStorage(context);
    const codes = Array.from({ length: 200 }, () => createSyncCode().code);
    assert.equal(new Set(codes).size, 200);
    assert.equal(new Set(codes.join('')).size, 32, 'every character of the alphabet is used');
    const userId = code => getUserId(new Request('https://w.test', { headers: { Authorization: `Bearer ${code}` } }));
    assert.equal((await Promise.all(codes.map(userId))).includes(null), false);
    assert.equal(currentSyncCode().code, codes.at(-1));
    assert.equal(currentSyncCode().noted, undefined);
});

test('a sync code is understood however it is written, and nothing else is taken for one', () => {
    const code = '0123456789ABCDEFGHJKMNP10';
    assert.equal(formatSyncCode(code), '01234-56789-ABCDE-FGHJK-MNP10');
    for (const text of [
        code, formatSyncCode(code), code.toLowerCase(), 'O1234 56789 abcde fghjk mnpIo', '\n01234\t56789—ABCDE–FGHJK_MNPl0 ',
        '０１２３４５６７８９ＡＢＣＤＥＦＧＨＪＫＭＮＰ１０'
    ]) assert.equal(parseSyncCode(text), code, text);
    for (const text of ['', null, undefined, code.slice(1), `${code}0`, code.replace('A', 'U'), maskSyncCode(code), 'https://example.com']) {
        assert.equal(parseSyncCode(text), null, String(text));
    }
    assert.equal(maskSyncCode(code).includes('56789'), false);
});

test('former codes stay on the device under the same name until they are removed', context => {
    useStorage(context);
    const first = useSyncCode(CODE);
    const second = useSyncCode(OTHER_CODE, { noted: true });
    assert.notEqual(first.id, second.id);
    markSyncCodeNoted(CODE);
    assert.deepEqual(useSyncCode(CODE), { ...first, noted: true });
    assert.deepEqual(syncCodes().map(({ code }) => code), [CODE, OTHER_CODE]);
    forgetSyncCode(CODE);
    assert.deepEqual(currentSyncCode(), second);
});

test('damaged or forbidden storage neither breaks the page nor hands out a code that would be lost', context => {
    const values = useStorage(context);
    for (const text of ['{damaged', 'null', '{}', '[null, 5, {"code":"short","id":"x"}, {"code":"' + CODE + '"}]']) {
        values.set('cp_whiteboard_sync_codes', text);
        values.set('cp_whiteboard_shared_boards', text);
        assert.deepEqual([syncCodes(), sharedBoards()], [[], []]);
    }
    globalThis.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    assert.deepEqual([currentSyncCode(), sharedBoards(), displayName()], [null, [], '']);
    assert.throws(createSyncCode, /同步碼留不住/);
    assert.doesNotThrow(() => rememberSharedBoard({ id: 'a'.repeat(32), title: '', role: 'viewer', token: 't' }));
    assert.equal(setDisplayName(' Ann '), 'Ann');
});

test('a board opened with a newer link replaces the old one, but an editing link is not lost to a view-only one', context => {
    useStorage(context);
    const board = (role, token, id = 'a'.repeat(32)) => ({ id, title: 'Theirs', role, token });
    for (const item of [board('editor', '1'), board('viewer', '2'), board('editor', '3')]) rememberSharedBoard(item);
    assert.deepEqual(sharedBoards().map(({ role, token }) => role + token), ['editor3', 'viewer2']);
    forgetSharedBoard(board('viewer', '2'));
    assert.deepEqual(sharedBoards().map(({ token }) => token), ['3']);
    for (let index = 0; index < 120; index++) rememberSharedBoard(board('viewer', 't', String(index).padStart(32, '0')));
    assert.equal(sharedBoards().length, 100);
});

test('a code from another device is used only when it has boards and the user agrees', async context => {
    useStorage(context);
    const { questions } = usePage(context);
    useSyncCode(CODE);
    const errors = [], asked = [];
    const cloud = {
        app: { _toast() {} }, _renderPanel: async () => {}, _showError: error => errors.push(error.message),
        _api: async (path, { code }) => { asked.push([path, code]); return { boards: code === OTHER_CODE ? [{}] : [] }; }
    };
    const panel = new SyncCodePanel(cloud);
    panel.render();
    const enter = async text => {
        const [form] = all(panel.root, node => node.tag === 'form');
        form.children[0].value = text;
        form.listeners.submit({ preventDefault() {} });
        await settle();
    };
    await enter('not a code');
    await enter(formatSyncCode(CODE));
    assert.equal(asked.length, 0);
    await enter('C'.repeat(25));
    assert.deepEqual([errors.length, currentSyncCode().code, questions.length], [3, CODE, 0]);
    assert.match(errors[2], /沒有任何白板/);

    questions.answer = false;
    await enter(formatSyncCode(OTHER_CODE).toLowerCase());
    assert.equal(currentSyncCode().code, CODE);
    questions.answer = true;
    await enter(OTHER_CODE);
    assert.deepEqual([errors.length, currentSyncCode().code, currentSyncCode().noted, syncCodes().length], [3, OTHER_CODE, true, 2]);

    panel.render();
    all(panel.root, node => node.children?.some(child => child.textContent === '換回'))[0].listeners.click();
    await settle();
    assert.equal(currentSyncCode().code, CODE);
});

test('the reminder to store the code stays until it has really been copied', async context => {
    useStorage(context);
    const { clipboard } = usePage(context);
    useSyncCode(CODE);
    const toasts = [];
    const panel = new SyncCodePanel({ app: { _toast: text => toasts.push(text) } });
    const reminders = () => all(panel.root, node => node.textContent === '先把同步碼存起來').length;
    const copy = async () => { await all(panel.root, node => node.textContent === '複製同步碼')[0].listeners.click(); };
    const field = () => all(panel.root, node => node['aria-label'] === '同步碼')[0];
    panel.render();
    assert.deepEqual([reminders(), field().value], [1, maskSyncCode(CODE)]);

    clipboard.refuses = true;
    await copy();
    assert.deepEqual([reminders(), field().value], [1, formatSyncCode(CODE)], 'shown to be copied by hand');
    clipboard.refuses = false;
    await copy();
    assert.deepEqual([reminders(), field().value, clipboard.text], [0, maskSyncCode(CODE), formatSyncCode(CODE)]);
    assert.deepEqual(toasts.map(text => text.startsWith('已複製')), [false, true]);

    // Nobody who opens the dialog later sees a code that was shown or typed before.
    all(panel.root, node => node.textContent === '顯示同步碼')[0].listeners.click();
    const entry = () => all(panel.root, node => node['aria-label'] === '已有的同步碼')[0];
    entry().value = formatSyncCode(OTHER_CODE);
    assert.equal(field().value, formatSyncCode(CODE));
    panel.reset();
    assert.deepEqual([field().value, entry().value], [maskSyncCode(CODE), '']);
});

test('the sharing view makes links that say what they allow, and takes them back', async context => {
    const { clipboard } = usePage(context);
    globalThis.window = { location: { href: 'https://app.test/board?board=old&share=old&theme=dark#share=old' } };
    context.after(() => delete globalThis.window);
    const id = 'a'.repeat(32), requests = [];
    let links = [];
    const cloud = {
        app: { _toast() {} }, _showError(error) { throw error; }, _formatDate: value => `date ${value}`,
        async _api(path, { method = 'GET', body } = {}) {
            requests.push([method, path, body]);
            if (method === 'GET') return { links };
            if (method === 'DELETE') { links = []; return null; }
            links = [{ id: 'link', role: body.role, expires_at: 5 }];
            return { link: { role: body.role, token: 'to-ken_1' } };
        }
    };
    const panel = new SharePanel(cloud, { id, title: 'Board' }, () => {});
    await panel.mount({ replaceChildren() {} });
    const press = async label => { await all(panel.root, node => node.textContent === label)[0].listeners.click(); };
    const texts = () => all(panel.root, node => node.textContent).map(node => node.textContent);
    assert.ok(texts().includes('目前沒有有效的分享連結。'));

    for (const [label, role, allows, days] of [['建立可編輯連結', 'editor', '可以編輯', 7], ['建立唯讀連結', 'viewer', '只能看', 90]]) {
        all(panel.root, node => node.tag === 'select')[0].value = String(days);
        requests.length = 0;
        await press(label);
        assert.deepEqual(requests[0], ['POST', `/api/boards/${id}/links`, { role, expiresInDays: days }]);
        assert.equal(clipboard.text, `https://app.test/board#board=${id}&share=to-ken_1`);
        assert.equal(texts().filter(text => text === allows).length, 2, 'next to the new link and in the list');
    }
    requests.length = 0;
    await press('撤銷');
    assert.deepEqual(requests[0], ['DELETE', `/api/boards/${id}/links/link`, undefined]);
    assert.equal(all(panel.root, node => node['aria-label'] === '分享連結').length, 0, 'a revoked link is not offered any more');
    assert.ok(texts().includes('目前沒有有效的分享連結。'));
});
