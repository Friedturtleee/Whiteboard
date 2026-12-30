import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../js/app.js';
import { Camera } from '../js/canvas/Camera.js';
import { History } from '../js/core/History.js';
import { LayerManager } from '../js/core/LayerManager.js';
import { SelectionManager } from '../js/core/SelectionManager.js';
import { MatrixElement } from '../js/elements/MatrixElement.js';
import { QueueElement } from '../js/elements/QueueElement.js';
import { ShapeElement } from '../js/elements/ShapeElement.js';
import { ImportService } from '../js/import/ImportService.js';
import { ToolRegistry } from '../js/tools/ToolRegistry.js';
import { getOpenSidePanel } from '../js/ui/SidePanel.js';
import { shortcutKey } from '../js/ui/ShortcutKey.js';

// Just enough DOM for the side panel, the context menu and the listeners on the document.
class FakeNode {
    constructor(tag) {
        Object.assign(this, { tagName: tag.toUpperCase(), children: [], dataset: {}, listeners: {}, value: '', hidden: false,
            style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} } });
    }
    append(...nodes) { this.children.push(...nodes); }
    addEventListener(type, listener) { this.listeners[type] = listener; }
    setAttribute() {} replaceChildren() {} querySelector() { return new FakeNode('div'); }
    querySelectorAll() { return []; } closest() { return null; } contains() { return false; }
    remove() {} focus() {} select() {} setSelectionRange() {}
    getBoundingClientRect() { return { left: 0, top: 0 }; }
}
const nodes = new Map();
globalThis.document = Object.assign(new FakeNode('#document'), {
    createElement: tag => new FakeNode(tag), body: new FakeNode('body'), documentElement: new FakeNode('html'),
    getElementById: id => nodes.get(id) || nodes.set(id, new FakeNode('button')).get(id)
});
globalThis.window = Object.assign(new FakeNode('#window'), { innerWidth: 1400 });

function board(...elements) {
    const app = Object.assign(Object.create(App.prototype), {
        elements, renderer: { markDirty() {} }, camera: Object.assign(new Camera(), { x: 0, y: 0, zoom: 1 }), settings: {}, tools: new ToolRegistry(),
        toolbar: { currentTool: 'select', setTool(tool) { this.currentTool = tool; } }, propertyPanel: { update() {}, place() {} },
        transform: { mode: null, startPositions: [], cancel() {} }, _ignoreLostCapture: new Set(), _pointers: new Map(), _activePointerId: null,
        refreshed: 0, _refreshUI() { this.refreshed++; }, _updatePanels() {}, _fitView() { this.fitted = true; }, _autosave() {}, _flushAutosave() {}, _toast(text) { this.toast = text; }
    });
    app.canvas = Object.assign(new FakeNode('canvas'), { clientWidth: 1000, clientHeight: 800,
        setPointerCapture() { this.held = true; }, hasPointerCapture() { return this.held; }, releasePointerCapture() { this.held = false; } });
    app.history = new History(app);
    app.layerManager = new LayerManager(app);
    app.selectionManager = new SelectionManager(app);
    app._bindKeyboard();
    app._bindContextMenu();
    return app;
}
const rectangle = (id, x = 0) => Object.assign(new ShapeElement('rectangle', x, 0), { id, width: 80, height: 60 });
function filled(Class, text, id) {
    const element = Object.assign(new Class(300, 0), { id });
    element.setFromText(text);
    return element;
}
const ids = app => app.elements.map(element => element.id).join(' ');
const click = id => document.getElementById(id).listeners.click();
function press(app, key, code, modifiers = {}) {
    const event = { key, code, target: app.canvas, preventDefault() { this.defaultPrevented = true; }, ...modifiers };
    document.listeners.keydown(event);
    return Boolean(event.defaultPrevented);
}

test('the undo button confirms an open editor and then undoes that edit', () => {
    const matrix = filled(MatrixElement, '1 2', 'm'), app = board(matrix);
    app._showDataStructureDialog(matrix);
    app._elementEdit.field.value = '7 8 9';
    app._stepHistory('undo');
    assert.equal(getOpenSidePanel(), null);
    assert.deepEqual([app.elements, matrix.data], [[matrix], [['1', '2']]]);
    app._stepHistory('redo');
    assert.deepEqual(matrix.data, [['7', '8', '9']]);

    app._createDataStructure('matrix', 0, 0);
    app._stepHistory('undo');
    assert.equal(ids(app), 'm');
    assert.equal(app.history.redoStack.length, 1);
});

test('undo does not add a second copy of an object that another tab has brought back', () => {
    const queue = filled(QueueElement, '7', 'q'), app = board(rectangle('a'), queue);
    queue.selectedIndices.add(0);
    app._deleteSelectedItems(queue);
    assert.equal(ids(app), 'a');
    const other = filled(QueueElement, '8', 'q');
    app.elements.push(other);
    app.history.undo();
    assert.equal(ids(app), 'a q');
    assert.deepEqual(other.items.map(String), ['8']);
});

