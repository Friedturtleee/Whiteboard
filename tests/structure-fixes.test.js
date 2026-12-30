import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../js/app.js';
import { History } from '../js/core/History.js';
import { TreeElement } from '../js/tree/TreeElement.js';
import { TreeParser } from '../js/tree/TreeParser.js';
import { GraphElement } from '../js/graph/GraphElement.js';
import { runAlgorithm } from '../js/graph/Algorithms.js';
import { parseStructure } from '../js/graph/StructureInput.js';
import { graphImporter, treeImporter } from '../js/import/importers/structureImporter.js';
import { createDefaultRegistry, ImportService } from '../js/import/index.js';

// Just enough DOM for the side panel and the data editors.
class FakeNode {
    constructor(tag) {
        Object.assign(this, { tagName: tag.toUpperCase(), children: [], attributes: {}, dataset: {}, hidden: false, value: '',
            onclick: null, onchange: null });
        this.style = { setProperty() {} };
        this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    querySelector() { return new FakeNode('div'); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    addEventListener() {}
    contains() { return false; }
    remove() {} focus() {} select() {} setSelectionRange() {}
}
globalThis.document = {
    createElement: tag => new FakeNode(tag), body: new FakeNode('body'), documentElement: new FakeNode('html'), activeElement: null,
    getElementById: () => null
};
globalThis.window = { innerWidth: 1400 };

/** An app whose only element is open in the graph editor. */
function openEditor(element) {
    const toasts = [];
    const app = Object.assign(Object.create(App.prototype), {
        elements: [element], settings: {}, renderer: { markDirty() {} }, layerManager: { _reindex() {} }, toolbar: { setTool() {} },
        selectionManager: { selectedElements: [element], clear() { this.selectedElements = []; }, select(value) { this.selectedElements = [value]; } },
        _refreshUI() {}, _updatePanels() {}, _fitView() {}, _autosave() {}, _toast: text => toasts.push(text)
    });
    app.history = new History(app);
    app._showGraphDialog(element);
    return {
        app, toasts,
        get field() { return app._elementEdit.field; },
        type(text) { this.field.value = text; return app._elementEdit.preview(); },
        choose(kind) {
            const find = node => !(node instanceof FakeNode) ? null
                : node.tagName === 'BUTTON' && node.dataset.value === kind ? node : node.children.map(find).find(Boolean) || null;
            const button = find(app._elementEdit.panel.body);
            button.onclick({ currentTarget: button });
        },
        confirm: () => app._elementEdit.panel.confirm()
    };
}

const graphOf = text => { const graph = new GraphElement(100, 80); graph.buildFromText(text); return graph; };
const treeOf = (text, type = 'bst', mode = 'values') => {
    const tree = new TreeElement(100, 80);
    tree.treeType = type;
    assert.equal(tree.buildFromText(text, mode), null);
    return tree;
};
const edges = ({ edges }) => edges.map(({ u, v, w }) => `${u}-${v}${w == null ? '' : `:${w}`}`).join(' ');
/** "5(3(1 .) 8)": a value and, in brackets, its left and right child. */
const outline = node => !node || node.value === null ? '.'
    : `${node.value}${node.children.some(child => child && child.value !== null) ? `(${outline(node.children[0])} ${outline(node.children[1])})` : ''}`;

test('a root given by the text is the root of the drawing, until the user picks another one', () => {
    const query = '5 5 4\n3 1\n2 4\n5 1\n1 4\n2 4\n3 2\n3 5\n1 2\n4 5';
    for (const [text, root] of [['2 0 2 3', '2'], [query, '4'], ['5\n2 0 1 1 2', '2'], ['4 3\n1 2\n1 3\n3 4', '1']]) {
        assert.equal(graphOf(text).facts.root, root, text);
        const h = openEditor(graphOf('1 2'));
        h.type(text);
        assert.equal(h.app.elements[0].facts.root, root, text);
        h.confirm();
    }
    const h = openEditor(graphOf('2 0 2 3'));
    h.type('3 3 0 3');
    assert.equal(h.app.elements[0].facts.root, '3', 'the root follows the text');
    h.confirm();

    const chosen = new GraphElement();
    chosen.setStructure(parseStructure('2 0 2 3'), { text: '2 0 2 3', root: '4' });
    assert.equal(chosen.facts.root, '4');
});

test('N above N numbers is a parent array only when it is a tree', () => {
    const cases = [
        ['5\n3 1 2 5 4', 'values 3 1 2 5 4'], ['5\n1 2 3 4 5', 'values 1 2 3 4 5'], ['4\n8 3 10 1', 'values 8 3 10 1'],
        ['5\n3\n1\n2\n5\n4', 'values 3 1 2 5 4'], ['3\n10\n20\n30', 'values 10 20 30'],
        ['2\n2 1', '2-1'], ['2\n0 1', '0-1'], ['2\n1 2', '1-2'], ['2\n1 1', '1-2'],
        ['5\n0 1 1 2 2', '1-2 1-3 2-4 2-5'], ['5\n-1 0 0 1 1', '0-1 0-2 1-3 1-4'], ['5\n1 1 2 2', '1-2 1-3 2-4 2-5'],
        ['5\n0\n1\n1\n2\n2', '1-2 1-3 2-4 2-5'], ['5\n1\n1\n2\n2', '1-2 1-3 2-4 2-5'],
        ['2\n0\n2\n3', '2-1 2-3 3-4'], ['0\n1\n1\n2\n2', '1-2 1-3 2-4 2-5'],
        ['5\n1 2\n1 3\n2 4\n2 5', '1-2 1-3 2-4 2-5'], ['3\n1 2 5', '1-2:5'], ['3\n1 2 5\n1 3 4', '1-2:5 1-3:4']
    ];
    for (const [text, expected] of cases) {
        const found = parseStructure(text);
        assert.equal(found.values ? `values ${found.values.join(' ')}` : edges(found), expected, JSON.stringify(text));
    }
    const { elements: [tree] } = treeImporter.parse({ kind: 'json', json: { parents: [2, 0, 2] } });
    assert.equal(edges(tree), '2-1 2-3', 'the first parent of a JSON list is no size');
});

test('trees saved before the mode was stored open as what they are', () => {
    // Read again today, this column would be the three values below a size.
    const parents = treeOf('3\n1\n3\n2', 'general', 'auto');
    const h = openEditor(parents);
    h.type(`${h.field.value} 7`);
    assert.equal(edges(h.app.elements[0]), '3-1 1-2 2-4:7');
    h.confirm();
    assert.equal(outline(treeOf('8 3 10 1', 'bst', 'auto').root), '8(3(1 .) 10)');
    const values = openEditor(treeOf('8 3 10 1', 'bst', 'auto'));
    values.type('8 3 10 1 9');
    assert.equal(outline(values.app.elements[0].root), '8(3(1 .) 10(9 .))');
    values.confirm();
});

test('renaming a node to 0 or away from 0 keeps the numbering of the text', () => {
    for (const [text, from, to, expected] of [
        ['4 3\n1 2\n1 3\n2 4', '4', '0', '1-2 1-3 2-0'], ['4\n1 2\n1 3\n2 4', '4', '0', '1-2 1-3 2-0'], ['3 2\n0 1\n1 2', '0', '3', '3-1 1-2']
    ]) {
        const graph = graphOf(text);
        graph.nodes.get(from).label = to;
        graph.syncText();
        assert.equal(edges(parseStructure(graph.inputText, { format: graph.inputFormat, zeroBased: graph.zeroBased })), expected);
        const h = openEditor(graph);
        h.type(`${h.field.value} 5`);
        assert.equal(graph.nodes.size, text.startsWith('3') ? 3 : 4);
        assert.equal(edges(graph._namedStructure()), `${expected}:5`);
        h.confirm();
    }
});

test('Bellman-Ford with a negative cycle ends after a limited number of steps', () => {
    const nodes = Array.from({ length: 300 }, (_, index) => String(index + 1));
    const ring = nodes.map((u, index) => ({ u, v: nodes[(index + 1) % 300], w: index ? '3' : '-5' }));
    const { steps } = runAlgorithm('bellman', { nodes, edges: ring, directed: false, start: '1' });
    assert.ok(steps.length < 2010, `${steps.length} steps`);
    assert.match(steps.at(-1).text.en, /negative cycle/);
    assert.match(steps.at(-2).text.en, /Too many updates/);

    const path = runAlgorithm('bellman', { nodes, edges: ring.slice(1), directed: true, start: '2' });
    assert.equal(path.steps.at(-1).nodes.get('1').note, String(299 * 3));
});

test('a list with null is a binary tree in level order', async () => {
    const service = new ImportService({}, createDefaultRegistry(), {});
    for (const text of ['3 9 20 null null 15 7', '[3,9,20,null,null,15,7]', 'root = [3,9,20,None,None,15,7]',
        '7\n3 9 20 null null 15 7', '5\n3 9 20 null null 15 7']) {
        const h = openEditor(graphOf('1 2'));
        assert.equal(h.type(text).error, undefined, text);
        const [tree] = h.app.elements;
        assert.deepEqual([tree.treeType, outline(tree.root)], ['binary', '3(9 20(15 7))'], text);
        h.confirm();
        const { importer, result } = await service.parse({ kind: 'text', text });
        assert.deepEqual([importer.id, outline(result.elements[0].root)], ['tree', '3(9 20(15 7))'], text);
    }
    const { elements: [short] } = treeImporter.parse({ kind: 'json', json: [1, null, 2] });
    assert.equal(outline(short.root), '1(. 2)');
    assert.deepEqual(parseStructure('8 3 10 1'), { format: 'values', values: ['8', '3', '10', '1'] });
});

test('text without a value empties the editor instead of failing', () => {
    for (const text of [',', ' , ,', '[]', 'root = []']) {
        const h = openEditor(graphOf('1 2'));
        assert.equal(h.type(text).empty, true, text);
        assert.equal(h.confirm(), true, text);
        assert.equal(h.app.elements.length, 0, text);
    }
    assert.equal(edges(parseStructure('[[1],[0],[]]')), '0-1', 'an empty row inside a list still counts');
});

test('a graph with 70,000 edges can be read', () => {
    const rows = Array.from({ length: 70_000 }, (_, index) => `${index % 400 + 1} ${(index * 7 + 3) % 400 + 1}`);
    const text = `400 70000\n${rows.join('\n')}`;
    assert.equal(parseStructure(text).edges.length, 70_000);
    assert.ok(graphImporter.detect({ kind: 'text', text }) > 0.5);
});

test('a change on the canvas shows up in the open editor and survives the next edit', () => {
    const graph = graphOf('4 3\n1 2\n2 3\n3 4');
    const h = openEditor(graph);
    const drag = (from, to) => {
        h.app._edgePreview = { graphElement: graph, sourceNode: graph.nodes.get(from) };
        const { x, y } = graph._nodeToWorld(graph.nodes.get(to));
        h.app._finishEdgeCreation(x, y);
    };
    drag('1', '4');
    assert.equal(h.field.value, '4 4\n1 2\n2 3\n3 4\n1 4');
    h.type(`${h.field.value} 9`);
    assert.equal(edges(graph), '1-2 2-3 3-4 1-4:9');

    // Text with a mistake cannot be rewritten, so it is not thrown away either.
    h.type('4 4\n1 2\n2 3\n3 4 5 6\n1 4 9');
    drag('2', '4');
    assert.equal(h.field.value, '4 4\n1 2\n2 3\n3 4 5 6\n1 4 9');
    assert.equal(edges(graph), '1-2 2-3 3-4 1-4:9');
    assert.equal(h.toasts.length, 1);

    h.type('4 4\n1 2\n2 3\n3 4\n1 4 9');
    h.confirm();
    assert.equal(h.app.history.undoStack.length, 1);
    h.app.history.undo();
    assert.equal(edges(graph), '1-2 2-3 3-4');
});

test('marks set while the editor is open are kept and undone with it', () => {
    const graph = graphOf('1 2');
    const h = openEditor(graph);
    h.app._setGraphMarks(graph, { nodes: new Map([['2', '#ff0000']]) });
    assert.equal(h.confirm(), true);
    assert.equal(graph.nodes.get('2').mark, '#ff0000');
    assert.equal(h.app.history.undoStack.length, 1);
    h.app.history.undo();
    assert.equal(graph.nodes.get('2').mark, undefined);
});

test('a renamed value stays with its own node when the list holds it twice', () => {
    for (const [type, mode, text, more, before, after] of [
        ['bst', 'values', '5 3 5 8', ' 1', 'X(3 5(. 8))', 'X(3(1 .) 5(. 8))'],
        ['avl', 'values', '5 3 5', ' 8 9', 'X(3 5)', 'X(3 8(5 9))'],
        ['binary', 'level', '1 2 2 3', ' 4 4 3', 'X(2(3 .) 2)', 'X(2(3 4) 2(4 3))']
    ]) {
        const tree = treeOf(text, type, mode);
        tree.setNodeValue(tree.root, 'X');
        if (mode === 'level') tree.setEdgeWeight(tree.root.children[1], '7');
        assert.equal(outline(tree.root), before);
        const h = openEditor(tree);
        assert.equal(h.type(text + more).error, undefined);
        assert.equal(outline(tree.root), after);
        if (mode === 'level') assert.deepEqual(tree.root.children.map(child => child.meta?.edgeWeight ?? null), [null, '7']);
        h.confirm();
    }
});

test('a size above the values is no value of the tree', () => {
    for (const [kind, text, expected] of [
        ['bst', '5\n5 3 8 1 9', '5(3(1 .) 8(. 9))'], ['avl', '3\n10 20 30', '20(10 30)'], ['rb', '3\n10\n20\n30', '20(10 30)'],
        ['binary', '7\n1 2 3 4 5 6 7', '1(2(4 5) 3(6 7))'], ['bst', '5\n3 8 1', '5(3(1 .) 8)']
    ]) {
        const h = openEditor(treeOf('1', 'bst'));
        h.choose(kind);
        assert.equal(h.type(text).error, undefined);
        assert.equal(outline(h.app.elements[0].root), expected, text);
        h.confirm();
    }
    // Two rows of a level order: a root with its children is not a size with two values.
    assert.equal(TreeParser.listText('2\n1 3', 'level'), '2\n1 3');
    // What was cut is not cut again when the tree is opened the next time.
    assert.equal(TreeParser.listText(TreeParser.listText('3\n2\n5\n7')), '2 5 7');
    assert.equal(outline(treeOf('5\n5 3 8 1 9').root), '5(3(1 .) 5(. 8(. 9)))', 'saved trees open as they were');
});

test('a layer name of the user survives the change from graph to tree', () => {
    const graph = graphOf('1 2');
    graph.label = 'My graph';
    const h = openEditor(graph);
    h.type('8 3 10 1');
    assert.deepEqual([h.app.elements[0].type, h.app.elements[0].label], ['tree', 'My graph']);
    h.confirm();

    const plain = openEditor(graphOf('1 2'));
    plain.type('8 3 10 1');
    assert.equal(plain.app.elements[0].label, new TreeElement().label);
    plain.confirm();
});

test('parallel edges keep their own marks', () => {
    const graph = graphOf('2 3\n1 2 5\n1 2 8\n1 2 9');
    graph.edges[1].mark = '#ff0000';
    graph.setStructure(parseStructure('2 3\n1 2 5\n1 2 7\n1 2 9'), { text: '2 3\n1 2 5\n1 2 7\n1 2 9' });
    assert.deepEqual(graph.edges.map(edge => edge.mark ?? null), [null, '#ff0000', null]);
});

test('distances and totals of whole numbers are exact', () => {
    const far = '9007199254740993';
    const graph = { nodes: ['1', '2', '3'], edges: [{ u: '1', v: '2', w: far }, { u: '2', v: '3', w: null }], directed: false, start: '1' };
    for (const id of ['dijkstra', 'bellman']) {
        const last = runAlgorithm(id, graph).steps.at(-1);
        assert.deepEqual(['1', '2', '3'].map(node => last.nodes.get(node).note), ['0', far, '9007199254740994'], id);
    }
    assert.match(runAlgorithm('kruskal', graph).steps.at(-1).text.en, /9007199254740994/);

    const decimals = { ...graph, edges: [{ u: '1', v: '2', w: '0.1' }, { u: '2', v: '3', w: '0.2' }] };
    assert.equal(runAlgorithm('dijkstra', decimals).steps.at(-1).nodes.get('3').note, '0.3');
    const mixed = { ...graph, edges: [{ u: '1', v: '2', w: '1234567890123' }, { u: '2', v: '3', w: '0.5' }] };
    assert.equal(runAlgorithm('bellman', mixed).steps.at(-1).nodes.get('3').note, '1234567890123.5');
});

test('an only child of a search tree is drawn on its side', () => {
    const tree = new TreeElement();
    tree.treeType = 'bst';
    tree.buildFromText('8 3 10 1 6 14 4 7 13', 'values');
    const ten = tree.root.children[1], fourteen = ten.children[1], thirteen = fourteen.children[0];
    assert.deepEqual([ten.value, fourteen.value, thirteen.value].map(String), ['10', '14', '13']);
    assert.ok(fourteen.x > ten.x && thirteen.x < fourteen.x);
});

test('search trees order whole numbers above 2^53 exactly', () => {
    const values = ['9007199254740993', '9007199254740992', '9007199254740994'];
    const expected = `${values[0]}(${values[1]} ${values[2]})`;
    for (const type of ['bst', 'avl', 'rb']) assert.equal(outline(treeOf(values.join(' '), type).root), expected, type);
    assert.equal(outline(treeOf('1.5 1 1e3 1000', 'bst').root), '1.5(1 1e3(. 1000))');
});
