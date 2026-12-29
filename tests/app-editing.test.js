import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../js/app.js';
import { History } from '../js/core/History.js';
import { TreeElement } from '../js/tree/TreeElement.js';
import { GraphElement } from '../js/graph/GraphElement.js';
import { MatrixElement } from '../js/elements/MatrixElement.js';
import { StackElement } from '../js/elements/StackElement.js';
import { QueueElement } from '../js/elements/QueueElement.js';
import { validateWhiteboardElement } from '../js/core/WhiteboardElementValidation.js';
import { ShapeElement } from '../js/elements/ShapeElement.js';

// Just enough DOM for the side panel and the data editors.
class FakeNode {
    constructor(tag) {
        Object.assign(this, { tagName: tag.toUpperCase(), children: [], attributes: {}, dataset: {}, listeners: {}, hidden: false, value: '',
            onclick: null, onchange: null, oninput: null });
        this.style = { setProperty() {} };
        this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    set innerHTML(_value) { this._html = true; }
    querySelector() { return new FakeNode('div'); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
    contains() { return false; }
    remove() {} focus() {} select() {} setSelectionRange() {}
}
globalThis.document = {
    createElement: tag => new FakeNode(tag), body: new FakeNode('body'), documentElement: new FakeNode('html'), activeElement: null
};
globalThis.window = { innerWidth: 1400 };

/** An app with one element, and handles to drive its open editor. */
function editorApp(element) {
    const app = Object.assign(Object.create(App.prototype), {
        elements: element ? [element] : [],
        renderer: { markDirty() {} },
        layerManager: { _reindex() {} },
        toolbar: { setTool() {} },
        settings: {},
        selectionManager: {
            selectedElements: element ? [element] : [],
            clear() { this.selectedElements = []; },
            select(value) { this.selectedElements = [value]; }
        },
        _refreshUI() {}, _updatePanels() {}, _fitView() {}, _autosave() {}
    });
    app.history = new History(app);
    return {
        app,
        get edit() { return app._elementEdit; },
        type(text) { this.edit.field.value = text; return this.edit.preview(); },
        /** Press the segment, toggle or option with this data-value or text. */
        press(label, root = this.edit.panel.body) {
            const find = node => {
                if (!(node instanceof FakeNode)) return null;
                if (node.tagName === 'BUTTON' && (node.dataset.value === label || node.children.includes(label))) return node;
                return node.children.map(find).find(Boolean) || null;
            };
            const button = find(root);
            assert.ok(button, `button ${label}`);
            button.onclick({ currentTarget: button });
        },
        choose(label, value) {
            const find = node => !(node instanceof FakeNode) ? null
                : node.tagName === 'SELECT' && node.attributes['aria-label'] === label ? node : node.children.map(find).find(Boolean) || null;
            const select = find(this.edit.panel.body);
            select.value = value;
            select.onchange();
        },
        confirm() { return this.edit.panel.confirm(); },
        cancel() { this.edit.panel.cancel(); }
    };
}

test('a confirmed edit is one undo step and works in both directions', () => {
    const graph = new GraphElement(100, 80);
    graph.buildFromText('1');
    const h = editorApp(graph);
    h.app._showGraphDialog(graph);
    h.choose('編號', '0');
    assert.equal(h.confirm(), true);
    assert.equal(h.app._elementEdit, null);
    assert.deepEqual([...graph.nodes.keys()], ['0']);
    assert.equal(h.app.history.undoStack.length, 1);
    h.app.history.undo();
    assert.deepEqual([...graph.nodes.keys()], ['1']);
    h.app.history.redo();
    assert.deepEqual([...graph.nodes.keys()], ['0']);
});

test('closing an unchanged editor keeps labels, weights and dragged positions', () => {
    const graph = new GraphElement();
    graph.buildFromText('2 1\n1 2', { layout: 'general' });
    Object.assign(graph.nodes.get('1'), { x: 80, y: 80, label: 'custom node', nodeWeight: '7' });
    Object.assign(graph.nodes.get('2'), { x: 240, y: 160 });
    graph.edges[0].w = '99';
    graph._refitFrame();
    const original = graph.serialize();
    const h = editorApp(graph);
    h.app._showGraphDialog(graph);
    h.press('有向');
    h.press('有向');
    h.confirm();
    assert.deepEqual(graph.serialize(), original);
    assert.equal(h.app.history.undoStack.length, 0);

    const tree = new TreeElement();
    tree.buildFromText('2\n1 2');
    tree.setNodeValue(tree.root, 'custom root');
    tree.setEdgeWeight(tree.root.children[0], '99');
    const saved = tree.serialize();
    const second = editorApp(tree);
    second.app._showGraphDialog(tree);
    second.confirm();
    assert.deepEqual(second.app.elements, [tree]);
    assert.deepEqual(tree.serialize(), saved);
    assert.equal(second.app.history.undoStack.length, 0);
});

test('cancelling restores the element exactly, whatever was previewed', () => {
    for (const ElementClass of [MatrixElement, StackElement, QueueElement, GraphElement, TreeElement]) {
        for (const keepSource of [true, false]) {
            const element = new ElementClass(30, 40);
            if (element.type === 'graph' || element.type === 'tree') element.buildFromText('3\n1 2\n1 3');
            else element.setFromText('1 2 3');
            if (!keepSource && element.type !== 'tree') element.inputText = '';
            const original = element.serialize();
            const h = editorApp(element);
            h.app._editElementData(element);
            h.type('4 5\n6 7');
            h.type('8 3 10 1 6');
            h.cancel();
            assert.deepEqual(h.app.elements, [element]);
            assert.deepEqual(element.serialize(), original, element.type);
            assert.equal(h.app.history.undoStack.length, 0);
            assert.equal(h.app._pendingElementDialogElement, null);
        }
    }
});

test('an invalid line keeps the last drawing, is reported, and blocks closing', () => {
    const graph = new GraphElement();
    graph.buildFromText('4 3\n1 2\n1 3\n3 4');
    const h = editorApp(graph);
    h.app._showGraphDialog(graph);
    const result = h.type('4 3\n1 2\n1 9\n3 4');
    assert.equal(result.line, 3);
    assert.deepEqual(graph.edges.map(edge => edge.v), ['2', '3', '4']);
    assert.equal(h.confirm(), false);
    assert.ok(h.edit);
    h.cancel();
});

test('a graph stays on the board when its text makes no search tree', () => {
    const graph = new GraphElement();
    graph.buildFromText('A -> B\nB -> C');
    const original = graph.serialize();
    const h = editorApp(graph);
    h.app._showGraphDialog(graph);
    for (const kind of ['bst', 'avl', 'rb']) {
        h.press(kind);
        assert.deepEqual(h.app.elements, [graph], kind);
        assert.deepEqual(graph.serialize(), original, kind);
        assert.equal(h.confirm(), false, kind);
    }
    h.type('5 3 8');
    assert.equal(h.app.elements[0].type, 'tree');
    h.cancel();
    assert.deepEqual(h.app.elements, [graph]);
    assert.deepEqual(graph.serialize(), original);
});

test('clearing the input of an existing element deletes it, undoably', () => {
    const tree = new TreeElement();
    tree.buildFromText('2\n1 2');
    const original = tree.serialize();
    const h = editorApp(tree);
    h.app._showGraphDialog(tree);
    h.type('');
    h.confirm();
    assert.equal(h.app.elements.length, 0);
    h.app.history.undo();
    assert.equal(h.app.elements[0], tree);
    assert.deepEqual(tree.serialize(), original);
    h.app.history.redo();
    assert.equal(h.app.elements.length, 0);
});

test('an edge-based tree from an old board becomes a graph when edited, and undo brings it back', () => {
    const tree = new TreeElement(50, 60);
    tree.buildFromText('4\n2 1\n2 3\n4 2', 'rooted');
    assert.equal(tree.buildFromText('4\n2 1\n2 3\n2 4 8', 'rooted'), null);
    tree.setNodeValue(tree.root.children[0], 'leaf');
    const before = tree.serialize();
    const h = editorApp(tree);
    h.app._showGraphDialog(tree);
    assert.equal(h.app.elements[0], tree, 'opening alone does not convert it');
    assert.equal(h.edit.field.value, '2 leaf\n2 3\n2 4 8', 'the text shows what is drawn');
    h.type(h.edit.field.value + '\n4 5');
    h.confirm();
    const [graph] = h.app.elements;
    assert.equal(graph.type, 'graph');
    assert.equal(graph.id, tree.id);
    assert.equal(graph.facts.root, '2');
    assert.equal(graph.nodes.get('1').label, 'leaf');
    assert.equal(graph.edges[2].w, '8');
    validateWhiteboardElement(graph.serialize());
    h.app.history.undo();
    assert.deepEqual(h.app.elements, [tree]);
    assert.deepEqual(tree.serialize(), before);
    h.app.history.redo();
    assert.deepEqual(h.app.elements, [graph]);
    assert.equal(graph.nodes.size, 5);
});

test('a new element enters the history once, with the type that was confirmed', () => {
    const h = editorApp(null);
    h.app._createGraph(300, 200);
    h.type('5\n1 2');
    h.type('8 3 10 1 6 14');
    assert.equal(h.app.elements.length, 1);
    assert.equal(h.app.elements[0].treeType, 'bst');
    h.press('avl');
    h.confirm();
    const [tree] = h.app.elements;
    assert.equal(tree.treeType, 'avl');
    assert.equal(h.app.history.undoStack.length, 1);
    h.app.history.undo();
    assert.equal(h.app.elements.length, 0);
    h.app.history.redo();
    assert.deepEqual(h.app.elements, [tree]);

    h.app._createGraph(0, 0);
    h.cancel();
    assert.deepEqual(h.app.elements, [tree]);
    h.app._createGraph(0, 0);
    h.confirm();                                   // nothing typed
    assert.deepEqual(h.app.elements, [tree]);
    assert.equal(h.app.history.undoStack.length, 1);
});

test('tree or graph is one click, keeps the text, and can be undone', () => {
    const graph = new GraphElement();
    graph.buildFromText('5\n1 2\n1 3\n2 4\n2 5');
    const h = editorApp(graph);
    const rows = () => new Set([...graph.nodes.values()].map(node => Math.round(node.y))).size;
    assert.equal(rows(), 3);
    h.app._showGraphDialog(graph);
    h.press('general');
    assert.equal(graph.isRooted, false);
    assert.ok([...graph.nodes.values()].some(node => node.y < graph.nodes.get('1').y), 'the root is no longer on top');
    h.confirm();
    assert.equal(graph.inputText, '5\n1 2\n1 3\n2 4\n2 5');
    h.app.history.undo();
    assert.equal(graph.layout, 'auto');
    assert.equal(rows(), 3);
});

test('losing write access while editing keeps the last valid preview', () => {
    const graph = new GraphElement();
    graph.buildFromText('2 1\n1 2');
    const h = editorApp(graph);
    h.app._showGraphDialog(graph);
    h.edit.field.value = '3 2\n1 2\n2 3';
    h.app._dismissPendingDialogs({ preservePreview: true });
    assert.equal(graph.nodes.size, 3);
    assert.equal(h.app._elementEdit, null);
    h.app._showGraphDialog(graph);
    h.type('4 4\n1 2\n2 3\n3 4\n4 1');
    h.app._dismissPendingDialogs();
    assert.equal(graph.nodes.size, 3);
});

test('a remote change to the edited data closes the editor and keeps the draft as a copy', async () => {
    const graph = new GraphElement();
    graph.buildFromText('2 1\n1 2');
    const h = editorApp(graph);
    h.app._showGraphDialog(graph);
    h.type('8 3 10 1 6');
    assert.equal(h.app._dismissPendingDialogsForElement(h.app.elements[0]), true);
    assert.equal(h.app._elementEdit, null);
    assert.equal(h.app._pendingElementDialogElement, null);
    h.app._recentCreations = [];
    h.app._toast = () => {};
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(h.app.elements.length, 2);
    assert.equal(h.app.elements[1].inputText, '8 3 10 1 6');
    assert.notEqual(h.app.elements[1].id, h.app.elements[0].id);
});

test('canvas edits of a graph are single undo steps and stay in its text', () => {
    const graph = new GraphElement(10, 10);
    graph.buildFromText('3 2\n1 2\n1 3');
    const h = editorApp(graph);
    const { app } = h;
    app.canvas = { style: {} };
    const at = graph._nodeToWorld(graph.nodes.get('3'));
    assert.equal(app._startNodeDrag(graph, at.x, at.y), true);
    app._moveNodeDrag(at.x + 200, at.y + 50);
    app._moveNodeDrag(at.x + 300, at.y + 90);
    app._finishNodeDrag();
    const moved = graph._nodeToWorld(graph.nodes.get('3'));
    assert.ok(Math.hypot(moved.x - at.x - 300, moved.y - at.y - 90) < 1e-6);
    assert.equal(app.history.undoStack.length, 1);
    const saved = JSON.parse(JSON.stringify(graph.serialize()));
    const restored = new GraphElement();
    restored.deserialize(saved);
    assert.deepEqual(JSON.parse(JSON.stringify(restored.serialize())), saved, 'dragged positions persist');

    app._changeGraph(graph, 'weight', () => { graph.edges[0].w = '5'; graph.syncText(); graph._refitFrame(); });
    assert.equal(graph.inputText, '3 2\n1 2 5\n1 3');
    app.history.undo();
    app.history.undo();
    const back = graph._nodeToWorld(graph.nodes.get('3'));
    assert.ok(Math.hypot(back.x - at.x, back.y - at.y) < 1e-6);
});

test('one node or one edge can be taken out of a graph, and the text follows', () => {
    const graph = new GraphElement(0, 0);
    graph.buildFromText('4 4\n1 2 5\n2 3 1\n3 4 2\n4 1 7', {});
    const { app } = editorApp(graph), before = JSON.stringify(graph.serialize());
    const shape = () => [[...graph.nodes.keys()].join(' '), graph.edges.map(({ u, v }) => `${u}-${v}`).join(' '), graph.matchesText(graph.inputText, graph.inputFormat)];
    const place = ({ x, y }) => [x, y].map(value => Math.round(value * 1000) / 1000), third = place(graph._nodeToWorld(graph.nodes.get('3')));
    graph.rootId = '2';
    app._removeFromGraph(graph, { node: '2' });
    assert.deepEqual([...shape(), graph.rootId], ['1 3 4', '3-4 4-1', true, null]);
    assert.deepEqual(place(graph._nodeToWorld(graph.nodes.get('3'))), third, 'the others stay where they are');
    app._removeFromGraph(graph, { edge: 0 });
    assert.deepEqual(shape(), ['1 3 4', '4-1', true]);
    app._removeFromGraph(graph, { edge: 7 });
    assert.equal(app.history.undoStack.length, 2);
    app.history.undo(); app.history.undo();
    assert.deepEqual(JSON.parse(JSON.stringify(app.elements[0].serialize())).edges, JSON.parse(before).edges);
});

test('renaming on the canvas and the source text stay one truth', () => {
    const graph = new GraphElement();
    graph.buildFromText('A -> B\nA -> C\nC -> D\nD -> E');
    const h = editorApp(graph);
    const { app } = h;
    const rename = (id, label) => app._changeGraph(graph, 'Rename', () => { graph.nodes.get(id).label = label; graph.syncText(); });
    const line = new ShapeElement('line', 0, 0, 500, 400);
    line.connections.p1 = { elementId: graph.id, portId: 'node_E' };
    app.elements.push(line);

    rename('E', '終點');
    assert.equal(graph.inputText, 'A -> B\nA -> C\nC -> D\nD -> 終點');
    rename('B', 'New York, "NY"');
    app._changeGraph(graph, 'Weight', () => { graph.edges[1].w = 'a: b'; graph.syncText(); });
    const labels = () => [...graph.nodes.values()].map(node => node.label);
    const drawn = JSON.stringify([labels(), graph.edges]);
    app._showGraphDialog(graph);
    assert.equal(h.edit.field.value, 'A -> "New York, \\"NY\\""\nA -> C "a: b"\nC -> D\nD -> 終點');
    h.confirm();
    assert.equal(app.history.undoStack.length, 3, 'confirming without a change is not an edit');

    // Re-parsing the same text gives the same drawing; adding a line keeps ids, so the line stays attached.
    app._showGraphDialog(graph);
    h.type(h.edit.field.value + '\nD -> F');
    h.confirm();
    assert.deepEqual(labels(), ['A', 'New York, "NY"', 'C', 'D', '終點', 'F']);
    assert.ok(graph.nodes.has('E'));
    const port = graph.getConnectionPorts().find(item => item.id === 'node_E');
    const end = line.getEndpointWorld(0);
    assert.ok(Math.abs(Math.hypot(end.x - port.x, end.y - port.y) - graph.nodeRadius) < 1e-8);
    app.history.undo();
    assert.equal(JSON.stringify([labels(), graph.edges]), drawn);
    for (let i = 0; i < 3; i++) app.history.undo();
    assert.equal(graph.inputText, 'A -> B\nA -> C\nC -> D\nD -> E');
});

test('a numbered graph keeps working when one node gets a name, and a duplicate label survives as an override', () => {
    const graph = new GraphElement();
    graph.buildFromText('4 3\n4 3\n3 2\n2 1');
    const h = editorApp(graph);
    const rename = (id, label) => { graph.nodes.get(id).label = label; graph.syncText(); };
    rename('1', 'S');
    assert.equal(graph.inputText, '4 3\n3 2\n2 S');
    assert.equal(graph.matchesText(), true, `"4 3" must not be read as a header (${graph.inputFormat})`);
    rename('1', '1');
    assert.equal(graph.inputText, '4 3\n4 3\n3 2\n2 1');
    rename('2', '3');                                     // node 3 already has this name
    assert.equal(graph.inputText, '4 3\n4 3\n3 2\n2 1');
    h.app._showGraphDialog(graph);
    h.type('5 4\n4 3\n3 2 7\n2 1\n1 5');
    h.confirm();
    assert.equal(graph.nodes.get('2').label, '3');
    assert.equal(graph.edges[1].w, '7');
    const copy = new GraphElement();
    copy.deserialize(JSON.parse(JSON.stringify(graph.serialize())));
    assert.equal(copy.matchesText(), true);
});

test('values renamed on a BST survive editing the list', () => {
    const tree = new TreeElement();
    tree.treeType = 'bst';
    tree.buildFromText('8 3 10 1', 'values');
    tree.setNodeValue(tree.root.children[0], 'x');
    tree.setEdgeWeight(tree.root.children[1], '5');
    const h = editorApp(tree);
    h.app._showGraphDialog(tree);
    h.type('8 3 10 1 6 14');
    h.confirm();
    assert.equal(tree.root.children[0].value, 'x');
    assert.equal(tree.root.children[0].children[1].value, '6');
    assert.equal(tree.root.children[1].meta.edgeWeight, '5');
    const copy = new TreeElement();
    copy.deserialize(JSON.parse(JSON.stringify(tree.serialize())));
    assert.equal(copy.root.children[0].value, 'x');
});

test('matrix editor: a new grid starts at the drawn size and one character fills it', () => {
    const h = editorApp(null);
    const matrix = new MatrixElement();
    matrix.rows = 2; matrix.cols = 4; matrix._initData();
    h.app.elements.push(matrix);
    h.app._showDataStructureDialog(matrix, true);
    assert.equal(h.edit.field.value, '2x4');
    h.type('7 7');
    h.type('0');
    assert.deepEqual(matrix.data, [['0', '0', '0', '0'], ['0', '0', '0', '0']]);
    h.type('2 3\n1 2 3\n4 5 6');
    assert.equal(h.edit.headerButton.hidden, false);
    h.press('移除第一行的尺寸');
    assert.deepEqual(matrix.data, [['1', '2', '3'], ['4', '5', '6']]);
    h.confirm();
    assert.equal(h.app.history.undoStack.length, 1);

    matrix.selectedCells = new Set(['0,0', '1,1']);
    h.app._editSelectedMatrixCells(matrix);
    assert.ok(h.type('1 2 3').error);
    h.type('8 　');
    h.confirm();
    assert.deepEqual(matrix.data, [['8', '2', '3'], ['4', '', '6']]);
    h.app.history.undo();
    assert.deepEqual(matrix.data, [['1', '2', '3'], ['4', '5', '6']]);
});

test('batch matrix edits account for quoting when enforcing the import limit', () => {
    const matrix = new MatrixElement();
    matrix.setFromText('200x1');
    const harness = editorApp(matrix);
    const cells = Array.from({ length: 200 }, (_, row) => [row, 0]);
    assert.match(harness.app._applyMatrixCellValues(matrix, cells, ['a'.repeat(4999)]), /1 MB/);
    assert.equal(matrix.inputText, '200x1');
    assert.ok(matrix.data.every(row => row[0] === ''));
    assert.equal(harness.app.history.undoStack.length, 0);

    assert.equal(harness.app._applyMatrixCellValues(matrix, cells, ['a'.repeat(4997)]), null);
    assert.equal(matrix.inputText.length, 999999);
    validateWhiteboardElement(matrix.serialize());
    harness.app.history.undo();
    assert.ok(matrix.data.every(row => row[0] === ''));
    harness.app.history.redo();
    assert.equal(matrix.inputText.length, 999999);
});

test('prefix and difference matrices retain negative column values when edited again', () => {
    for (const [operation, expected] of [
        ['prefix', [['0'], ['-1.5'], ['-4']]],
        ['diff', [['-1.5'], ['-1']]]
    ]) {
        const matrix = new MatrixElement();
        matrix.setFromText('"-1.5"\n"-2.5"');
        const original = matrix.serialize();
        const harness = editorApp(matrix);
        harness.app._duplicateAndTransformMatrix(matrix, operation);
        const result = harness.app.elements[1];
        assert.deepEqual(result.data, expected);
        const reparsed = new MatrixElement();
        assert.equal(reparsed.setFromText(result.inputText), null);
        assert.deepEqual(reparsed.data, expected);
        validateWhiteboardElement(result.serialize());
        assert.deepEqual(matrix.serialize(), original);
        harness.app.history.undo();
        assert.deepEqual(harness.app.elements, [matrix]);
        harness.app.history.redo();
        assert.equal(harness.app.elements[1], result);
    }
});

test('data dialogs keep attached line endpoints synchronized across edits and history', () => {
    const cases = [
        [MatrixElement, '1 2\n3 4', '4x4', 'right'],
        [StackElement, '1 2', '1 2 3 4', 'bottom'],
        [QueueElement, '1 2', '1 2 3 4', 'right'],
        [TreeElement, '2\n1 2', '3\n1 2\n1 3', 'node_1'],
        [GraphElement, '2 1\n1 2', '3 2\n1 2\n2 3', 'node_1']
    ];
    for (const [ElementClass, input, nextInput, portId] of cases) {
        for (const preview of [false, true]) {
            const element = new ElementClass(80, 50);
            if (element.type === 'tree' || element.type === 'graph') element.buildFromText(input);
            else element.setFromText(input);
            element.rotation = 0.2;
            const harness = editorApp(element);
            const line = new ShapeElement('line', 0, 0, 500, 400);
            line.connections.p1 = { elementId: element.id, portId };
            harness.app.elements.push(line);
            harness.app._updateConnectedLines([element.id]);
            const assertAttached = () => {
                const port = harness.app.elements[0].getConnectionPorts().find(port => port.id === portId);
                const endpoint = line.getEndpointWorld(0);
                // A line stops at the circle of a node, and exactly on the port of anything else.
                const radius = portId.startsWith('node_') ? harness.app.elements[0].nodeRadius : 0;
                assert.ok(Math.abs(Math.hypot(endpoint.x - port.x, endpoint.y - port.y) - radius) < 1e-8,
                    `${element.type}: attached line must follow its port`);
            };
            harness.app._editElementData(element);
            if (preview) { harness.type(nextInput); assertAttached(); }
            harness.edit.field.value = nextInput;
            harness.confirm();
            assertAttached();
            harness.app.history.undo();
            assertAttached();
            harness.app.history.redo();
            assertAttached();
            harness.app._editElementData(harness.app.elements[0]);
            harness.type(input);
            assertAttached();
            harness.cancel();
            assertAttached();
        }
    }
});

test('several test cases become one graph each, side by side and as one undo step', () => {
    const graph = new GraphElement(100, 80);
    const h = editorApp(graph);
    h.app._showGraphDialog(graph, true);
    h.type('3\n3\n1 2\n2 3\n4\n1 2\n1 3\n1 4\n4\n1 2\n2 3\n3 4');
    assert.equal(h.app.elements.length, 1, 'only shown until the editor is confirmed');
    assert.deepEqual(h.app._previewElements.map(el => el.nodes.size), [4, 4]);
    h.choose('測資', '1');
    assert.deepEqual([h.app._previewElements.length, graph.edges.length], [0, 3]);
    h.choose('測資', 'all');
    h.confirm();
    const { elements, history, selectionManager } = h.app;
    assert.deepEqual(elements.map(el => el.inputText), ['3\n1 2\n2 3', '4\n1 2\n1 3\n1 4', '4\n1 2\n2 3\n3 4']);
    assert.ok(elements.every((el, index) => !index || el.x >= elements[index - 1].x + elements[index - 1].width));
    assert.deepEqual([history.undoStack.length, selectionManager.selectedElements.length, h.app._previewElements], [1, 3, null]);
    history.undo();
    assert.equal(h.app.elements.length, 0);
    history.redo();
    assert.equal(h.app.elements.length, 3);
});

test('several test cases typed over an existing graph are undone together, or cancelled', () => {
    const graph = new GraphElement(100, 80);
    graph.buildFromText('2\n1 2');
    const h = editorApp(graph);
    for (const close of ['cancel', 'confirm']) {
        h.app._showGraphDialog(graph);
        h.type('2\n3\n1 2\n2 3\n2\n1 2');
        h[close]();
        assert.equal(h.app.elements.length, close === 'cancel' ? 1 : 2);
        assert.equal(graph.nodes.size, close === 'cancel' ? 2 : 3);
    }
    h.app.history.undo();
    assert.deepEqual([h.app.elements.length, graph.inputText], [1, '2\n1 2']);
    h.app.history.redo();
    assert.deepEqual(h.app.elements.map(el => el.nodes.size), [3, 2]);
});

test('a number at the bottom of a segment tree changes the array and everything above it', () => {
    const graph = new GraphElement(0, 0), h = editorApp(graph), toasts = [];
    h.app._toast = message => toasts.push(message);
    h.app._showGraphDialog(graph, true);
    h.choose('更多結構', 'segment');
    h.type('5 3 8 1');
    h.confirm();
    h.app._setArrayItem(graph, 3, '10');
    assert.deepEqual([graph.source.input, graph.nodes.get('1').label, graph.nodes.get('6').label], ['5 3 10 1', '19\n[1,4]', '10\n[3,3]']);
    h.app._setArrayItem(graph, 3, 'x');
    h.app._setArrayItem(graph, 3, '1 2');
    assert.deepEqual([graph.source.input, toasts.length], ['5 3 10 1', 2]);
    h.app.history.undo();
    assert.deepEqual([graph.source.input, graph.nodes.get('1').label], ['5 3 8 1', '17\n[1,4]']);
});

test('random input follows the chosen numbering, and the one of the text it replaces', () => {
    const graph = new GraphElement(0, 0), h = editorApp(graph);
    h.app._showGraphDialog(graph, true);
    const first = () => [...graph.nodes.keys()].map(Number).sort((a, b) => a - b)[0];
    h.choose('編號', '0');
    h.press('產生');
    assert.deepEqual([h.app._elementEdit.hasError, first(), graph.zeroBased], [false, 0, true]);
    h.choose('編號', '1');
    h.press('產生');
    assert.deepEqual([h.app._elementEdit.hasError, first()], [false, 1]);
    h.choose('編號', 'auto');
    h.type('3\n0 1\n1 2');
    h.press('產生');
    assert.equal(first(), 0);
    h.press('從 0 開始');
    h.choose('格式', 'parents');
    h.press('產生');
    assert.deepEqual([h.app._elementEdit.hasError, first(), graph.inputFormat], [false, 1, 'auto'], 'a format chosen for the last text does not stay');
});

test('test cases that start at 0 keep their nodes, and an error names the line of the whole input', () => {
    const graph = new GraphElement(0, 0), h = editorApp(graph);
    h.app._showGraphDialog(graph, true);
    h.type('2\n3 2\n0 1\n1 2\n\n4 2\n1 2\n2 3');
    assert.deepEqual(h.app._previewElements.map(el => [...el.nodes.keys()].join()), ['0,1,2,3']);
    h.choose('編號', '1');
    assert.equal(h.app._elementEdit.hasError, true);
    h.choose('編號', 'auto');
    h.type('2\n3\n1 2\n2 3\n\n2\n1 2');
    const said = [], { panel } = h.app._elementEdit;
    panel.setStatus = message => said.push(message);
    h.choose('編號', '0');
    assert.match(said.at(-1), /^第 4 行/);
});

/** The names and edges of a graph, to compare drawings. */
const shape = graph => [[...graph.names.keys()].join(' '), graph.edges.map(({ u, v, w }) => [u, v, w ?? ''].join('-')).join(' ')];

test('a change on the canvas never costs the other test cases', () => {
    const open = text => {
        const graph = new GraphElement(0, 0), h = editorApp(graph);
        h.app._toast = message => { h.said = message; };
        h.app._showGraphDialog(graph, true);
        h.type(text);
        return { graph, h };
    };
    // Parents cannot hold a weight: the whole input is written as edges then.
    const parents = open('2\n4\n1 1 2\n3\n1 1');
    parents.h.app._changeGraph(parents.graph, 'Edit edge weight', () => { parents.graph.edges[0].w = '5'; parents.graph.syncText(); });
    assert.equal(parents.h.edit.field.value, '2\n4 3\n1 2 5\n1 3\n2 4\n3 2\n1 2\n1 3');
    assert.equal(parents.h.app._commitElementEdit(), true);
    assert.deepEqual(parents.h.app.elements.map(shape), [['1 2 3 4', '1-2-5 1-3- 2-4-'], ['1 2 3', '1-2- 1-3-']]);

    // One more edge makes a tree a graph: "N" becomes "N M" in every case.
    const trees = open('2\n3\n1 2\n2 3\n3\n1 2\n1 3');
    trees.h.app._changeGraph(trees.graph, 'Add edge', () => { trees.graph.edges.push({ u: '1', v: '3', w: null }); trees.graph.syncText(); });
    assert.equal(trees.h.app._commitElementEdit(), true);
    assert.deepEqual(trees.h.app.elements.map(({ edges }) => edges.length), [3, 2]);

    // No input of several cases can hold a name, so that change is refused and nothing is lost.
    const named = open('2\n3\n1 2\n2 3\n3\n1 2\n1 3'), before = named.h.edit.field.value;
    assert.equal(named.h.app._changeGraph(named.graph, 'Rename graph node', () => { named.graph.nodes.get('1').label = 'A'; named.graph.syncText(); }), false);
    assert.match(named.h.said, /多筆測資/);
    assert.deepEqual([named.h.edit.field.value, named.graph.nodes.get('1').label], [before, '1']);
    assert.equal(named.h.app._commitElementEdit(), true);
    assert.equal(named.h.app.elements.length, 2);
});

test('a root chosen on the canvas stays with its test case', () => {
    const graph = new GraphElement(0, 0), h = editorApp(graph);
    h.app._showGraphDialog(graph, true);
    h.type('2\n3\n1 2\n2 3\n3\n1 2\n1 3');
    h.app._changeGraph(graph, 'Set root', () => { graph.rootId = '2'; graph.layout = 'tree'; });
    h.edit.preview();
    assert.equal(h.app._commitElementEdit(), true);
    assert.deepEqual(h.app.elements.map(({ rootId, layout }) => [rootId, layout]), [['2', 'tree'], [null, 'auto']]);
});

test('a graph read as one stays one graph when it is opened again', () => {
    const text = '3 2\n1 2\n2 3\n\n3 3\n1 2\n2 3\n1 3', graph = new GraphElement(0, 0), h = editorApp(graph);
    graph.buildFromText(text);
    const edges = graph.edges.length;
    h.app._showGraphDialog(graph);
    h.press('有向');
    h.edit.preview();
    assert.equal(h.app._commitElementEdit(), true);
    assert.deepEqual([h.app.elements.length, graph.edges.length, graph.directed], [1, edges, true]);
});

test('going back to the text that was there adds no other graph', () => {
    const graph = new GraphElement(0, 0), h = editorApp(graph);
    graph.buildFromText('3 2\n1 2\n2 3');
    h.app._showGraphDialog(graph);
    h.type('2\n3\n1 2\n2 3\n3\n1 2\n1 3');
    assert.equal(h.edit.extras.length, 1);
    h.edit.field.value = '3 2\n1 2\n2 3';
    assert.equal(h.app._commitElementEdit(), true);
    assert.deepEqual([h.app.elements.length, h.app.history.undoStack.length], [1, 0]);
});

test('dropping a node almost on another one survives undo, redo and saving', () => {
    const graph = new GraphElement(0, 0), h = editorApp(graph);
    graph.buildFromText('3 2\n1 2\n2 3', { layout: 'general' });
    const places = () => [...graph.nodes.values()].map(({ x, y }) => [x, y]);
    h.app._changeGraph(graph, 'Move graph node', () => {
        const { x, y } = graph._nodeToWorld(graph.nodes.get('2'));
        graph.moveNodeTo('3', x + 9, y + 4);
    });
    const after = places();
    h.app.history.undo();
    h.app.history.redo();
    assert.deepEqual(places(), after);
});
