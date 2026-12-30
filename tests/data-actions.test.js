import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../js/app.js';
import { History } from '../js/core/History.js';
import { MatrixElement } from '../js/elements/MatrixElement.js';
import { QueueElement } from '../js/elements/QueueElement.js';
import { StackElement } from '../js/elements/StackElement.js';

/** Push, pop, rows and columns without the editor (js/app/DataActions.js). */
function board(element, text) {
    element.setFromText(text);
    const app = Object.assign(Object.create(App.prototype), {
        elements: [element], renderer: { markDirty() {} }, messages: [], _toast(message) { this.messages.push(message); },
        _refreshUI() {}, _autosave() {}, _updateConnectedLines() {}
    });
    app.history = new History(app);
    return app;
}
const bottom = el => el.toWorldPoint(el.x + el.width / 2, el.y + el.height);
const isNear = (a, b) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-6, `${JSON.stringify(a)} ${JSON.stringify(b)}`);

test('push and pop: one undo step each, and the stack stays on its base', () => {
    for (const rotation of [0, 0.7]) {
        const stack = Object.assign(new StackElement(100, 100), { rotation }), app = board(stack, '1 2');
        const base = bottom(stack), start = [stack.x, stack.y];
        stack.highlights = { 1: '#f06a6a' };
        assert.equal(app._pushItems(stack, '3 4'), true);
        assert.deepEqual([stack.items, stack.inputText], [['1', '2', '3', '4'], '1 2 3 4']);
        isNear(bottom(stack), base);
        app._popItem(stack); app._popItem(stack); app._popItem(stack);
        assert.deepEqual([stack.items, stack.highlights], [['1'], {}]);
        isNear(bottom(stack), base);
        assert.equal(app.history.undoStack.length, 4);
        for (let i = 0; i < 4; i++) app.history.undo();
        assert.deepEqual([stack.items, stack.highlights, stack.x, stack.y], [['1', '2'], { 1: '#f06a6a' }, ...start]);
        for (let i = 0; i < 4; i++) app.history.redo();
        assert.deepEqual(stack.items, ['1']);
    }
});

test('a queue gives its first item, and nothing happens when it is empty or full', () => {
    const queue = new QueueElement(0, 0), app = board(queue, '1 2');
    app._popItem(queue);
    assert.deepEqual(queue.items, ['2']);
    app._popItem(queue); app._popItem(queue);
    assert.deepEqual([queue.items, app.history.undoStack.length], [[], 2]);
    queue.setFromText(Array.from({ length: 10000 }, (_, i) => i).join(' '));
    assert.equal(app._pushItems(queue, '1'), false);
    assert.deepEqual([queue.items.length, app.messages, app.history.undoStack.length], [10000, ['最多輸入 10,000 項。'], 2]);
    assert.equal(app._pushItems(queue, '  '), false);
});

test('rows and columns are inserted beside the selected cells and deleted with them', () => {
    const matrix = new MatrixElement(0, 0), app = board(matrix, '1 2 3\n4 5 6');
    const select = (...keys) => { matrix.selectedCells = new Set(keys); };
    matrix.highlights = { '0,1': '#f06a6a' };
    select('0,0');
    app._changeGrid(matrix, 'col', 'before');
    assert.deepEqual([matrix.data, matrix.highlights], [[['', '1', '2', '3'], ['', '4', '5', '6']], { '0,2': '#f06a6a' }]);
    assert.deepEqual([[...matrix.selectedCells], matrix._activeCellKey], [['0,0'], '0,0'], 'the new cell is ready for its value');
    select('0,3', '1,3');
    app._changeGrid(matrix, 'col', 'after');
    assert.deepEqual([matrix.cols, [...matrix.selectedCells]], [5, ['0,4']]);
    select('1,1', '1,2');
    app._changeGrid(matrix, 'col', 'delete');
    assert.deepEqual([matrix.data, matrix.highlights], [[['', '3', ''], ['', '6', '']], {}]);
    select('0,1');
    app._changeGrid(matrix, 'row', 'before');
    app._changeGrid(matrix, 'row', 'after');
    assert.deepEqual([matrix.rows, [...matrix.selectedCells]], [4, ['1,1']]);
    select('0,0', '1,0', '2,0', '3,0');
    app._changeGrid(matrix, 'row', 'delete');
    assert.equal(matrix.rows, 4, 'not all of them');
    while (app.history.undoStack.length) app.history.undo();
    assert.deepEqual([matrix.data, matrix.highlights, matrix.rows, matrix.cols], [[['1', '2', '3'], ['4', '5', '6']], { '0,1': '#f06a6a' }, 2, 3]);
    while (app.history.redoStack.length) app.history.redo();
    assert.deepEqual([matrix.rows, matrix.cols], [4, 3]);
});

test('a matrix at its limit stays as it is', () => {
    const matrix = new MatrixElement(0, 0), app = board(matrix, '200*50');
    matrix.selectedCells = new Set(['0,0']);
    app._changeGrid(matrix, 'row', 'after');
    app._changeGrid(matrix, 'col', 'after');
    assert.deepEqual([matrix.rows, matrix.cols, app.history.undoStack.length, app.messages.length], [200, 50, 0, 2]);
    assert.deepEqual([...matrix.selectedCells], ['0,0']);
});
