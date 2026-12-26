import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStructure, structureToText } from '../js/graph/StructureInput.js';
import { GraphElement } from '../js/graph/GraphElement.js';
import { stressCoordinates } from '../js/graph/GraphAutoLayout.js';
import { GraphLayout } from '../js/graph/GraphLayout.js';
import { TreeElement } from '../js/tree/TreeElement.js';
import { TreeParser } from '../js/tree/TreeParser.js';
import { validateWhiteboardElement } from '../js/core/WhiteboardElementValidation.js';
import { validateTreeElementSource } from '../js/core/TreeSourceValidation.js';
import { Serializer } from '../js/core/Serializer.js';
import { randomStructure } from '../js/app/StructureEditor.js';
import { splitTestCases } from '../js/graph/TestCases.js';
import { edgeLabelMetrics } from '../js/graph/GraphRenderer.js';

const edges = found => found.edges.map(({ u, v, w }) => w === null ? `${u}-${v}` : `${u}-${v}:${w}`).join(' ');

test('the format of contest input is detected', () => {
    const cases = [
        // text, format, edges, facts
        ['5 6\n1 2\n1 3\n2 3\n3 4\n4 5\n5 1', 'edge-list', '1-2 1-3 2-3 3-4 4-5 5-1', { isTree: false, components: 1 }],
        ['5\n1 2\n1 3\n2 4\n2 5', 'edge-list', '1-2 1-3 2-4 2-5', { isTree: true, root: '1' }],
        ['3 2\n0 1 4\n1 2 5', 'edge-list', '0-1:4 1-2:5', { zeroBased: true, weighted: true, root: '0' }],
        ['4 2\n1 2\n3 4', 'edge-list', '1-2 3-4', { components: 2, isForest: true, isTree: false }],
        ['4\n1 2\n2 3\n3 4\n4 1', 'edge-list', '1-2 2-3 3-4 4-1', { isTree: false }],          // N, but not N−1 rows
        ['1 2\n2 3\n3 1', 'edges', '1-2 2-3 3-1', { isTree: false }],                          // not "N M"
        ['[[0,1],[1,2]]', 'edges', '0-1 1-2', { zeroBased: true }],
        ['3\n2 2 3\n1 1\n1 1', 'adjacency', '1-2 1-3', { directed: false, isTree: true }],
        ['3\n1 2\n1 3\n0', 'adjacency', '1-2 2-3', { directed: true }],                        // one-way rows
        ['1: 2 3\n2: 1\n3: 1', 'adjacency', '1-2 1-3', { directed: false }],
        ['0\n1\n1\n2', 'parents', '1-2 1-3 2-4', { root: '1', isTree: true }],
        ['5\n1 1 2 2', 'parents', '1-2 1-3 2-4 2-5', { root: '1' }],                           // p2…pN
        ['4\n0 1 1 2', 'parents', '1-2 1-3 2-4', { root: '1' }],                               // p1…pN
        ['-1 0 0 1 1', 'parents', '0-1 0-2 1-3 1-4', { root: '0', zeroBased: true }]
    ];
    for (const [text, format, expected, facts] of cases) {
        const found = parseStructure(text);
        assert.equal(found.error, undefined, text);
        assert.equal(found.format, format, text);
        assert.equal(edges(found), expected, text);
        for (const [key, value] of Object.entries(facts)) assert.equal(found[key], value, `${text}: ${key}`);
    }
    assert.deepEqual(parseStructure('8 3 10 1'), { format: 'values', values: ['8', '3', '10', '1'] });
    assert.equal(parseStructure('  \n '), null);
});

test('named vertices, arrows and labels are read', () => {
    let found = parseStructure('a -> b\nb->c: 5\nc <- d');
    assert.equal(edges(found), 'a-b b-c:5 d-c');
    assert.equal(found.directed, true);
    found = parseStructure('A B 3\nB -- C\nD');
    assert.equal(edges(found), 'A-B:3 B-C');
    assert.equal(found.directed, false);
    assert.deepEqual(found.nodes, ['A', 'B', 'C', 'D']);
    assert.equal(edges(parseStructure('a->b->c')), 'a-b b-c');
    assert.equal(edges(parseStructure('"New York" B "x: 1"\nB "a -> b"')), 'New York-B:x: 1 B-a -> b');
    assert.equal(parseStructure('a -> b').root, 'a');
    assert.equal(parseStructure('b a\nc b', { directed: true }).root, 'c');
});

