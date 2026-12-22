import test from 'node:test';
import assert from 'node:assert/strict';
import { FIRST_BOARD_KEY, LocalBoardIndex } from '../js/core/LocalBoardIndex.js';
import { exportName } from '../js/core/Serializer.js';

function memory(limit = Infinity) {
    const data = new Map();
    return {
        data,
        getItem: key => data.get(key) ?? null,
        setItem(key, value) { if (value.length > limit) throw new Error('full'); data.set(key, value); }
    };
}

function index(storage = memory(), session = memory()) {
    let id = 0;
    return new LocalBoardIndex({ storage, session, now: () => 1000, newId: () => `b${++id}-${Math.random().toString(36).slice(2, 6)}` });
}

test('a board saved before there was a list is the first board, under its old key', () => {
    const boards = index();
    assert.equal(boards.list().length, 1);
    assert.equal(boards.keyOf(boards.currentId), FIRST_BOARD_KEY);
});

test('boards are added, renamed and removed; the last one always stays', () => {
    const boards = index(), first = boards.current;
    const added = boards.add('  圖論\n 筆記 ');
    assert.equal(added.title, '圖論 筆記');
    assert.notEqual(boards.keyOf(added.id), FIRST_BOARD_KEY);
    assert.equal(boards.idOfKey(boards.keyOf(added.id)), added.id);
    boards.setCurrent(added.id);
    boards.update(added.id, { title: 'DP' });
    assert.equal(boards.current.title, 'DP');
    assert.equal(boards.remove(added.id).id, first.id);
    assert.equal(boards.remove(first.id), null);
    assert.equal(boards.list().length, 1);
});

test('a tab keeps its board, a new tab opens the last used one, a removed board falls back', () => {
    const storage = memory(), tab = memory(), boards = index(storage, tab), first = boards.currentId;
    const second = boards.add('two');
    const other = index(storage, memory());
    boards.setCurrent(second.id);
    other.setCurrent(first);
    assert.equal(index(storage, tab).currentId, second.id);
    assert.equal(index(storage, memory()).currentId, first);
    other.remove(second.id);
    assert.equal(index(storage, tab).currentId, first);
});

test('a damaged list or a full storage never loses the first board', () => {
    const storage = memory();
    storage.setItem('cp_whiteboard_local_boards', '[{"id":"../x"},{"id":7},null,{"id":"ok","title":5},{"id":"ok"}]');
    assert.deepEqual(index(storage).list().map(board => [board.id, board.title]), [['ok', '5']]);
    storage.setItem('cp_whiteboard_local_boards', '{broken');
    assert.equal(index(storage).list().length, 1);
    assert.equal(index(memory(5)).add('x'), null);
    assert.equal(new LocalBoardIndex({ storage: null, session: null }).list().length, 1);
});

test('exported files are named after the board', () => {
    const app = { localBoards: {}, _boardTitle: () => 'a/b: "圖論"?' };
    assert.equal(exportName(app, new Date(2026, 11, 22, 9, 5)), 'a b 圖論 2026-12-22 0905');
    assert.match(exportName({}), /^whiteboard \d{4}/);
});
