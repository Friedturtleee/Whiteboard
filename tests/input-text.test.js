import test from 'node:test';
import assert from 'node:assert/strict';
import { toInputText, toTestCases } from '../js/core/InputText.js';
import { inReadingOrder } from '../js/app/CopyAsInput.js';
import { splitTestCases } from '../js/graph/TestCases.js';
import { GraphElement } from '../js/graph/GraphElement.js';
import { MatrixElement } from '../js/elements/MatrixElement.js';

const graph = (text, options) => { const element = new GraphElement(); assert.equal(element.buildFromText(text, options), null); return element; };
const matrix = data => Object.assign(new MatrixElement(), { data });

test('a graph becomes N M and its edges; text that already is program input is kept', () => {
    assert.equal(toInputText(graph('4 3\n1 2 5\n2 3 1\n3 4 9')), '4 3\n1 2 5\n2 3 1\n3 4 9');
    assert.equal(toInputText(graph('1 2\n2 3\n3 1\n3 4', { format: 'edges' })), '4 4\n1 2\n2 3\n3 1\n3 4');
    assert.equal(toInputText(graph('1 2\n1 3', { format: 'edges' })), '3\n1 2\n1 3', 'a tree: N, then N-1 edges');
    assert.equal(toInputText(new GraphElement()), '');
});

test('what is copied reads back as the same graph', () => {
    for (const text of ['5 4\n1 2\n1 3\n3 4\n3 5', '3 3\n0 1\n1 2\n2 0', '6 2\n1 2\n5 6']) {
        const first = graph(text), second = graph(toInputText(first));
        assert.deepEqual([...second.nodes.keys()].sort(), [...first.nodes.keys()].sort());
        assert.equal(second.edges.length, first.edges.length);
    }
});

test('numbers are separated, mazes are not, blanks are filled', () => {
    assert.equal(toInputText(matrix([['1', '-2'], ['', '30']])), '2 2\n1 -2\n0 30');
    assert.equal(toInputText(matrix([['S', '.'], ['#', '']])), '2 2\nS.\n#.');
    assert.equal(toInputText({ type: 'queue', items: ['3', '', '4'] }), '2\n3 4');
    assert.equal(toInputText(matrix([['7', '', '9']])), '3\n7 0 9', 'one row is an array: N, then its values');
    assert.equal(toInputText(matrix([['S', '.', '#']])), '1 3\nS.#', 'a maze of one row keeps both sizes');
    assert.equal(toInputText({ type: 'pen' }), '');
    assert.equal(toInputText(null), '');
});

test('several graphs become the test cases of one input, and are read back as they were', () => {
    const trees = ['3\n1 2\n2 3', '4\n1 2\n1 3\n1 4', '2\n1 2'].map(text => graph(text));
    assert.equal(toTestCases(trees), '3\n3\n1 2\n2 3\n4\n1 2\n1 3\n1 4\n2\n1 2');
    assert.equal(toTestCases(trees.slice(0, 1)), toInputText(trees[0]));
    // One of them is no tree: then every case says how many edges it has.
    const mixed = toTestCases([trees[0], graph('3 3\n1 2\n2 3\n3 1')]);
    assert.equal(mixed, '2\n3 2\n1 2\n2 3\n3 3\n1 2\n2 3\n3 1');
    assert.deepEqual(splitTestCases(mixed).cases.map(({ text }) => text), ['3 2\n1 2\n2 3', '3 3\n1 2\n2 3\n3 1']);
    const at = (id, x, y) => ({ id, x, y, width: 50, height: 100 });
    assert.equal(inReadingOrder([at('d', 0, 200), at('b', 100, 30), at('a', 0, 40), at('c', 200, 0)]).map(({ id }) => id).join(''), 'abcd');
});

test('two nodes given by a parent are copied as an edge', () => {
    const pair = new GraphElement(0, 0), path = new GraphElement(0, 0);
    pair.buildFromText('2\n1');
    path.buildFromText('3\n1 2\n2 3');
    assert.equal(toInputText(pair), '2\n1 2');
    assert.equal(toTestCases([pair, path]), '2\n2\n1 2\n3\n1 2\n2 3');
});