test('queries after the edges are ignored, missing edges are only a warning', () => {
    const lca = parseStructure('5 5 4\n3 1\n2 4\n5 1\n1 4\n2 4\n3 2\n3 5\n1 2\n4 5');
    assert.equal(lca.isTree, true);
    assert.equal(lca.root, '4');
    assert.equal(lca.warning.line, 6);
    assert.equal(parseStructure('4\n1 2\n1 3\n3 4\n2\n1 4\n2 3').edges.length, 3);
    const typing = parseStructure('5 6\n1 2\n1 3');
    assert.equal(typing.nodes.length, 5);
    assert.equal(typing.warning.missing, 4);
});

test('errors name the line of the text, counting blank lines', () => {
    const cases = [['4 3\n1 2\n\n1 9\n3 4', 4], ['a -> b\nc ->', 2], ['1 2 3 4\n2 3', 1], ['5 4\n1 2\n3', 3]];
    for (const [text, line] of cases) {
        const found = parseStructure(text);
        assert.equal(found.line, line, text);
        assert.match(found.error, new RegExp(`第 ${line} 行`));
    }
});

test('every detected choice can be overridden, and limits are enforced quickly', () => {
    assert.equal(edges(parseStructure('3 2\n1 2\n2 3', { format: 'edges' })), '3-2 1-2 2-3');
    assert.equal(parseStructure('3 2\n1 2\n2 3', { directed: true }).directed, true);
    assert.equal(parseStructure('3 2\n1 2\n2 3', { root: '3' }).root, '3');
    assert.equal(parseStructure('2\n1', { format: 'nope' }).line, 1);
    const path = n => [`${n}`, ...Array.from({ length: n - 1 }, (_, index) => `${index + 1} ${index + 2}`)].join('\n');
    assert.equal(parseStructure(path(2000)).isTree, true);
    assert.match(parseStructure(path(2001)).error, /2000/);
    assert.match(parseStructure(`501 501\n${path(501).split('\n').slice(1).join('\n')}\n1 501`).error, /500/);
    const start = performance.now();
    assert.ok(parseStructure('1 2\n'.repeat(249_999)).error);
    assert.ok(performance.now() - start < 3000);
});

test('a structure written as text reads back the same', () => {
    for (const text of ['3 3\n1 2 5\n2 3\n3 1', 'A -> B 3\nB -> C', '"a b" -> c "x, y"', '4\n1 2\n1 3\n3 4']) {
        const found = parseStructure(text);
        const written = structureToText(found.nodes, found.edges, { directed: found.directed, header: found.header });
        assert.deepEqual(parseStructure(written), found);
    }
});

test('random structures parse to what was asked for', () => {
    for (let round = 0; round < 20; round++) {
        const tree = parseStructure(randomStructure({ kind: 'tree', n: 9, weighted: true }));
        assert.equal(tree.isTree, true);
        assert.equal(tree.nodes.length, 9);
        const graph = parseStructure(randomStructure({ kind: 'graph', n: 8, m: 12 }));
        assert.deepEqual([graph.nodes.length, graph.edges.length, graph.components], [8, 12, 1]);
    }
    assert.equal(randomStructure({ kind: 'values', n: 6 }).split(' ').length, 6);
});

test('random weights stay in the chosen range', () => {
    const weights = options => parseStructure(randomStructure({ kind: 'tree', n: 200, weighted: true, ...options })).edges.map(({ w }) => Number(w));
    assert.deepEqual([...new Set(weights({ minWeight: 3, maxWeight: -1 }))].sort((a, b) => a - b), [-1, 0, 1, 2, 3], 'either order');
    assert.ok(weights({ minWeight: 7, maxWeight: 7 }).every(weight => weight === 7));
});

