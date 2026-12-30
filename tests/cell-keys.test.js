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

test('letters go into cells that are empty or among letters, and choose tools elsewhere', () => {
    const typed = (text, cell, key, code) => {
        const matrix = new MatrixElement(0, 0);
        matrix.setFromText(text);
        matrix.selectedCells = new Set([cell]);
        return board(matrix)._typesIntoCell({ key, code });
    };
    assert.deepEqual(['p', 'Q', 'x', '7', '(', '?', 'Enter'].map(key => typed('1 2 3', '0,0', key)), [false, false, true, true, true, false, false]);
    assert.equal(typed('1 2 3', '0,0', 'з', 'KeyP'), false, 'the key of the pen on a Russian keyboard');
    assert.equal(typed('a b 3', '0,2', 'p'), true);
    assert.equal(typed('1 \u3000 3', '0,1', 'p'), true);
    const queue = new QueueElement(0, 0);
    queue.setFromText('a b');
    assert.equal(board(queue)._typesIntoCell({ key: 'p' }), false);          // no item is selected
    queue.selectedIndices = new Set([1]);
    assert.equal(board(queue)._typesIntoCell({ key: 'p' }), true);
    queue.selectedIndices = new Set([0, 1]);
    assert.deepEqual([board(queue)._typesIntoCell({ key: '5' }), board(queue)._typesIntoCell({ key: 'p' })], [true, false]);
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

test('arrow keys follow the screen in a matrix that is turned', () => {
    const matrix = new MatrixElement(0, 0);
    matrix.setFromText('1 2 3\n4 5 6');
    const app = board(matrix);
    Object.assign(app, { propertyPanel: { update() {} }, _revealMatrixCell: () => false });
    const reached = (rotation, key) => {
        matrix.rotation = rotation;
        matrix.selectedCells = new Set(['0,1']);
        matrix._activeCellKey = matrix._lastCellKey = '0,1';
        app._navigateMatrixCells(matrix, { key, preventDefault() {} });
        return [...matrix.selectedCells].join();
    };
    // Turned by 90° the first row runs down the right side.
    assert.deepEqual(['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].map(key => reached(0, key)), ['0,2', '1,1', '0,0', '0,1']);
    assert.deepEqual(['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].map(key => reached(Math.PI / 2, key)), ['0,1', '0,2', '1,1', '0,0']);
    assert.deepEqual(['ArrowRight', 'ArrowDown'].map(key => reached(Math.PI, key)), ['0,0', '0,1']);
    assert.equal(reached(0.3, 'ArrowRight'), '0,2');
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
