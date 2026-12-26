import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultRegistry } from '../js/import/index.js';
import { ImportService } from '../js/import/ImportService.js';

const service = new ImportService({}, createDefaultRegistry());
const read = async text => {
    const { importer, result } = await service.parse({ kind: 'text', text });
    return { type: importer.id, tables: result.elements.map(el => el.data?.map(row => row.join(' '))), elements: result.elements, unread: result.unread };
};
/** The rows of the only matrix in `text`. */
const table = async text => {
    const { type, tables } = await read(text);
    assert.equal(type, 'matrix', text);
    assert.equal(tables.length, 1, text);
    return tables[0];
};

test('the numbers above an array or a table are not part of it', async () => {
    assert.deepEqual(await table('8 3\n1 3 -1 -3 5 3 6 7'), ['1 3 -1 -3 5 3 6 7']);
    assert.deepEqual(await table('4\n1 2 3 4\n5 6 7 8'), ['1 2 3 4', '5 6 7 8']);
    assert.deepEqual(await table('4 10\n4 8 5 3\n5 12 8 1'), ['4 8 5 3', '5 12 8 1']);
    assert.deepEqual(await table('3\n1 2 3\n4 5 6\n7 8 9'), ['1 2 3', '4 5 6', '7 8 9']);
    assert.deepEqual(await table('3 3 5\n1 2 3\n4 5 6\n7 8 9'), ['1 2 3', '4 5 6', '7 8 9']);
    assert.deepEqual(await table('3\n3 5\n4 9\n5 8'), ['3 5', '4 9', '5 8']);
    assert.deepEqual(await table('3\n0.5 1.5\n-2 3\n4 5'), ['0.5 1.5', '-2 3', '4 5']);
    assert.deepEqual(await table('3 50\n10 60\n20 100\n30 120'), ['10 60', '20 100', '30 120']);
    assert.deepEqual(await table('6\nabcabc'), ['a b c a b c']);
});

test('grids of characters: with N alone, and with start and goal above them', async () => {
    assert.deepEqual(await table('4\n....\n.*..\n...*\n*...'), ['. . . .', '. * . .', '. . . *', '* . . .']);
    assert.deepEqual(await table('3\n010\n111\n000'), ['0 1 0', '1 1 1', '0 0 0']);
    assert.deepEqual(await table('2 3\n1 1\n2 3\n..#\n#..'), ['. . #', '# . .']);
    assert.equal((await read('3\nabc\nbca\ncab')).type, 'text', 'a list of words is no grid');
});

test('queries below an array are left out, and the result says from which line on', async () => {
    const counted = await read('5 2\n3 2 4 5 1\n\n2 4\n1 5');
    assert.deepEqual(counted.tables, [['3 2 4 5 1']]);
    assert.equal(counted.unread, 4);
    assert.equal((await read('5\n1 2 3 4 5\n2\n1 3\n2 4')).unread, 3);
    assert.equal((await read('4 3 5\n1 2 5\n1 3 9\n2 3 3\n1 2\n2 1\n1 3\n1 4\n3 2')).unread, 5);
    assert.equal((await read('5\n1 2 3 4 5')).unread, undefined);
    assert.equal((await table('5 9\n3 2 4 5 1\n2 4\n1 5')).length, 4, 'rows that nothing announces stay');
});

test('every test case becomes a matrix of its own', async () => {
    assert.deepEqual((await read('3\n5\n1 2 3 4 5\n1\n7\n2\n4 4')).tables, [['1 2 3 4 5'], ['7'], ['4 4']]);
    assert.deepEqual((await read('2\n5 2\n1 2 3 4 5\n3 1\n3 1 2')).tables, [['1 2 3 4 5'], ['3 1 2']]);
    assert.deepEqual((await read('2\n3\n1 2 3\n4 5 6\n2\n7 8\n9 1')).tables, [['1 2 3', '4 5 6'], ['7 8', '9 1']]);
    assert.deepEqual((await read('2\n2 3\n1 2 3\n4 5 6\n1 2\n7 8')).tables, [['1 2 3', '4 5 6'], ['7 8']]);
    const grids = await read('2\n3 3\n#.#\n...\n#.#\n2 4\n....\n.##.');
    assert.deepEqual(grids.tables, [['# . #', '. . .', '# . #'], ['. . . .', '. # # .']]);
    const [first, second] = grids.elements;
    assert.ok(second.x >= first.x + first.width || second.y >= first.y + first.height, 'side by side');
});

test('graphs and trees stay graphs and trees', async () => {
    const kinds = { '3 3\n1 2 3\n2 3 1\n1 3 2': 'graph', '3\n1 2\n2 3': 'tree', '3\n1 2\n2 3\n1 3': 'graph', '2 1\n1 2': 'graph',
        '4\n1 1 2': 'tree', '2\n3\n1 2\n2 3\n2\n1 2': 'tree', '4\n2 2 4\n2 1 3\n2 2 4\n2 1 3': 'graph', 'A: B C\nB: D': 'graph', '1: 2 3': 'graph' };
    for (const [text, kind] of Object.entries(kinds)) assert.equal((await read(text)).type, kind, text);
});

test('words are text, not a graph without edges', async () => {
    for (const text of ['abracadabra', 'ABCBDAB\nBDCABA', 'TODO: fix this bug', '貪心：先排序，再從左到右選。']) assert.equal((await read(text)).type, 'text', text);
});