test('undoing a reorder keeps the place of an object that was replaced meanwhile', () => {
    const app = board(rectangle('g'), rectangle('a'), rectangle('b'));
    app.layerManager.bringToFront(app.elements[1]);
    app.elements[0] = rectangle('g', 5);
    app.history.undo();
    assert.equal(ids(app), 'g a b');
    assert.equal(app.elements[0].x, 5);
});

test('replacing the board closes the open editor instead of bringing its object along', async () => {
    const matrix = filled(MatrixElement, '1 2', 'old'), app = board(matrix);
    app._showDataStructureDialog(matrix);
    const service = new ImportService(app, null, { confirm: () => true });
    await service._replaceBoard({ elements: [rectangle('new').serialize()] }, { importer: { id: 'board', label: '' } });
    assert.equal(getOpenSidePanel(), null);
    assert.equal(ids(app), 'new');
});

test('an editor whose object has left the board adds nothing', () => {
    for (const close of ['confirm', 'cancel']) {
        const matrix = filled(MatrixElement, '1 2', 'm'), app = board(matrix);
        app._showDataStructureDialog(matrix);
        app.elements = [];
        app._elementEdit.panel[close]();
        assert.deepEqual([app.elements.length, app.history.undoStack.length, app._elementEdit], [0, 0, null], close);
    }
});

test('copies are all selected and stacked like the originals, whatever was clicked first', () => {
    for (const copy of [app => app._duplicateSelected(), app => { app._copyToClipboard(); app._pasteFromClipboard(); }]) {
        const app = board(rectangle('back'), rectangle('front', 10), rectangle('other', 200));
        const [back, front, other] = app.elements;
        app.selectionManager.selectedElements = [front, back];
        copy(app);
        assert.deepEqual(app.elements.slice(3).map(element => element.x), [20, 30]);
        assert.deepEqual(app.selectionManager.selectedElements, app.elements.slice(3));
        app.selectionManager.toggleSelect(other);
        app.history.undo();
        assert.equal(ids(app), 'back front other', 'the undo step is not changed by the selection');
    }
});

test('Delete clears cells only when the matrix is the only selected object', () => {
    const matrix = filled(MatrixElement, '1 2', 'm'), app = board(rectangle('r'), matrix);
    matrix.selectedCells = new Set(['0,0']);
    app.selectionManager.select(matrix);
    press(app, 'Delete', 'Delete');
    assert.deepEqual(matrix.data, [['', '2']]);
    assert.deepEqual([...matrix.selectedCells], ['0,0'], 'a new value can be typed right away');
    press(app, 'Delete', 'Delete');
    assert.deepEqual([app.elements.length, matrix.selectedCells.size, app.history.undoStack.length], [2, 0, 1], 'an empty cell: only lets go of it');
    matrix.selectedCells = new Set(['0,1']);
    press(app, 'a', 'KeyA', { ctrlKey: true, target: { tagName: 'BUTTON', closest: selector => selector === '#context-menu' ? {} : null } });
    assert.deepEqual([app.selectionManager.selectedElements.length, matrix.selectedCells.size], [1, 2], 'first the whole matrix, also from the context menu');
    press(app, 'a', 'KeyA', { ctrlKey: true });
    assert.deepEqual([app.selectionManager.selectedElements.length, matrix.selectedCells.size], [2, 0], 'then the whole board');
    press(app, 'Delete', 'Delete');
    assert.deepEqual([app.elements.length, matrix.data], [0, [['', '2']]]);
});

test('deleting queue items takes the attached line along and refreshes the panels', () => {
    const queue = filled(QueueElement, '1 2 3 4', 'q'), line = new ShapeElement('arrow', 0, 0);
    line.connections.p1 = { elementId: 'q', portId: 'right' };
    const app = board(queue, line);
    const gap = () => line.getEndpointWorld(0).x - queue.getConnectionPorts().find(port => port.id === 'right').x;
    queue.selectedIndices = new Set([2, 3]);
    app._deleteSelectedItems(queue);
    assert.deepEqual([queue.items, gap(), app.refreshed], [['1', '2'], 0, 1]);
    app.history.undo();
    assert.deepEqual([queue.items.length, gap()], [4, 0]);
    app.history.redo();
    assert.equal(gap(), 0);

    queue.selectedIndices = new Set([0, 1]);
    const end = line.getEndpointWorld(0).x;
    app._deleteSelectedItems(queue);
    assert.deepEqual([app.elements, line.getEndpointWorld(0).x, app.refreshed], [[line], end, 2]);
});

