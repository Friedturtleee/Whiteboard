import test from 'node:test';
import assert from 'node:assert/strict';
import { toInputText } from '../js/core/InputText.js';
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
    assert.equal(toInputText({ type: 'pen' }), '');
    assert.equal(toInputText(null), '');
});