test('several test cases are told apart from one graph', () => {
    const read = text => splitTestCases(text)?.cases.map(({ text }) => text.replaceAll('\n', '/')) ?? null;
    assert.deepEqual(read('3\n3\n1 2\n2 3\n4\n1 2\n1 3\n1 4\n4\n1 2\n2 3\n3 4'), ['3/1 2/2 3', '4/1 2/1 3/1 4', '4/1 2/2 3/3 4']);
    assert.deepEqual(read('2\n3 2\n1 2 9\n2 3 4\n\n2 1\n1 2 5'), ['3 2/1 2 9/2 3 4', '2 1/1 2 5']);
    assert.deepEqual(read('2\n5\n1 1 2 2\n3\n1 1'), ['5/1 1 2 2', '3/1 1']);
    assert.deepEqual(read('3 2\n1 2\n2 3\n\n2 1\n1 2'), ['3 2/1 2/2 3', '2 1/1 2']);
    // Still being typed: what is complete counts.
    const typing = splitTestCases('3\n3\n1 2\n2 3\n4\n1 2');
    assert.deepEqual([typing.announced, typing.cases.length, typing.cases[0].from, typing.cases[0].to], [3, 1, 1, 4]);
    for (const text of ['4\n1 2\n1 3\n3 4\n2\n1 4\n2 3', '5\n3\n1\n2\n5\n4', '3\n1 2\n2 1 3\n1 2', '5\n3 1\n2 3', '7\n1 2\n1 3\n2 4\n2 5\n3 6\n3 7',
        '5\n1 1 2 2', '3 2\n1 2\n2 3', '5 5 4\n3 1\n2 4\n5 1\n1 4\n2 4\n3 2\n3 5\n1 2\n4 5', '8 3 10 1', '1 2\n2 3', '']) {
        assert.equal(splitTestCases(text), null, text);
    }
});

test('auto shows trees rooted, other graphs freely, and switching needs no text', () => {
    const graph = new GraphElement(100, 100);
    graph.buildFromText('5 4\n1 2\n1 3\n2 4\n2 5');
    assert.equal(graph.isRooted, true);
    const y = id => Math.round(graph.nodes.get(id).y);
    assert.ok(y('1') < y('2') && y('2') === y('3') && y('3') < y('4'));
    const anchor = graph._nodeToWorld(graph.nodes.get('1'));
    graph.setLayout({ rootId: '4' });
    assert.ok(y('4') < y('2') && y('2') < y('1'));
    graph.setLayout({ rootId: null });
    graph.buildFromText('6 5\n1 2\n1 3\n2 4\n2 5\n3 6');
    const after = graph._nodeToWorld(graph.nodes.get('1'));
    assert.ok(Math.hypot(after.x - anchor.x, after.y - anchor.y) < 1e-6, 'the root stays where it was');
    graph.setLayout({ layout: 'general' });
    assert.equal(graph.isRooted, false);
    graph.buildFromText('3 3\n1 2\n2 3\n3 1', { layout: 'auto' });
    assert.equal(graph.isRooted, false);
    graph.setLayout({ layout: 'tree' });
    assert.equal(y('2'), y('3'));                  // breadth-first rows even with a cycle

    const star = new GraphElement();
    star.buildFromText(['200', ...Array.from({ length: 199 }, (_, index) => `1 ${index + 2}`)].join('\n'));
    assert.equal(star.isRooted, false, 'a row of 199 leaves is unreadable as a tree');
});

test('weights and labels change without moving nodes', () => {
    const graph = new GraphElement();
    graph.buildFromText('4 4\n1 2\n2 3\n3 4\n4 1');
    graph.moveNodeTo('1', 500, 400);
    const places = () => [...graph.nodes.values()].map(node => graph._nodeToWorld(node)).map(({ x, y }) => [Math.round(x), Math.round(y)]);
    const before = places();
    graph.buildFromText('4 4\n1 2 7\n2 3 8\n3 4\n4 1 9');
    assert.deepEqual(places(), before);
    graph.relayout();
    assert.notDeepEqual(places(), before);
});

test('Euler tour times follow the drawn order', () => {
    const graph = new GraphElement();
    graph.buildFromText('4\n1 2\n1 3\n2 4');
    graph.setLayout({ eulerTour: true });
    assert.deepEqual(Object.fromEntries(graph.eulerTimes), { 1: [1, 8], 2: [2, 5], 4: [3, 4], 3: [6, 7] });
});

