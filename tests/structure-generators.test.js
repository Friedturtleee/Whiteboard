import test from 'node:test';
import assert from 'node:assert/strict';
import {
    GENERATED_KINDS, WORD_END_COLOR, generateStructure, heapify, randomSource, readStructureSource, replaceArrayItem, splitRangeLabel
} from '../js/graph/StructureGenerators.js';
import { GraphElement } from '../js/graph/GraphElement.js';
import { validateWhiteboardElement } from '../js/core/WhiteboardElementValidation.js';
import { LayerNumbers, layerName } from '../js/core/LayerNames.js';
import { readStructureState } from '../js/app/StructureEditor.js';

let seed = 12345;
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = limit => Math.floor(random() * limit);
const numbers = n => Array.from({ length: n }, () => pick(200) - 100);
const generate = (kind, input, options) => generateStructure({ kind, input: Array.isArray(input) ? input.join(' ') : input, options });
const childrenOf = ({ nodes, edges }) => {
    const children = new Map(nodes.map(name => [name, []]));
    for (const { u, v } of edges) children.get(u).push(v);
    return children;
};
const reduce = { sum: list => list.reduce((a, b) => a + b, 0), min: list => Math.min(...list), max: list => Math.max(...list),
    gcd: list => list.reduce((a, b) => { [a, b] = [Math.abs(a), Math.abs(b)]; while (b) [a, b] = [b, a % b]; return a; }), xor: list => list.reduce((a, b) => a ^ b, 0) };

test('every segment tree node has its range and the value of that range', () => {
    for (let n = 1; n <= 40; n++) for (const op of ['sum', 'min', 'max', 'gcd', 'xor']) {
        const values = numbers(n), zeroBased = n % 2 === 0, base = zeroBased ? 0 : 1;
        const found = generate('segment', values, { op, zeroBased });
        const children = childrenOf(found), leaves = new Set();
        assert.equal(found.nodes.length, 2 * n - 1);
        for (const name of found.nodes) {
            const [, value, l, r] = /^(-?\d+)\n\[(\d+),(\d+)\]$/.exec(found.labels.get(name)).map(Number);
            assert.equal(value, reduce[op](values.slice(l - base, r - base + 1)));
            const parts = children.get(name).map(child => /\[(\d+),(\d+)\]$/.exec(found.labels.get(child)).slice(1).map(Number));
            if (l === r) { assert.equal(parts.length, 0); leaves.add(l); }
            else assert.deepEqual([parts[0][0], parts[0][1] + 1, parts[1][1]], [l, parts[1][0], r]);
        }
        assert.equal(leaves.size, n);
        assert.ok(found.labels.get(found.root).endsWith(`\n[${base},${n - 1 + base}]`));
    }
});

test('gcd needs whole numbers; one item of an array can be written differently', () => {
    const { error, line } = generate('segment', '4 6\n0.5', { op: 'gcd' });
    assert.match(error, /整數/);
    assert.equal(line, 2);
    assert.equal(replaceArrayItem('3\n[5, 6, 7]', 1, '-9'), '3\n[5, -9, 7]', 'the size line is no item');
    assert.equal(replaceArrayItem('5 6 7', 0, '1'), '1 6 7');
    const { value, range, l, r } = splitRangeLabel('[2,3]\n7');            // the order of older boards
    assert.deepEqual({ value, range, l, r }, { value: '7', range: '[2,3]', l: 2, r: 3 });
    assert.equal(splitRangeLabel('4\n[1,4]\n9'), null);
});

test('a heap keeps its values and the heap property', () => {
    for (let n = 1; n <= 40; n++) for (const op of ['min', 'max']) {
        const values = numbers(n), found = generate('heap', values, { op });
        const value = name => Number(found.labels.get(name));
        assert.deepEqual(found.nodes.map(value).sort((a, b) => a - b), [...values].sort((a, b) => a - b));
        for (const { u, v } of found.edges) {
            assert.ok(op === 'min' ? value(u) <= value(v) : value(u) >= value(v));
            assert.equal(Number(u), Number(v) >> 1);
        }
        assert.equal(found.edges.length, n - 1);
    }
    assert.deepEqual(heapify([3, 2, 1]), [1, 2, 3]);
});

test('a Fenwick node i covers lowbit(i) values and hangs below i + lowbit(i)', () => {
    for (let n = 1; n <= 40; n++) {
        const values = numbers(n), found = generate('bit', values), parent = new Map(found.edges.map(({ u, v }) => [v, u]));
        for (let i = 1; i <= n; i++) {
            const low = i & -i;
            assert.equal(found.labels.get(String(i)), `${i}\n[${i - low + 1},${i}]\n${reduce.sum(values.slice(i - low, i))}`);
            assert.equal(parent.get(String(i)), i + low <= n ? String(i + low) : undefined);
        }
        assert.equal(found.nodes.length, n);
    }
});

