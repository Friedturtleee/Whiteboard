import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultRegistry } from '../js/import/index.js';
import { ImportService } from '../js/import/ImportService.js';

/* Pasted texts that look like something with a header or like a graph, but are not: nothing of them may get lost. */

const service = new ImportService({}, createDefaultRegistry());
const read = async (text, opts) => {
    const { importer, result } = await service.parse({ kind: 'text', text }, opts);
    const [element] = result.elements;
    return [importer.id, element.data?.map(row => row.join(' ')).join('/') ?? element.edges?.map(({ u, v }) => `${u}-${v}`).join(' ') ?? element.items ?? element.text];
};
const rowsOf = text => text.replace(/,/g, ' ').replace(/\n/g, '/');

test('a table keeps its first row even if that could be a header', async () => {
    for (const text of ['2 7 6\n9 5 1\n4 3 8', '3 5 7\n1 2 3', '4 1 2 3\n5 6 7 8\n9 1 2 3\n4 5 6 7', '3,1,2\n4,5,6\n7,8,9',
        '4 5 2\n1 2 3\n3 4 5', '9 8 3\n1 2 3\n4 5 6\n7 6 9']) {
        assert.deepEqual(await read(text), ['matrix', rowsOf(text)], text);
        assert.deepEqual(await read(text, { as: 'matrix' }), ['matrix', rowsOf(text)], text);
    }
    assert.equal((await read('4 3 7\n1 2 5\n2 3 1\n1 4 2\n3 5 6'))[0], 'graph');
});

test('a heading with a list is a note, a maze of the same signs is not', async () => {
    assert.equal((await read('# DP\n- state\n- base'))[0], 'markdown');
    assert.equal((await read('## 筆記\n1. 狀態\n2. 轉移'))[0], 'markdown');
    assert.deepEqual(await read('# - -\n- # -\n- - #'), ['matrix', '# - -/- # -/- - #']);
    assert.deepEqual(await read('# a\n# b'), ['matrix', '# a/# b']);
});

test('an array that was copied as program input is read back', async () => {
    assert.deepEqual(await read('3\n7 0 9'), ['matrix', '7 0 9']);
});

test('times, decimals and dates stay whole', async () => {
    for (const text of ['3\n10:30\n11:45\n12:00', '3\n1.5\n2.5\n3.5', '2\n2024/01/05\n2024/02/06']) {
        assert.deepEqual(await read(text), ['matrix', rowsOf(text)], text);
    }
    assert.deepEqual(await read('3\n1.5\n2.5\n3.5', { as: 'queue' }), ['queue', ['3', '1.5', '2.5', '3.5']]);
});

test('lists in code keep their values', async () => {
    assert.deepEqual(await read('Input: nums = [1]\nOutput: 1'), ['matrix', '1']);
    assert.deepEqual(await read("stack = ['(', '[', '{']"), ['matrix', '( [ {']);
    assert.deepEqual(await read('a = [1000000000000000007, 1]'), ['matrix', '1000000000000000007 1']);
    assert.deepEqual(await read('int dp[105] = {0};'), ['text', 'int dp[105] = {0};']);
});

test('"N M" above a table or an array with queries is not a graph', async () => {
    assert.deepEqual(await read('5 4\n1 2 3 4\n5 6 7 8\n9 10 11 12\n13 14 15 16\n17 18 19 20'), ['matrix', '1 2 3 4/5 6 7 8/9 10 11 12/13 14 15 16/17 18 19 20']);
    assert.deepEqual(await read('8 8\n9 3 1 7 5 6 0 8\n1 6\n1 5\n2 7\n2 6\n1 8\n4 8\n3 7\n1 8'), ['matrix', '9 3 1 7 5 6 0 8']);
    assert.deepEqual(await read('3 2 0 1\n1 2 3\n4 5 6'), ['matrix', '1 2 3/4 5 6']);
    assert.deepEqual(await read('5 3\n1 1 3 3\n4 5\n2 3\n1 5'), ['tree', '1-2 1-3 3-4 3-5']);
    assert.deepEqual(await read('A: B C\nB:\nC:'), ['graph', 'A-B A-C']);
});
