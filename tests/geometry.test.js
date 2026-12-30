// Handles, connectors, hit areas, fingers and input methods: what the pointer and the keys do to objects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { App } from '../js/app.js';
import { Camera } from '../js/canvas/Camera.js';
import { HitTest } from '../js/canvas/HitTest.js';
import { History } from '../js/core/History.js';
import { isImeKey } from '../js/core/InputMethod.js';
import { SelectionManager } from '../js/core/SelectionManager.js';
import { Transform } from '../js/core/Transform.js';
import { MatrixElement } from '../js/elements/MatrixElement.js';
import { PenElement } from '../js/elements/PenElement.js';
import { QueueElement } from '../js/elements/QueueElement.js';
import { ShapeElement } from '../js/elements/ShapeElement.js';
import { StackElement } from '../js/elements/StackElement.js';
import { GraphElement } from '../js/graph/GraphElement.js';
import { createToolRegistry } from '../js/tools/index.js';
import { TreeElement } from '../js/tree/TreeElement.js';
import { openSidePanel } from '../js/ui/SidePanel.js';

const near = (a, b, message) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-6, `${message || ''} ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const attached = (element, portId) => ({ elementId: element.id, portId });

/** An app without a page: one finger, stylus or mouse at a time goes through the real pointer handlers. */
function board(...elements) {
    const app = Object.assign(Object.create(App.prototype), {
        elements, camera: new Camera(), settings: { snapGuides: true }, tools: createToolRegistry(),
        canvas: { clientWidth: 1000, clientHeight: 800, style: {}, setPointerCapture() {}, releasePointerCapture() {},
            hasPointerCapture: () => false, getBoundingClientRect: () => ({ left: 0, top: 0 }) },
        renderer: { markDirty() {} }, layerManager: { _reindex() {} },
        toolbar: { currentTool: 'select', setTool(tool) { this.currentTool = tool; }, finishCreation() { this.currentTool = 'select'; } },
        _activePointerId: null, _pointers: new Map(), _ignoreLostCapture: new Set(), _recentCreations: [],
        _refreshUI() {}, _updatePanels() {}, _scheduleUIRefresh() {}, _updateMarkControls() {}, _updateZoomDisplay() {}, _autosave() {}
    });
    Object.assign(app.camera, { x: 0, y: 0, zoom: 1 });
    app.selectionManager = new SelectionManager(app);
    app.transform = new Transform(app);
    app.history = new History(app);
    return app;
}
const pointer = (pointerType, pointerId, clientX, clientY) => ({ pointerType, pointerId, clientX, clientY, button: 0, buttons: 1, pressure: 0.5 });
const finger = (id, x, y) => pointer('touch', id, x, y);
/** Two fingers that land one after the other, spread and are lifted. */
function pinch(app, x, y) {
    app._onPointerDown(finger(1, x, y));
    app._onPointerDown(finger(2, x + 100, y));
    app._onPointerMove(finger(2, x + 200, y));
    app._onPointerUp(finger(1, x, y));
    app._onPointerUp(finger(2, x + 200, y));
}
function tap(app, x, y) {
    app._onPointerDown(finger(1, x, y));
    app._onPointerUp(finger(1, x, y));
}

test('the side opposite a resize handle stays in place, also when the content allows only certain sizes', () => {
    const cells = (Type, text) => () => { const el = new Type(100, 80); el.setFromText(text); return el; };
    const drawn = (Type, text) => () => { const el = new Type(100, 80); el.buildFromText(text); return el; };
    const kinds = [cells(MatrixElement, '1 2 3\n4 5 6'), cells(MatrixElement, '1 2 3 4 5 6 7 8 9 10'), cells(QueueElement, '1 2 3 4 5'),
        cells(StackElement, '1 2 3 4 5'), drawn(GraphElement, '4 4\n1 2\n2 3\n3 4\n4 1'), drawn(TreeElement, '3\n1 2\n1 3'),
        () => new ShapeElement('rectangle', 100, 80, 160, 90)];
    const handles = [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, -1], [1, 0], [0, 1], [-1, 0]];
    for (const make of kinds) for (const rotation of [0, 0.7]) handles.forEach(([sx, sy], handle) => {
        const el = make(), app = board(el), { transform, history } = app;
        el.rotation = rotation;
        const opposite = () => el.toWorldPoint(el.x + el.width * (1 - sx) / 2, el.y + el.height * (1 - sy) / 2);
        const geometry = () => [el.x, el.y, el.width, el.height, el.cellSize, el.nodeRadius, ...[...el.nodes?.values() || []].flatMap(node => [node.x, node.y])];
        const start = opposite(), before = geometry(), what = `${el.type}, handle ${handle}, turned ${rotation}`;
        transform.startResize(0, 0, handle, el);
        for (const amount of [0.3, -0.5, -0.95]) {
            const x = sx * el.width * amount, y = sy * el.height * amount, cos = Math.cos(rotation), sin = Math.sin(rotation);
            transform.update(x * cos - y * sin, x * sin + y * cos);
            near(opposite(), start, what);
        }
        const { fromBounds, toBounds, fromResizeState, toResizeState } = transform.finish(), after = geometry();
        near(opposite(), start, `${what}, released`);
        history.pushResize(el, fromBounds, toBounds, null, null, null, fromResizeState, toResizeState);
        history.undo();
        assert.deepEqual(geometry(), before, `${what}, undo`);
        history.redo();
        assert.deepEqual(geometry(), after, `${what}, redo`);
    });
});

test('a line does not attach to another line, which has no place to hold it', () => {
    for (const type of ['line', 'arrow']) {
        const other = new ShapeElement(type, 100, 100, 200, 200), line = new ShapeElement('arrow', 0, 0, 0, 0), app = board(other, line);
        app._startLine(line, 203, 100);                          // near the middle of its box, where there is no ink
        app._drawLineTo(line, 303, 200, false);
        assert.deepEqual(line.connections, { p1: null, p2: null });
        near(line.getEndpointWorld(1), { x: 303, y: 200 });
    }
});

test('dragging one end of a line onto the place that holds the other end does not collapse it', () => {
    const box = new ShapeElement('rectangle', 0, 0, 100, 60), line = new ShapeElement('line', 100, 30, 200, 0), app = board(box, line);
    line.connections.p1 = attached(box, 'right');
    app.selectionManager.select(line);
    app._onPointerDown(pointer('mouse', 1, 300, 30));
    app._onPointerMove(pointer('mouse', 1, 110, 35));
    app._onPointerUp(pointer('mouse', 1, 110, 35));
    assert.deepEqual(line.connections, { p1: attached(box, 'right'), p2: null });
    near(line.getEndpointWorld(1), { x: 110, y: 35 });

    app._onPointerDown(pointer('mouse', 1, 110, 35));
    app._onPointerMove(pointer('mouse', 1, 52, 3));
    app._onPointerUp(pointer('mouse', 1, 52, 3));
    assert.deepEqual(line.connections.p2, attached(box, 'top'), 'another place on the same object is fine');
});

test('an arrow whose object is gone is arranged and snapped to like any other object', () => {
    const box = new ShapeElement('rectangle', 0, 0, 100, 60), other = new ShapeElement('rectangle', 400, 0, 50, 50);
    const arrow = new ShapeElement('arrow', 100, 30, 100, 100), app = board(box, other, arrow);
    const graph = new GraphElement(600, 0);
    graph.buildFromText('2 1\n1 2');
    const arrangeable = () => { app.selectionManager.selectedElements = [arrow, other]; return app._arrangeable().length; };
    arrow.connections.p1 = attached(box, 'right');
    assert.equal(arrangeable(), 1);
    assert.equal(app.transform._snapTargets([other]).length, 1, 'only the box');
    app.elements = [other, arrow];
    app.transform.cancel();
    assert.equal(arrangeable(), 2);
    assert.equal(app.transform._snapTargets([other]).length, 1, 'the arrow');

    app.elements = [other, arrow, graph];
    arrow.connections.p1 = attached(graph, 'node_2');
    assert.equal(arrangeable(), 1);
    graph.buildFromText('1');                                    // the node it pointed to is gone
    assert.equal(arrangeable(), 2);
});

test('strokes and lines can be clicked on all of their ink and a little beside it, at every zoom', () => {
    const pen = new PenElement();
    pen.points = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
    Object.assign(pen, { x: 0, y: 0, width: 100, height: 0 });
    for (const el of [pen, new ShapeElement('line', 0, 0, 100, 0), new ShapeElement('arrow', 0, 0, 100, 0)]) {
        for (const strokeWidth of [2, 10, 40]) for (const zoom of [0.1, 1, 1.5, 6]) {
            el.strokeWidth = strokeWidth;
            const hit = y => HitTest.hitTestAll([el], 50, y, { zoom }) === el, what = `${el.type} ${strokeWidth} at ${zoom}`;
            assert.ok(hit(strokeWidth / 2 + 4 / zoom) && hit(-strokeWidth / 2 - 4 / zoom), what);
            assert.ok(!hit(strokeWidth / 2 + 8 / zoom), what);
        }
    }
});

test('a hand resting on the screen does not disturb the stylus', () => {
    const app = board();
    app.toolbar.currentTool = 'pen';
    app._onPointerDown(pointer('pen', 9, 100, 100));
    app._onPointerMove(pointer('pen', 9, 150, 120));
    app._onPointerDown(finger(1, 400, 400));
    app._onPointerDown(finger(2, 450, 400));
    app._onPointerMove(finger(2, 480, 430));
    app._onPointerMove(pointer('pen', 9, 200, 160));
    app._onPointerUp(pointer('pen', 9, 200, 160));
    assert.deepEqual([app.elements.length, app.history.undoStack.length, app.camera.zoom], [1, 1, 1]);
    app._onPointerUp(finger(1, 400, 400));
    app._onPointerUp(finger(2, 480, 430));
    pinch(app, 300, 300);
    assert.equal(app.camera.zoom, 2, 'without the stylus two fingers zoom again');
});

test('a small object can still be moved while it is selected', () => {
    const at = (el, x, y, zoom = 1) => HitTest.hitTestHandles(el, el.x + el.width * x, el.y + el.height * y, { zoom })?.type ?? null;
    const label = Object.assign(new ShapeElement('rectangle', 0, 0), { width: 16, height: 21 });       // as large as the text "i"
    for (const [x, y] of [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.25], [0.5, 0.75]]) assert.equal(at(label, x, y), null, `${x} ${y}`);
    assert.deepEqual([at(label, 0, 0), at(label, 1, 1), at(label, 1.3, 1.3), at(label, 1, 0.5)], ['resize', 'resize', 'resize', null]);
    const large = Object.assign(new ShapeElement('rectangle', 0, 0), { width: 200, height: 100 });
    assert.deepEqual([at(large, 0.5, 0), at(large, 1, 0.5), at(large, 0.5, 0.5)], ['resize', 'resize', null]);
    assert.equal(at(large, 1, 0.5, 0.3), null, 'zoomed out, a side of 30 px has no handle in its middle');
});

test('Ctrl and Shift add any kind of object to the selection', () => {
    for (const modifiers of [{ ctrlKey: true }, { shiftKey: true }, { metaKey: true }]) {
        const first = Object.assign(new StackElement(0, 0), { id: 'first' }), queue = Object.assign(new QueueElement(300, 0), { id: 'queue' });
        first.setFromText('1 2'); queue.setFromText('3 4');
        const app = board(first, queue);
        app.selectionManager.select(first);
        const press = { ...pointer('mouse', 1, 330, 30), ...modifiers };
        app._onPointerDown(press);
        app._onPointerUp(press);
        assert.deepEqual(app.selectionManager.selectedElements.map(element => element.id), ['first', 'queue'], Object.keys(modifiers)[0]);
    }
});

test('a pinch leaves nothing behind, whatever tool the first finger touched the board with', () => {
    const app = board(), placed = [];
    for (const [tool, method] of [['graph', '_createGraph'], ['markdown', '_createMarkdown'], ['text', '_createTextAt']]) {
        app[method] = (x, y) => placed.push([tool, x, y]);
        app.toolbar.currentTool = tool;
        pinch(app, 300, 200);
        assert.deepEqual([placed, app.toolbar.currentTool], [[], tool]);
        Object.assign(app.camera, { x: 0, y: 0, zoom: 1 });
        tap(app, 300, 200);
        assert.deepEqual(placed.pop(), [tool, 300, 200], 'a tap still works');
        app.toolbar.currentTool = tool;
        app._onPointerDown(pointer('mouse', 5, 20, 30));
        assert.deepEqual(placed.pop(), [tool, 20, 30], 'a mouse press acts at once');
        app._onPointerUp(pointer('mouse', 5, 20, 30));
    }
    const graph = new GraphElement(100, 100);
    graph.buildFromText('2 1\n1 2');
    app.elements = [graph];
    app.toolbar.currentTool = 'select';
    app.selectionManager.select(graph);
    app._markColor = '#ff0000';
    const [{ x, y }] = graph.getConnectionPorts(), mark = () => graph.nodes.get('1').mark;
    pinch(app, x, y);
    assert.deepEqual([mark(), app.history.undoStack.length], [undefined, 0]);
    Object.assign(app.camera, { x: 0, y: 0, zoom: 1 });
    tap(app, x, y);
    assert.equal(mark(), '#ff0000');
});

test('two fingers move the board under an open editor; a tap beside it closes it', () => {
    const node = () => ({ style: { setProperty() {} }, classList: { add() {}, remove() {} }, dataset: {}, append() {}, setAttribute() {},
        addEventListener() {}, remove() {} });
    globalThis.document = { createElement: node, body: node(), documentElement: node(), activeElement: null };
    globalThis.window = { innerWidth: 1000 };
    const edited = new ShapeElement('rectangle', 0, 0, 50, 50), other = new ShapeElement('rectangle', 300, 300, 50, 50), app = board(edited, other);
    const edit = () => {
        Object.assign(app.camera, { x: 0, y: 0, zoom: 1 });
        app._pendingElementDialogElement = edited;
        return openSidePanel({ title: '矩陣' });
    };
    for (const [x, y] of [[600, 500], [320, 320]]) {             // on the empty board and on another object
        const panel = edit();
        pinch(app, x, y);
        assert.equal(panel.isOpen, true);
        assert.equal(app.camera.zoom, 2);
        Object.assign(app.camera, { x: 0, y: 0, zoom: 1 });
        tap(app, x, y);
        assert.equal(panel.isOpen, false);
    }
    const panel = edit();
    app._onPointerDown(finger(1, 320, 320));
    app._onPointerMove(finger(1, 340, 320));
    assert.equal(panel.isOpen, false, 'one finger that moves on drags the object it touched');
    app._onPointerMove(finger(1, 360, 330));
    app._onPointerUp(finger(1, 360, 330));
    assert.deepEqual([other.x, other.y], [340, 310]);
    delete globalThis.document;
    delete globalThis.window;
});

test('Enter and Esc that belong to an input method do not end the editing', () => {
    assert.ok(isImeKey({ isComposing: true, keyCode: 13 }));
    assert.ok(isImeKey({ isComposing: false, keyCode: 229 }), 'Safari: the composition has just ended');
    assert.ok(!isImeKey({ isComposing: false, keyCode: 13 }));

    const app = board(), box = new ShapeElement('rectangle', 0, 0, 50, 50), renamed = [];
    const input = { style: {}, value: '', focus() {}, select() {}, getBoundingClientRect: () => ({ width: 160, height: 30 }) };
    globalThis.document = { getElementById: () => input };
    globalThis.innerWidth = globalThis.innerHeight = 1000;
    app.layerPanel = { nameOf: () => 'box', rename: (_, name) => renamed.push(name) };
    app._startRename(box);
    input.value = '盒子';
    const press = (key, keyCode) => input.onkeydown?.({ key, keyCode, isComposing: false, preventDefault() {} });
    press('Enter', 229);
    press('Escape', 229);
    assert.equal(input.style.display, 'block');
    press('Enter', 13);
    assert.deepEqual([input.style.display, renamed], ['none', ['盒子']]);
    delete globalThis.document;
});

test('every key handler of a text field knows the keys of an input method', () => {
    const files = dir => readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true }).flatMap(entry =>
        entry.isDirectory() ? (entry.name === 'vendor' ? [] : files(`${dir}/${entry.name}`)) : [`${dir}/${entry.name}`]);
    const plain = files('js').filter(file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').includes('.isComposing'));
    // The shortcuts of the page (app, Interface, Toolbar) leave text fields alone anyway.
    assert.deepEqual(plain.sort(), ['js/app.js', 'js/core/InputMethod.js', 'js/ui/Interface.js', 'js/ui/Toolbar.js']);
});