test('a trie holds exactly the words', () => {
    for (let round = 0; round < 40; round++) {
        const input = randomSource('trie', 1 + pick(40), { random }), words = new Set(input.split('\n'));
        const found = generate('trie', input), read = new Set();
        const letters = new Map(found.edges.map(({ u, v, w }) => [v, [u, w]]));
        for (const [name, color] of found.marks) {
            assert.equal(color, WORD_END_COLOR);
            let word = '';
            for (let at = name; at !== found.root; at = letters.get(at)[0]) word = letters.get(at)[1] + word;
            read.add(word);
        }
        assert.deepEqual([...read].sort(), [...words].sort());
        const prefixes = new Set([...words].flatMap(word => [...word].map((_, index) => word.slice(0, index + 1))));
        assert.equal(found.nodes.length, prefixes.size + 1);
        for (const siblings of childrenOf(found).values()) {
            const row = siblings.map(name => letters.get(name)[1]);
            assert.deepEqual(row, [...row].sort());
        }
    }
});

test('disjoint sets connect what the unions connect, with and without path compression', () => {
    for (let round = 0; round < 60; round++) {
        const input = randomSource('dsu', 2 + pick(30), { random }), [first, ...rows] = input.split('\n');
        const n = Number(first), group = Array.from({ length: n + 1 }, (_, index) => index);
        for (const row of rows) {
            const [a, b] = row.split(' ').map(Number), [from, to] = [group[a], group[b]];
            group.forEach((value, index) => { if (value === from) group[index] = to; });
        }
        for (const compress of [false, true]) {
            const found = generate('dsu', input, { compress }), parent = new Map(found.edges.map(({ u, v }) => [v, u]));
            const depth = name => { let steps = 0; while (parent.has(name)) { name = parent.get(name); steps++; } return [name, steps]; };
            assert.equal(found.nodes.length, n);
            assert.equal(found.count, new Set(group.slice(1)).size);
            for (let a = 1; a <= n; a++) {
                assert.ok(depth(String(a))[1] <= Math.log2(n), 'union by size keeps the trees shallow');
                for (let b = 1; b < a; b++) {
                    assert.equal(depth(String(a))[0] === depth(String(b))[0], group[a] === group[b]);
                }
            }
        }
    }
    const height = compress => childrenOf(generate('dsu', '1 2\n3 4\n1 3\n4 4', { compress })).get('1').length;
    assert.deepEqual([height(false), height(true)], [2, 3]);         // "4 4" only runs find(4)
});

test('headers, names, big numbers and decimals are read', () => {
    assert.equal(generate('segment', '3\n5 6 7').nodes.length, 5);
    assert.equal(generate('segment', '[5, 6, 7]').nodes.length, 5);
    assert.equal(generate('segment', '9007199254740993 1').labels.get('1'), '9007199254740994\n[1,2]');
    assert.equal(generate('segment', '0.1 0.2').labels.get('1'), '0.3\n[1,2]');
    assert.deepEqual(generate('dsu', '4 2\n1 2\n3 4').nodes, ['1', '2', '3', '4']);
    assert.deepEqual(generate('dsu', '3\n0 1').nodes, ['0', '1', '2']);
    assert.deepEqual(generate('dsu', '4 2\n1 2').nodes.sort(), ['1', '2', '4']);     // not a header: one row only
    assert.deepEqual(generate('dsu', 'Ann Bob').nodes, ['Ann', 'Bob']);
    for (const kind of GENERATED_KINDS) assert.equal(generate(kind, ' \n '), null);
});

test('limits and mistakes name the line', () => {
    const cases = [
        ['segment', Array(129).fill(1).join('\n'), 129, /128/], ['heap', '1 2\n\nx', 3, /數字/], ['bit', '1 -', 1, /數字/],
        ['trie', Array.from({ length: 61 }, (_, index) => `w${index}`).join('\n'), 61, /60/], ['trie', `a\n${'b'.repeat(33)}`, 2, /32/],
        ['dsu', '1 2\n3', 2, /兩個/], ['dsu', '129', 1, /128/], ['dsu', 'a b\n1 2 3', 2, /兩個/]
    ];
    for (const [kind, input, line, message] of cases) {
        const found = generate(kind, input);
        assert.equal(found.line, line, `${kind} ${input.slice(0, 20)}`);
        assert.match(found.error, message);
    }
    assert.equal(generate('segment', Array(128).fill(1)).nodes.length, 255);
});

const elementOf = (kind, input, options) => {
    const graph = new GraphElement(100, 100);
    apply(graph, kind, input, options);
    return graph;
};
function apply(graph, kind, input, options = {}) {
    const source = readStructureSource({ kind, input, options }), found = generateStructure(source);
    graph.setStructure(found, { layout: 'tree', root: found.root, source });
}

