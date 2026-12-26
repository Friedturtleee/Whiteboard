import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultRegistry } from '../js/import/index.js';
import { ImportService } from '../js/import/ImportService.js';
import { GraphElement } from '../js/graph/GraphElement.js';
import { validateWhiteboardElement } from '../js/core/WhiteboardElementValidation.js';

const service = new ImportService({}, createDefaultRegistry());
const read = async (text, opts) => {
    const { importer, result } = await service.parse({ kind: 'text', text }, opts);
    return { type: importer.id, elements: result.elements, element: result.elements[0], unread: result.unread };
};
const edgesOf = el => el.edges.map(({ u, v, w }) => `${u}-${v}${w == null || w === '' ? '' : ':' + w}`).join(' ');
const valuesOf = el => [...el.nodes.values()].map(({ nodeWeight }) => nodeWeight).join(' ');

test('values of the vertices between the header and the edges', async () => {
    const tree = await read('4 1\n1 1 0 0\n1 2\n1 3\n1 4');
    assert.equal(tree.type, 'tree');
    assert.equal(edgesOf(tree.element), '1-2 1-3 1-4');
    assert.equal(valuesOf(tree.element), '1 1 0 0');
    validateWhiteboardElement(tree.element.serialize());

    const graph = await read('4 4\n5 1 2 -9\n1 2 7\n2 3 1\n3 4 2\n4 1 3');
    assert.equal(graph.type, 'graph');
    assert.equal(edgesOf(graph.element), '1-2:7 2-3:1 3-4:2 4-1:3');
    assert.equal(valuesOf(graph.element), '5 1 2 -9');
    assert.equal(graph.unread, undefined);

    const cases = await read('2\n3\n1 0 1\n1 2\n1 3\n4\n0 0 1 1\n1 2\n2 3\n2 4');
    assert.deepEqual(cases.elements.map(valuesOf), ['1 0 1', '0 0 1 1']);
    assert.equal(cases.type, 'tree');
});

test('queries below a graph with values or below parents are left out', async () => {
    const counted = await read('5 3\n4 2 5 2 1\n1 2\n1 3\n3 4\n3 5\n\n2 3\n1 5\n2 2');
    assert.equal(counted.type, 'tree');
    assert.equal(counted.unread, 8);
    assert.equal((await read('5\n4 2 5 2 1\n1 2\n1 3\n3 4\n3 5\n2\n2 3\n1 5')).unread, 7);
    const parents = await read('5 3\n1 1 3 3\n4 5\n2 5\n1 4');
    assert.equal(parents.type, 'tree');
    assert.equal(edgesOf(parents.element), '1-2 1-3 3-4 3-5');
    assert.equal(parents.unread, 3);
});

test('two sides that both count from 1 are drawn as two columns', async () => {
    const { type, element } = await read('3 2 4\n1 1\n1 2\n2 1\n3 1');
    assert.equal(type, 'graph');
    assert.equal(edgesOf(element), "1-1' 1-2' 2-1' 3-1'");
    const columns = new Map([...element.nodes.values()].map(({ label, x }) => [label, x]));
    assert.equal(new Set(['1', '2', '3'].map(name => columns.get(name))).size, 1);
    assert.ok(columns.get("1'") > columns.get('1') && columns.get("1'") === columns.get("2'"));
    assert.equal(edgesOf((await read('2 2 3\n1 1 5\n1 2 6\n2 2 7')).element), "1-1':5 1-2':6 2-2':7");
    assert.equal((await read('3 4 2\n1 2\n3 4')).element.nodes.size, 7, 'vertices without an edge count too');
    validateWhiteboardElement(element.serialize());
    const saved = element.serialize(), loaded = GraphElement.fromData(saved);
    loaded.deserialize(saved);
    assert.deepEqual(loaded.serialize(), saved);
});

test('source and sink in the header', async () => {
    const { type, element } = await read('4 5 4 3\n4 2 30\n4 3 20\n2 3 20\n2 1 30\n1 3 30');
    assert.equal(type, 'graph');
    assert.equal(element.nodes.size, 4);
    assert.equal(edgesOf(element), '4-2:30 4-3:20 2-3:20 2-1:30 1-3:30');
});

test('arrays, tables and plain graphs are none of these', async () => {
    const kinds = { '3 3\n1 2 3\n4 5 6\n7 8 9': 'matrix', '4 4\n1 2\n2 3\n3 4\n4 1': 'graph', '5 2\n3 2 4 5 1\n2 4\n1 5': 'matrix',
        '4\n1 2 5\n2 3 7\n2 4 1': 'tree', '3\n3\n1 2 3\n1\n7\n2\n4 4': 'matrix', '5\n3 1 4 1 5': 'matrix', '8 4\n3 2 4 5 1 1 5 3\n2 4\n5 6\n1 8\n3 3': 'matrix',
        '3 4\n.#..\n....\n..#.': 'matrix', '42': 'matrix' };
    for (const [text, kind] of Object.entries(kinds)) {
        const found = await read(text);
        assert.equal(found.type, kind, text);
        if (kind !== 'matrix') assert.equal(valuesOf(found.element).trim(), '', text);
    }
});