test('new graph fields are optional, validated and round-trip', () => {
    const graph = new GraphElement(5, 6);
    graph.buildFromText('A -> B\nA -> C 3', { layout: 'tree', root: 'B' });
    graph.setLayout({ eulerTour: true });
    const data = JSON.parse(JSON.stringify(graph.serialize()));
    assert.equal(validateWhiteboardElement(data), true);
    const copy = new GraphElement();
    copy.deserialize(data);
    assert.deepEqual(JSON.parse(JSON.stringify(copy.serialize())), data);
    for (const field of ['layout', 'rootId', 'eulerTour', 'inputFormat']) {
        const { [field]: _dropped, ...rest } = data;
        assert.equal(validateWhiteboardElement(rest), true, field);
        assert.throws(() => validateWhiteboardElement({ ...data, [field]: { evil: 1 } }), /圖/, field);
    }
    assert.throws(() => validateWhiteboardElement({ ...data, layout: 'spiral' }), /圖/);
    assert.throws(() => validateWhiteboardElement({ ...data, rootId: 'x'.repeat(200) }), /圖/);
});

test('boards saved before the merge load and look the same', () => {
    const app = { elements: [], camera: { x: 0, y: 0, zoom: 1 }, selectionManager: { clear() {} }, renderer: { markDirty() {} }, history: { clear() {} } };
    const base = { x: 10, y: 20, width: 400, height: 350 };
    const oldGraph = {
        ...base, type: 'graph', directed: true, zeroBased: false, graphMode: 'edge-list', nodeRadius: 20, inputText: '3 2\n1 2\n2 3',
        graphNodes: [{ id: '1', x: 60, y: 60, label: '1' }, { id: '2', x: 180, y: 90, label: '2' }, { id: '3', x: 300, y: 200, label: '3' }],
        edges: [{ u: '1', v: '2', w: null, directed: true }, { u: '2', v: '3', w: null, directed: true }]
    };
    const oldTree = { ...base, type: 'tree', treeType: 'euler', inputMode: 'auto', nodeRadius: 18, inputText: '3\n1 2\n1 3', nodeValueOverrides: { 'r.0': 'x' } };
    Serializer.loadJSONData(app, { elements: [oldGraph, oldTree] });
    const [graph, tree] = app.elements;
    assert.deepEqual([...graph.nodes.values()].map(({ x, y }) => [x, y]), [[60, 60], [180, 90], [300, 200]]);
    assert.equal(graph.width, 400);
    assert.equal(graph.isRooted, false, 'an old path graph is not redrawn as a tree');
    assert.equal(graph.matchesText(), true);
    assert.equal(tree.type, 'tree');
    assert.equal(tree.root.children[0].value, 'x');
    for (const element of app.elements) validateWhiteboardElement(JSON.parse(JSON.stringify(element.serialize())));
});

test('level-order binary trees keep the side of an only child', () => {
    const tree = new TreeElement();
    tree.treeType = 'binary';
    assert.equal(tree.buildFromText('[1, null, 2, 3]', 'level'), null);
    const { root } = tree;
    assert.equal(root.children[0], null);
    assert.equal(root.children[1].value, '2');
    assert.equal(root.children[1].children[0].value, '3');
    assert.ok(root.children[1].x > root.x);
    assert.ok(root.children[1].children[0].x < root.children[1].x);
    const data = JSON.parse(JSON.stringify(tree.serialize()));
    assert.equal(validateWhiteboardElement(data), true);
    assert.doesNotThrow(() => validateTreeElementSource(data));
    const copy = new TreeElement();
    copy.deserialize(data);
    assert.equal(copy.root.children[1].children[0].value, '3');
    assert.match(TreeParser.buildLevelOrder(['null', '1']).error, /根節點/);
    assert.match(TreeParser.buildLevelOrder(['1', 'null', 'null', '4']).error, /空節點/);
});

test('rows added below a complete header update the header instead of turning it into an edge', () => {
    const header = text => parseStructure(text, { keepHeader: true }).newHeader;
    const found = parseStructure('7 6\n1 2 5\n1 3 2\n2 4 7\n2 5 1\n3 6 4\n3 7 9\n7 8 3', { keepHeader: true });
    assert.deepEqual([found.nodes.length, found.edges.length, found.newHeader, found.isTree], [8, 7, '8 7', true]);
    assert.equal(header('3\n1 2\n2 3\n3 4'), '4');
    assert.equal(header('3\n1 2\n2 3\n3 1'), '3 3');
    assert.equal(header('3 3\n0 1\n1 2\n2 0\n2 3'), '4 4');
    assert.equal(header('3 2\n1 2'), '3 1');
    assert.equal(header('3 2\n1 2\n2 3'), null);
    assert.equal(parseStructure('3 2\n1 2\n2 9', { keepHeader: true }).line, 3, 'a wrong ID is still a typo');
    assert.equal(parseStructure('3 2\n1 2\n2 3\n3 40', { keepHeader: true }).line, 4);
});

