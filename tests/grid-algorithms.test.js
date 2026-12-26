import test from 'node:test';
import assert from 'node:assert/strict';
import { GRID_ALGORITHMS, gridAlgorithmProblem, gridStartName, runGridAlgorithm } from '../js/graph/GridAlgorithms.js';
import { MatrixElement } from '../js/elements/MatrixElement.js';
import { validateWhiteboardElement } from '../js/core/WhiteboardElementValidation.js';

const grid = text => text.trim().split('\n').map(line => line.includes(' ') ? line.trim().split(' ') : [...line.trim()]);
const usable = data => GRID_ALGORITHMS.filter(item => !gridAlgorithmProblem(item, { data })).map(item => item.id).join();
const last = result => result.steps.at(-1).cells;

let seed = 11;
const random = limit => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * limit); };
const randomGrid = (pick, height = 1 + random(6), width = 1 + random(6)) =>
    Array.from({ length: height }, () => Array.from({ length: width }, pick));
const cellsOf = data => data.flatMap((row, r) => row.map((_, c) => [r, c]));
const linked = ([a, b], [c, d]) => Math.abs(a - c) + Math.abs(b - d) === 1;

/** Distances by relaxing until nothing changes. */
function slowDistances(data, isWall, start) {
    const open = cellsOf(data).filter(([r, c]) => !isWall(data[r][c]));
    const dist = new Map(open.map(cell => [cell.join(), cell.join() === start ? 0 : Infinity]));
    for (let changed = true; changed;) {
        changed = false;
        for (const a of open) for (const b of open) {
            if (linked(a, b) && dist.get(a.join()) + 1 < dist.get(b.join())) { dist.set(b.join(), dist.get(a.join()) + 1); changed = true; }
        }
    }
    return dist;
}

test('BFS finds the shortest distances on random mazes', () => {
    for (let round = 0; round < 150; round++) {
        const binary = round % 2, wall = binary ? '1' : '#';
        const data = randomGrid(() => random(3) ? (binary ? '0' : '.') : wall);
        const open = cellsOf(data).filter(([r, c]) => data[r][c] !== wall);
        if (!open.length || (binary && data.flat().every(value => value === ''))) continue;
        const start = open[random(open.length)].join();
        const result = runGridAlgorithm('bfs', { data, start });
        for (const [key, distance] of slowDistances(data, value => value === wall, start)) {
            assert.equal(result.dist.get(key) ?? Infinity, distance);
            assert.equal(last(result).get(key)?.note, distance === Infinity ? undefined : String(distance));
        }
    }
});

test('BFS from S to E ends with a shortest path, or says that there is none', () => {
    let found = 0, missing = 0;
    for (let round = 0; round < 150; round++) {
        const data = randomGrid(() => random(3) ? '.' : '#', 2 + random(4), 2 + random(4)), cells = cellsOf(data);
        const from = random(cells.length), to = (from + 1 + random(cells.length - 1)) % cells.length;
        data[cells[from][0]][cells[from][1]] = 'S';
        data[cells[to][0]][cells[to][1]] = 'E';
        const { path, steps } = runGridAlgorithm('bfs', { data });
        const distance = slowDistances(data, value => value === '#', cells[from].join()).get(cells[to].join());
        if (distance === Infinity) { missing++; assert.equal(path, null); assert.match(steps.at(-1).text.zh, /走不到終點/); continue; }
        found++;
        assert.equal(path.length - 1, distance);
        assert.equal(path[0], cells[from].join());
        assert.equal(path.at(-1), cells[to].join());
        path.slice(1).forEach((key, at) => assert.ok(linked(key.split(',').map(Number), path[at].split(',').map(Number))));
        for (const key of path) { const [r, c] = key.split(','); assert.notEqual(data[r][c], '#'); assert.equal(steps.at(-1).cells.get(key).state, 'path'); }
    }
    assert.ok(found > 20 && missing > 10);
});

test('the start: S, else the picked cell, else a cell nearby; a wall is refused', () => {
    const data = grid('#..\n..S');
    assert.equal(gridStartName('bfs', { data, near: '0,1' }), '(2, 3)');
    assert.equal(gridStartName('bfs', { data, start: '0,1' }), '(1, 2)');
    assert.equal(gridStartName('bfs', { data: grid('#..\n...'), near: '0,2' }), '(1, 3)');
    assert.equal(gridStartName('bfs', { data: grid('#..\n...'), near: '0,0' }), '(1, 2)');
    assert.match(runGridAlgorithm('bfs', { data, start: '0,0' }).error.zh, /\(1, 1\) 是牆/);
    assert.match(runGridAlgorithm('bfs', { data: grid('##\n##') }).error.zh, /都是牆/);
    assert.equal(gridStartName('bfs', { data, start: '9,9' }), '(2, 3)', 'a start outside the grid is ignored');
});

