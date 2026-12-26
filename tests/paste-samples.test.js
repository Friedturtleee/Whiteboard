import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultRegistry } from '../js/import/index.js';
import { ImportService } from '../js/import/ImportService.js';
import { readSample } from '../js/import/textUtils.js';

const service = new ImportService({}, createDefaultRegistry());
const read = async (text, opts) => {
    const { importer, result, alternatives } = await service.parse({ kind: 'text', text }, opts);
    return { type: importer.id, element: result.elements[0], others: alternatives.map(({ id }) => id) };
};
const edgesOf = ({ element }) => element.edges.map(({ u, v }) => `${u}-${v}`).join(' ');

test('labels copied along with a sample are not part of its data', async () => {
    const path = '4 3\n1 2\n2 3\n3 4\n';
    for (const text of [
        `Input\n${path}`, `InputCopy\n${path}OutputCopy\n3\n`, `input\r\n${path}output\r\n3`, `Input:\n${path}\nOutput:\n3`,
        `Sample Input 1\n\nCopy\n${path}\nSample Output 1\n\nCopy\n3`, `输入 #1\n\n复制\n\n${path}\n输出 #1\n\n复制\n\n3`,
        `輸入範例 1\n${path}\n輸出範例 1\n3`
    ]) {
        const found = await read(text);
        assert.equal(found.type, 'graph', text);
        assert.equal(edgesOf(found), '1-2 2-3 3-4', text);
    }
    assert.equal((await read('Input\n5 5\n#####\n#...#\n#.#.#\n#...#\n#####')).type, 'matrix');
    assert.equal(readSample('input -> hidden\nhidden -> output'), null);
    assert.equal(readSample('input: h1 h2\nh1: output'), null);
    assert.equal(readSample('Input'), null);
});

test('LeetCode samples: the list with the picture in it is drawn', async () => {
    const graph = await read('Input: n = 5, edges = [[0,1],[0,2],[0,3]], k = 2\nOutput: true');
    assert.equal(graph.type, 'graph');
    assert.equal(graph.element.nodes.size, 5, 'n counts vertices without an edge too');
    assert.equal(edgesOf(graph), '0-1 0-2 0-3');
    assert.ok(graph.others.includes('text'));
    assert.equal((await read('5\n[[0,1],[1,2],[3,4]]')).element.nodes.size, 5);
    assert.equal((await read('times = [[2,1,1],[2,3,1],[3,4,1]], n = 4, k = 2')).element.nodes.has('4'), true);
    assert.equal(edgesOf(await read('adjList = [[2,4],[1,3],[2,4],[1,3]]')), '1-2 1-4 2-3 3-4');

    const tree = await read('Example 1:\n\nInput: root = [5,4,8,11,null,13,4], targetSum = 22\nOutput: true');
    assert.equal(tree.type, 'tree');
    assert.equal(tree.element.treeType, 'binary');

    const rows = async text => { const found = await read(text); return found.type === 'matrix' && found.element.data; };
    assert.deepEqual(await rows('Input: nums = [2,7,11,15], target = 9\nOutput: [0,1]'), [['2', '7', '11', '15']]);
    assert.deepEqual(await rows('nums1 = [1,3], nums2 = [2,4]'), [['1', '3'], ['2', '4']]);
    assert.deepEqual(await rows('grid = [\n  ["1","1"],\n  ["0","1"],\n  ["0","0"]\n]'), [['1', '1'], ['0', '1'], ['0', '0']]);
    assert.deepEqual(await rows('[["1","0","1"],["1","1","0"],["0","0","1"]]'), [['1', '0', '1'], ['1', '1', '0'], ['0', '0', '1']]);
    assert.deepEqual(await rows('board = [".Q","Q."]'), [['.', 'Q'], ['Q', '.']]);
    assert.deepEqual(await rows('intervals = [[1,3],[2,6]]'), [['1', '3'], ['2', '6']]);
    assert.deepEqual(await rows('int a[2][3] = {{1,2,3},{4,5,6}};'), [['1', '2', '3'], ['4', '5', '6']]);
});

test('what is no sample stays as it was', async () => {
    for (const text of ['s = "abcabcbb"', 'n = 5, k = 3', 'int n = 5;\nfor (int i = 0; i < n; i++) cin >> a[i];',
        'dp[i][j] = min(dp[i-1][j], dp[i][j-1]) + 1', 'root1 = [1,2], root2 = [3]', 'const int N = 5;\nint dx[4] = {1, 0, -1, 0};', '[[0,1],[1,2]]', '3\n5 6 7']) {
        assert.equal(readSample(text), null, text);
    }
    const prose = 'Input\nThe first line contains two integers n and m.';
    const found = await read(prose);
    assert.equal(found.type, 'text');
    assert.equal(found.element.text, prose);
    assert.equal((await read('Input\n3 2\n1 2\n2 3', { as: 'text' })).element.text, 'Input\n3 2\n1 2\n2 3');
    const started = performance.now();
    for (const text of ['a '.repeat(200000), '['.repeat(400000), 'a=1,'.repeat(100000), 'Input\n' + ' '.repeat(400000), 'x'.repeat(400000) + '[']) readSample(text);
    assert.ok(performance.now() - started < 1500, 'linear time');
});