test('random graphs count from 0 or from 1, and are read that way', () => {
    for (const kind of ['tree', 'graph']) for (const zeroBased of [true, false]) for (let n = 2; n < 30; n++) {
        const found = parseStructure(randomStructure({ kind, n, m: n + 3, zeroBased, weighted: n % 2 === 0 }));
        assert.deepEqual([found.zeroBased, found.nodes[0], found.nodes.at(-1), found.warning], [zeroBased, zeroBased ? '0' : '1', String(zeroBased ? n - 1 : n), null]);
    }
});

test('all test cases of an input count from the same number', () => {
    const { zeroBased, cases } = splitTestCases('2\n3 2\n0 1\n1 2\n4 2\n1 2\n2 3');
    assert.equal(zeroBased, true, 'the second case has no 0 of its own');
    assert.equal(cases.length, 2);
    assert.equal(splitTestCases('2\n3\n1 2\n2 3\n2\n1 2').zeroBased, undefined);
    // Graphs copied together may differ; each is read by itself then. Within one case 0 and N exclude each other.
    assert.deepEqual([splitTestCases('2\n2\n0 1\n2\n1 2').zeroBased, splitTestCases('2\n2\n0 1\n2\n1 2').cases.length], [undefined, 2]);
    assert.equal(splitTestCases('2\n2\n0 2\n2\n1 2'), null);
});

test('weights where edges cross do not cover each other', () => {
    const ctx = new Proxy({ canvas: { width: 4000, height: 4000 }, getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }), measureText: text => ({ width: String(text).length * 6.05, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2, fontBoundingBoxAscent: 9, fontBoundingBoxDescent: 3 }) },
        { get: (target, key) => key in target ? target[key] : () => {}, set: (target, key, value) => { target[key] = value; return true; } });
    const graph = new GraphElement(0, 0);
    graph.buildFromText('8 10\n0 1 1\n1 2 9\n2 3 1\n3 4 14\n2 5 9\n1 6 2\n3 7 13\n0 4 17\n1 7 5\n6 7 7', { layout: 'general' });
    graph.draw(ctx, { zoom: 1, x: 0, y: 0 });
    const places = graph.edges.map((_, index) => edgeLabelMetrics(ctx, graph.edges, index).place);
    for (let a = 0; a < places.length; a++) for (let b = 0; b < a; b++) {
        assert.ok(Math.abs(places[a].x - places[b].x) >= 16 || Math.abs(places[a].y - places[b].y) >= 16, `${graph.edges[a].w} on ${graph.edges[b].w}`);
    }
});

test('a general graph is drawn at even lengths, and a large one without overlaps', () => {
    // 12 × 12 grid: every edge has room to be exactly as long as asked, and the opposite corners are far apart.
    const side = 12, count = side * side, nbrs = Array.from({ length: count }, () => []);
    const join = (a, b) => { nbrs[a].push(b); nbrs[b].push(a); };
    for (let i = 0; i < count; i++) {
        if (i % side < side - 1) join(i, i + 1);
        if (i + side < count) join(i, i + side);
    }
    const xs = new Float64Array(count), ys = new Float64Array(count);
    stressCoordinates({ n: count, nbrs }, { L: 84 }, xs, ys);
    const distance = (a, b) => Math.hypot(xs[a] - xs[b], ys[a] - ys[b]);
    nbrs.forEach((list, a) => list.forEach(b => assert.ok(Math.abs(distance(a, b) / 84 - 1) < 0.25, `${a}–${b}: ${distance(a, b)}`)));
    assert.ok(distance(0, count - 1) > 84 * side * 1.2);

    const nodes = new Map(Array.from({ length: 400 }, (_, i) => [String(i), { id: String(i), x: 0, y: 0 }]));
    const edges = Array.from({ length: 399 }, (_, i) => ({ u: String(i * 7 % (i + 1)), v: String(i + 1) }));
    for (let i = 0; i < 300; i++) edges.push({ u: String(i), v: String((i * 37 + 11) % 400) });
    GraphLayout.layout(nodes, edges, { width: 1, height: 1, aspectRatio: 1.2, nodeRadius: 20, iterations: 80 });
    assert.equal(GraphLayout.hasOverlaps(nodes, 47.9), false);
});