test('flood fill finds the regions of random grids', () => {
    for (let round = 0; round < 150; round++) {
        const data = randomGrid(() => String(random(2)));
        const start = `${random(data.length)},${random(data[0].length)}`, [sr, sc] = start.split(',');
        const cells = cellsOf(data).filter(([r, c]) => data[r][c] === data[sr][sc]).map(cell => cell.join());
        const label = new Map(cells.map((key, at) => [key, at]));
        for (let changed = true; changed;) {
            changed = false;
            for (const a of cells) for (const b of cells) {
                if (linked(a.split(',').map(Number), b.split(',').map(Number)) && label.get(a) < label.get(b)) { label.set(b, label.get(a)); changed = true; }
            }
        }
        const result = runGridAlgorithm('flood', { data, start }), final = last(result);
        assert.equal(result.sizes.length, new Set(label.values()).size);
        assert.equal(result.sizes.reduce((a, b) => a + b), cells.length);
        for (const a of cells) for (const b of cells) assert.equal(final.get(a).note === final.get(b).note, label.get(a) === label.get(b));
        assert.equal(final.size, cells.length);
    }
});

test('flood fill counts islands of 1, rooms of a maze, and what was clicked', () => {
    assert.equal(runGridAlgorithm('flood', { data: grid('0 1 0\n1 0 1') }).sizes.length, 3);
    assert.equal(runGridAlgorithm('flood', { data: grid('.#.\nS#E\n.#.') }).sizes.length, 2);
    assert.equal(runGridAlgorithm('flood', { data: grid('.#.\nS#E\n.#.'), start: '0,1' }).sizes.length, 1);
});

test('2D prefix sums and the minimum path sum match brute force', () => {
    for (let round = 0; round < 150; round++) {
        const data = randomGrid(() => String(random(30) - 10)), numbers = data.map(row => row.map(Number));
        const { sums, steps } = runGridAlgorithm('prefix', { data });
        for (const [r, c] of cellsOf(data)) {
            const expected = numbers.slice(0, r + 1).flatMap(row => row.slice(0, c + 1)).reduce((a, b) => a + b, 0);
            assert.equal(Number(sums[r][c]), expected);
            assert.equal(Number(steps.at(-1).cells.get(`${r},${c}`).note), expected);
        }
        const walk = (r, c) => {
            const own = numbers[r]?.[c];
            if (own === undefined) return Infinity;
            return r === data.length - 1 && c === data[0].length - 1 ? own : own + Math.min(walk(r + 1, c), walk(r, c + 1));
        };
        const { answer, path } = runGridAlgorithm('minpath', { data });
        assert.equal(Number(answer), walk(0, 0));
        assert.equal(path.length, data.length + data[0].length - 1);
        assert.equal(path.reduce((sum, key) => { const [r, c] = key.split(','); return sum + numbers[r][c]; }, 0), Number(answer));
    }
});

test('a prefix sum step names and colours the cells it uses; big integers stay exact', () => {
    const { steps } = runGridAlgorithm('prefix', { data: grid('1 2\n3 4') });
    assert.equal(steps[4].text.zh, 'pre[2][2] = 4 + 上 3 + 左 4 − 左上 1 = 10');
    assert.deepEqual([...steps[4].cells].map(([key, { state }]) => `${key} ${state}`), ['0,0 no', '0,1 open', '1,0 open', '1,1 current']);
    assert.equal(steps[1].cells.size, 1, 'earlier steps do not see later cells');
    assert.equal(runGridAlgorithm('prefix', { data: [['9007199254740993', '1']] }).sums[0][1], '9007199254740994');
    assert.equal(runGridAlgorithm('prefix', { data: [['0.1', '0.2']] }).sums[0][1], '0.3');
});

test('Kadane and binary search match brute force on random rows', () => {
    for (let round = 0; round < 200; round++) {
        const data = randomGrid(() => String(random(20) - 10), 1, 1 + random(12)), row = data[0].map(Number);
        let best = -Infinity;
        for (let a = 0; a < row.length; a++) for (let b = a; b < row.length; b++) best = Math.max(best, row.slice(a, b + 1).reduce((x, y) => x + y));
        const kadane = runGridAlgorithm('kadane', { data }), [from, to] = kadane.range;
        assert.equal(Number(kadane.best), best);
        assert.equal(row.slice(from, to + 1).reduce((x, y) => x + y), best);

        const sorted = [[...row].sort((a, b) => a - b).map(String)], at = random(row.length);
        const search = runGridAlgorithm('binary', { data: sorted, start: `0,${at}` });
        assert.equal(sorted[0][search.found], sorted[0][at]);
        assert.ok(search.tries <= Math.floor(Math.log2(row.length)) + 1);
    }
    assert.equal(runGridAlgorithm('kadane', { data: [['1'], ['-5'], ['3']] }).best, '3', 'a column works too');
});