test('the drawing is a saved, valid graph that opens with its input and options again', () => {
    for (const kind of GENERATED_KINDS) {
        const input = randomSource(kind, 9, { random }), graph = elementOf(kind, input, { op: 'max', compress: true });
        const saved = JSON.parse(JSON.stringify(graph.serialize()));
        assert.equal(validateWhiteboardElement(saved), true);
        const loaded = new GraphElement();
        loaded.deserialize(saved);
        assert.deepEqual(JSON.parse(JSON.stringify(loaded.serialize())), saved);
        const state = readStructureState(loaded);
        assert.deepEqual([state.kind, state.text], [kind, input]);
        assert.deepEqual(state.options[kind], graph.source.options);
        assert.ok(loaded.isRooted);
        const places = [...graph.nodes.values()];
        for (const a of places) for (const b of places) {
            assert.ok(a === b || Math.hypot(a.x - b.x, a.y - b.y) > graph.nodeRadius * 2, `${kind}: circles stay apart`);
        }
    }
    const broken = { ...elementOf('heap', '1 2').serialize(), source: { kind: 'other', input: '1' } };
    assert.throws(() => validateWhiteboardElement(broken));
    assert.throws(() => validateWhiteboardElement({ ...broken, source: { kind: 'heap', input: '1', options: { op: {} } } }));
});

test('typing keeps places, lines and hand-made marks; word ends follow the words', () => {
    const graph = elementOf('segment', '1 2 3 4');
    graph.moveNodeTo('4', 900, 700);
    graph.nodes.get('2').mark = '#f06a6a';
    graph.nodes.get('3').mark = WORD_END_COLOR;          // green chosen by hand is no word end
    const before = graph._nodeToWorld(graph.nodes.get('4'));
    apply(graph, 'segment', '1 2 3 9');
    const after = graph._nodeToWorld(graph.nodes.get('4'));
    assert.ok(Math.hypot(before.x - after.x, before.y - after.y) < 1e-6);
    assert.equal(graph.nodes.get('1').label, '15\n[1,4]');
    assert.equal(graph.nodes.get('2').mark, '#f06a6a');
    assert.equal(graph.nodes.get('3').mark, WORD_END_COLOR);
    delete graph.nodes.get('3').mark;
    apply(graph, 'trie', 'ab');
    apply(graph, 'trie', 'abc');
    assert.deepEqual([...graph.nodes.values()].filter(node => node.mark === WORD_END_COLOR).map(node => node.id), ['3']);
});

test('a last single child of a heap is drawn on the left', () => {
    const graph = elementOf('heap', '1 2 3 4');
    assert.ok(graph.nodes.get('4').x < graph.nodes.get('2').x);
});

test('a drawing changed by hand is an ordinary graph', () => {
    const graph = elementOf('segment', '1 2 3');
    graph.nodes.get('1').label = 'top';
    graph.syncText();
    assert.equal(graph.source, null);
    assert.equal('source' in graph.serialize(), false);
    const state = readStructureState(graph);
    assert.equal(state.kind, 'graph');
    assert.ok(graph.matchesText(state.text, state.format));
    // Back to a plain graph from the editor: plain names, the usual circles, no word-end colour.
    const trie = elementOf('trie', 'ab');
    trie.buildFromText('3\n1 2\n1 3', { layout: 'auto' });
    assert.deepEqual([...trie.nodes.values()].map(({ label, mark }) => [label, mark]), [['1', undefined], ['2', undefined], ['3', undefined]]);
    assert.equal(trie.nodeRadius, 20);
});

test('layers are named after the structure', () => {
    const numbers = new LayerNumbers(), graph = new GraphElement(), other = elementOf('segment', '1 2');
    numbers.sync([graph]);
    assert.equal(layerName(graph, numbers.of(graph)), '圖 1');
    apply(graph, 'segment', '1 2');
    numbers.sync([graph, other]);
    assert.equal(layerName(graph, numbers.of(graph)), '線段樹 1');
    assert.equal(layerName(other, numbers.of(other), 'en'), 'Segment tree 2');
    const plain = new GraphElement();
    assert.equal(layerName(plain, numbers.of(plain)), '圖 1');
});

test('random unions count from 0 when asked to', () => {
    for (let n = 2; n < 30; n++) {
        const { nodes } = generate('dsu', randomSource('dsu', n, { zeroBased: true, random }));
        assert.deepEqual(nodes.map(Number).sort((a, b) => a - b), Array.from({ length: n }, (_, index) => index));
    }
});

test('the first item of a column may be the number of the others', () => {
    const input = replaceArrayItem('7\n1\n2\n4', 0, '3');
    assert.deepEqual(generate('segment', input).nodes.length, 7);
    assert.match(generate('segment', input).labels.get('1'), /^10\n/);
    assert.equal(replaceArrayItem('4\n7\n1\n2\n4', 0, '3'), '4\n3\n1\n2\n4');
    assert.equal(replaceArrayItem('7 1 2 4', 0, '3'), '3 1 2 4');
});
