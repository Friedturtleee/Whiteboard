import test from 'node:test';
import assert from 'node:assert/strict';
import { SequenceKeysModule } from '../js/app/SequenceKeys.js';
import { MatrixCellsModule } from '../js/app/MatrixCells.js';
import { planMatrixPaste } from '../js/core/MatrixClipboard.js';
import { startsCellText } from '../js/ui/Toolbar.js';
import { History } from '../js/core/History.js';
import { MatrixElement } from '../js/elements/MatrixElement.js';
import { QueueElement } from '../js/elements/QueueElement.js';
import { StackElement } from '../js/elements/StackElement.js';

function board(element) {
    const app = { selectionManager: { selectedElements: [element] }, renderer: { markDirty() {} }, edited: [],
        _editSequenceItem(target, index) { this.edited.push(index); }, _updateConnectedLines() {} };
    for (const Module of [MatrixCellsModule, SequenceKeysModule]) {
        for (const name of Object.getOwnPropertyNames(Module.prototype)) if (name !== 'constructor') app[name] = Module.prototype[name];
    }
    app.history = new History(app);
    return app;
}
const press = (app, key, extra = {}) => {
    const event = { key, prevented: false, preventDefault() { this.prevented = true; }, ...extra };
    return [app._onSequenceKey(event), event.prevented];
};

test('digits and symbols start typing in a cell; letters and named keys do not', () => {
    for (const key of ['0', '9', '-', '.', '#']) assert.ok(startsCellText(key), key);
    for (const key of ['v', 'P', 'Enter', 'Escape', ' ', '?', 'F2']) assert.ok(!startsCellText(key), key);
});

test('arrows, Tab, Enter and digits work on a selected stack or queue item', () => {
    const queue = new QueueElement(0, 0);
    queue.setFromText('1 2 3');
    queue.selectedIndices = new Set([0]);
    const app = board(queue);
    press(app, 'ArrowRight'); press(app, 'Tab');
    assert.deepEqual([...queue.selectedIndices], [2]);
    assert.deepEqual(press(app, 'ArrowRight'), [true, true]);        // the end: stay, do not nudge the queue
    assert.deepEqual(press(app, 'ArrowUp'), [false, false]);         // across: nudges the queue as before
    assert.deepEqual(press(app, 'Enter'), [true, true]);
    assert.deepEqual(press(app, '7'), [true, false]);                // the digit itself must reach the editor
    assert.deepEqual(app.edited, [2, 2]);
    assert.deepEqual(press(app, 'z', { ctrlKey: true }), [false, false]);

    const stack = new StackElement(0, 0);
    stack.setFromText('1 2 3');
    stack.selectedIndices = new Set([0]);
    press(board(stack), 'ArrowUp');
    assert.deepEqual([...stack.selectedIndices], [1]);
});

test('pasting a block larger than the matrix makes it grow, as one undo step', () => {
    const matrix = new MatrixElement(0, 0);
    matrix.setFromText('1 2\n3 4');
    const before = JSON.stringify(matrix.serialize()), app = board(matrix);
    const { cells, values, error } = planMatrixPaste(matrix, [[1, 1]], 'a\tb\nc\td');
    assert.equal(error, undefined);
    assert.equal(app._applyMatrixCellValues(matrix, cells, values), null);
    assert.deepEqual(matrix.data, [['1', '2', ''], ['3', 'a', 'b'], ['', 'c', 'd']]);
    assert.deepEqual([matrix.rows, matrix.cols, matrix.width], [3, 3, 3 * matrix.cellSize + 20]);
    app.history.undo();
    assert.equal(JSON.stringify(matrix.serialize()), before);
    assert.ok(planMatrixPaste(matrix, [[1, 1]], Array(200).fill('x').join('\n')).error);
});