test('algorithms that do not fit the matrix are refused with a reason', () => {
    assert.equal(usable(grid('S.#\n..E')), 'bfs,flood');
    assert.equal(usable(grid('0 1\n1 0')), 'bfs,flood,prefix,minpath');
    assert.equal(usable(grid('5 2\n3 4')), 'flood,prefix,minpath');
    assert.equal(usable([['3', '1', '2']]), 'flood,prefix,minpath,kadane');
    assert.equal(usable([['1', '2', '9']]), 'flood,prefix,minpath,kadane,binary');
    assert.equal(usable([['', '\u3000']]), '');
    assert.equal(usable(Array.from({ length: 41 }, () => Array(40).fill('1'))), '');
    assert.equal(usable(Array.from({ length: 40 }, () => Array(40).fill('1'))), 'bfs,flood,prefix,minpath');
    for (const item of GRID_ALGORITHMS) {
        const problem = gridAlgorithmProblem(item, { data: [] });
        assert.ok(problem.zh && problem.en);
    }
});

test('the largest grid stays quick to compute and to show', () => {
    const data = Array.from({ length: 40 }, () => Array(40).fill('0')), started = performance.now();
    for (const id of ['bfs', 'flood', 'prefix', 'minpath']) {
        const { steps } = runGridAlgorithm(id, { data });
        assert.ok(steps.length <= 1700, `${id}: ${steps.length}`);
        assert.equal(steps.at(-1).cells.size, 1600);
    }
    assert.ok(performance.now() - started < 2000);
});

test('the sentences count from 0 when the matrix shows such indices', () => {
    const text = (id, input) => runGridAlgorithm(id, input).steps.map(step => step.text.zh + step.text.en).join('\n');
    const maze = grid('S.\n#E'), row = grid('1 3 5 7 9');
    assert.match(text('bfs', { data: maze }), /從 \(1, 1\) 開始[^]*終點 \(2, 2\)/);
    assert.match(text('bfs', { data: maze, base: 0 }), /從 \(0, 0\) 開始[^]*終點 \(1, 1\)/);
    assert.match(text('minpath', { data: row, base: 0 }), /dp\[0\]\[4\] = /);
    assert.match(text('kadane', { data: grid('-1 3 5'), base: 0 }), /第 1～2 格/);
    const search = text('binary', { data: row, start: '0,4', base: 0 });
    assert.match(search, /l = 0，r = 4[^]*m = \(0 \+ 4\) \/ 2 = 2，a\[2\] = 5 太小[^]*l = 3。[^]*m = \(3 \+ 4\) \/ 2 = 3，a\[3\] = 7/);
    assert.match(text('binary', { data: row, start: '0,0' }), /l = 1，r = 5[^]*m = \(1 \+ 5\) \/ 2 = 3，a\[3\] = 5 太大[^]*r = 2。/);
    assert.equal(gridStartName('bfs', { data: maze, base: 0 }), '(0, 0)');
});

test('indices of a matrix: kept in the file, both kinds only for a table, and checked when read', () => {
    const matrix = new MatrixElement(), written = [];
    const ctx = new Proxy({}, { get: (_, name) => name === 'fillText' ? text => written.push(text) : name === 'measureText' ? text => ({ width: text.length * 6 })
        : name === 'getTransform' ? undefined : () => {}, set: () => true });
    const drawn = (text, indexBase) => { written.length = 0; matrix.setFromText(text); matrix.indexBase = indexBase; matrix.draw(ctx, { zoom: 1 }); return written.join(''); };
    assert.deepEqual([drawn('a b\nc d', 0), drawn('a b c', 1), drawn('a b', null)], ['abcd0101', 'abc123', 'ab']);
    matrix.indexBase = 0;
    const saved = JSON.parse(JSON.stringify(matrix.serialize()));
    assert.equal(new MatrixElement().deserialize(saved).indexBase, 0);
    validateWhiteboardElement(saved);
    assert.throws(() => validateWhiteboardElement({ ...saved, indexBase: '0' }));
    // Hidden, the file is the same as before there were indices; undo and other people hide them by that.
    matrix.indexBase = null;
    assert.equal('indexBase' in matrix.serialize(), false);
    assert.equal(new MatrixElement().deserialize(saved).deserialize(matrix.serialize()).indexBase, null);
});

test('marks of a matrix follow its size, and an overlay is never saved', () => {
    const matrix = new MatrixElement();
    matrix.setFromText('1 2 3\n4 5 6\n7 8 9');
    matrix.highlights = { '0,0': '#69c46d', '1,2': '#58a6f5', '2,1': '#f06a6a' };
    matrix.setFromText('1 2 0\n4 5 0\n7 8 0');
    assert.equal(Object.keys(matrix.highlights).length, 3, 'editing values keeps the marks');
    matrix.setFromText('1 2\n4 5\n7 8');
    assert.deepEqual(matrix.highlights, { '0,0': '#69c46d', '2,1': '#f06a6a' });
    matrix.insertRow(0);
    assert.deepEqual(matrix.highlights, { '0,0': '#69c46d', '3,1': '#f06a6a' });
    matrix.deleteCol(1);
    assert.deepEqual(matrix.highlights, { '0,0': '#69c46d' });
    matrix.overlay = { cells: new Map([['0,0', { color: '#ffffff', note: '1' }]]) };
    assert.equal('overlay' in matrix.serialize(), false);
});