test('prefix sums and differences are exact', () => {
    const calculated = (text, kind) => {
        const app = board(filled(MatrixElement, text, 'm'));
        app._duplicateAndTransformMatrix(app.elements[0], kind);
        return app.elements[1]?.data ?? app.toast;
    };
    assert.deepEqual(calculated('9007199254740993 1 1', 'prefix'), [['0', '9007199254740993', '9007199254740994', '9007199254740995']]);
    assert.deepEqual(calculated('1e18 1', 'prefix'), [['0', '1000000000000000000', '1000000000000000001']]);
    assert.deepEqual(calculated('0.1 0.2 -.3', 'prefix'), [['0', '0.1', '0.3', '0']]);
    assert.deepEqual(calculated('0.1 0.2 0.3', 'diff'), [['0.1', '0.1', '0.1']]);
    assert.deepEqual(calculated('1 2\n3 4.50', 'prefix'), [['0', '0', '0'], ['0', '1', '3'], ['0', '4', '10.5']]);
    assert.deepEqual(calculated('1 2\n3 4.50', 'diff'), [['1', '1'], ['2', '0.5']]);
    assert.deepEqual(calculated('1\n\u3000\n2', 'prefix'), [['0'], ['1'], ['1'], ['3']]);
    assert.match(calculated('1 x', 'prefix'), /僅支援有限數值/);
    assert.match(calculated('1e308 1e308', 'prefix'), /超出範圍/);
});

test('the context menu deletes and restacks the whole selection', () => {
    const app = board(...['a', 'b', 'c', 'd', 'e'].map(id => rectangle(id)));
    app.selectionManager.selectedElements = [app.elements[2], app.elements[1]];
    for (const [id, order] of [['ctx-layer-up', 'a d b c e'], ['ctx-layer-up', 'a d e b c'], ['ctx-layer-down', 'a d b c e'],
        ['ctx-send-back', 'b c a d e'], ['ctx-layer-down', 'b c a d e'], ['ctx-bring-front', 'a d e b c'], ['ctx-delete', 'a d e']]) {
        click(id);
        assert.equal(ids(app), order, id);
    }
    assert.equal(app.history.undoStack.length, 6, 'a step that changes nothing leaves no undo step');
});

test('shortcuts follow the typed letter, or the place of the key where no Latin letter is typed', () => {
    assert.equal(shortcutKey({ key: 'Z', code: 'KeyZ' }), 'z');
    assert.equal(shortcutKey({ key: 'я', code: 'KeyZ' }), 'z');
    assert.equal(shortcutKey({ key: 'z', code: 'KeyW' }), 'z');           // AZERTY
    assert.equal(shortcutKey({ key: ';', code: 'KeyZ' }), ';');           // Dvorak
    assert.equal(shortcutKey({ key: 'Enter', code: 'Enter' }), 'enter');

    const app = board(rectangle('a'), rectangle('b'));
    assert.ok(press(app, 'ф', 'KeyA', { ctrlKey: true }));
    assert.equal(app.selectionManager.selectedElements.length, 2);
    app._duplicateSelected();
    press(app, 'я', 'KeyZ', { ctrlKey: true });
    assert.equal(app.elements.length, 2);
    press(app, 'н', 'KeyY', { ctrlKey: true });
    assert.equal(app.elements.length, 4);
    press(app, 'Я', 'KeyZ', { ctrlKey: true, shiftKey: true });
    assert.equal(app.elements.length, 4);
});

test('"@" starts typing in a selected cell; Shift+2 fits the view otherwise', () => {
    const matrix = filled(MatrixElement, '1 2', 'm'), app = board(matrix);
    app._editMatrixCell = (element, row, col) => { app.edited = [row, col]; };
    app.selectionManager.select(matrix);
    matrix.selectedCells = new Set(['0,1']);
    assert.equal(press(app, '@', 'Digit2', { shiftKey: true }), false, 'the key itself must reach the editor');
    assert.deepEqual([app.edited, app.fitted], [[0, 1], undefined]);
    matrix.selectedCells.clear();
    assert.equal(press(app, '@', 'Digit2', { shiftKey: true }), true);
    assert.equal(app.fitted, true);
});

test('with the Pan tool a right press on an object leaves the pointer free, and a lost release ends the pan', () => {
    const app = board(rectangle('r'));
    app.toolbar.currentTool = 'pan';
    app._updateCursorHover = app._hoverLineSnap = app._updateZoomDisplay = () => {};
    app._markAt = () => false;
    const event = (clientX, button, buttons) => ({ pointerId: 1, pointerType: 'mouse', clientX, clientY: 30, button, buttons });
    const held = () => [app._isPanning, app._activePointerId, app.canvas.held];
    app._onPointerDown(event(0, 2, 2));
    assert.deepEqual([Boolean(app._isPanning), app._activePointerId, app.canvas.held], [false, null, false]);

    for (const [button, buttons] of [[2, 2], [0, 1]]) {
        const start = app.camera.x;
        app._onPointerDown(event(500, button, buttons));
        app._onPointerMove(event(540, -1, buttons));
        assert.equal(app.camera.x, start - 40);
        app._onPointerMove(event(600, -1, 0));
        assert.deepEqual([app.camera.x, ...held()], [start - 40, false, null, false]);
        assert.equal(app.toolbar.currentTool, 'pan');
    }
    app.cloudBoards = { isReadOnly: true };
    app._onPointerDown(event(app.camera.worldToScreen(0, 0).x, 2, 2));
    assert.equal(app._isPanning, true, 'a read-only board has no menu: dragging an object pans');
});
