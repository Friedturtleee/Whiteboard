/**
 * Algorithms on a grid (a matrix element) as steps to look at one by one; the grid counterpart of
 * Algorithms.js, drawn by js/ui/AlgorithmPlayer.js. Pure: no DOM and no canvas.
 *
 *   runGridAlgorithm('bfs', { data: [['S', '.'], ['#', 'E']], start: null, near: null })
 *     → { steps: [{ text: { zh, en }, cells: Map('r,c' → { state, note }), list }], …answer }
 *     → { error: { zh, en } }
 *
 * `start` is the cell the user picked ('r,c'), `near` a cell to begin with when the grid does not say where.
 * Keys count from 0, everything shown to the user counts from `base` (1, or 0 when the matrix shows such indices).
 * States: those of Algorithms.js, plus 'wall' (ignored or ruled out) and 'path' (the answer).
 */
export const MAX_GRID_CELLS = 1600;

export const GRID_ALGORITHMS = [
    { id: 'bfs', zh: 'BFS 迷宮最短路', en: 'BFS shortest path', needsStart: true, startLabel: '起點' },
    { id: 'flood', zh: '連通塊（Flood fill）', en: 'Flood fill (count regions)', needsStart: true, startLabel: '要數的格子' },
    { id: 'prefix', zh: '前綴和', en: 'Prefix sum' },
    { id: 'minpath', zh: 'DP 最小路徑和', en: 'Minimum path sum (DP)' },
    { id: 'kadane', zh: '最大子陣列和（Kadane）', en: 'Maximum subarray (Kadane)' },
    { id: 'binary', zh: '二分搜尋', en: 'Binary search', needsStart: true, startLabel: '要找的數' }
];

const t = (zh, en) => ({ zh, en });
const keyOf = (r, c) => `${r},${c}`;
const cellOf = key => key.split(',').map(Number);
const SIDES = [[-1, 0], [0, 1], [1, 0], [0, -1]];

// ── Reading the grid ─────────────────────────────────────────────────────

const textOf = value => String(value ?? '').trim();        // also drops U+3000, the visible blank
const INTEGER = /^[+-]?\d+$/, NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/** All cells as numbers – BigInt when they are integers, so that sums stay exact – or null. */
function numbersOf(rows) {
    const cells = rows.flat();
    if (cells.every(value => INTEGER.test(value))) return rows.map(row => row.map(value => BigInt(value)));
    return cells.every(value => NUMBER.test(value)) ? rows.map(row => row.map(Number)) : null;
}
const show = value => typeof value === 'bigint' ? String(value) : String(Number(value.toPrecision(12)));
/** For the right-hand side of a sum: "3 + (-2)". */
const term = value => value < 0 ? `(${show(value)})` : show(value);

/** What the characters mean: { wall(r, c), start, goal, binary }, or null when it is no maze. */
function mazeOf(rows) {
    const cells = rows.flat().filter(Boolean);
    const drawn = cells.some(value => value === '#' || value === 'X');
    const binary = !drawn && cells.some(value => value === '0' || value === '1') && cells.every(value => /^[01SETG]$/.test(value));
    if (!drawn && !binary && cells.some(value => NUMBER.test(value))) return null;
    const only = letter => {
        const found = [];
        rows.forEach((row, r) => row.forEach((value, c) => { if (value === letter) found.push(keyOf(r, c)); }));
        return found.length === 1 ? found[0] : null;
    };
    return {
        binary, drawn,
        wall: (r, c) => drawn ? rows[r][c] === '#' || rows[r][c] === 'X' : binary && rows[r][c] === '1',
        start: only('S'), goal: only('E') || only('T') || only('G')
    };
}

function readGrid({ data, start = null, near = null, base = 1 }) {
    const rows = data.map(row => row.map(textOf));
    const has = key => { if (!key) return false; const [r, c] = cellOf(key); return rows[r]?.[c] !== undefined; };
    const height = rows.length, width = rows[0]?.length || 0;
    return {
        rows, height, width, base, start: has(start) ? start : null, near: has(near) ? near : null,
        numbers: numbersOf(rows), maze: mazeOf(rows),
        keys: rows.flatMap((row, r) => row.map((_, c) => keyOf(r, c))),
        nameOf(key) { const [r, c] = cellOf(key); return `(${r + base}, ${c + base})`; },
        /** Neighbours that exist, in the order up, right, down, left. */
        around(key) {
            const [r, c] = cellOf(key);
            return SIDES.map(([dr, dc]) => [r + dr, c + dc])
                .filter(([y, x]) => y >= 0 && x >= 0 && y < height && x < width).map(([y, x]) => keyOf(y, x));
        }
    };
}

// ── Steps ────────────────────────────────────────────────────────────────

/** Keeps a log of the changes: a picture of every cell for every step would take far too much memory. */
class GridRecorder {
    constructor() { this.steps = []; this.log = []; this.list = null; }

    set(key, state, note) { this.log.push([key, state, note === undefined ? undefined : String(note)]); }
    show(zh, en, items) { this.list = { zh, en, items: [...items] }; }

    /** `look`: key → state, for this step only. */
    step(text, look = {}) {
        const { log, list } = this, length = log.length;
        this.steps.push({
            text, list,
            get cells() {
                const cells = new Map();
                for (let index = 0; index < length; index++) {
                    const [key, state, note] = log[index];
                    cells.set(key, { state, note: note ?? cells.get(key)?.note });
                }
                for (const [key, state] of Object.entries(look)) cells.set(key, { note: cells.get(key)?.note, state });
                return cells;
            }
        });
    }
}

const RUN = {
    bfs(grid, rec) {
        const { maze, around, nameOf } = grid;
        const isWall = key => maze.wall(...cellOf(key));
        const start = bfsStart(grid);
        if (!start) return { error: t('整張圖都是牆，沒有起點。', 'Every cell is a wall, there is nowhere to start.') };
        if (isWall(start)) return { error: t(`${nameOf(start)} 是牆，請點一個空格當起點。`, `${nameOf(start)} is a wall. Click an open cell to start from.`) };
        const goal = maze.goal === start || (maze.goal && isWall(maze.goal)) ? null : maze.goal;
        const dist = new Map([[start, 0]]), from = new Map(), queue = [start];
        const showQueue = () => rec.show('佇列', 'Queue', queue.map(nameOf));
        for (const key of grid.keys) if (isWall(key)) rec.set(key, 'wall');
        rec.set(start, 'open', 0); showQueue();
        rec.step(t(`從 ${nameOf(start)} 開始，距離 0。${maze.start === start ? '' : '點別的格子可以換起點。'}`,
            `Start at ${nameOf(start)}, distance 0.${maze.start === start ? '' : ' Click another cell to start there.'}`));
        while (queue.length && !dist.has(goal)) {
            const cell = queue.shift(), found = [];
            for (const next of around(cell)) {
                if (dist.has(next) || isWall(next)) continue;
                dist.set(next, dist.get(cell) + 1);
                from.set(next, cell);
                queue.push(next); found.push(next);
                rec.set(next, 'open', dist.get(next));
            }
            showQueue();
            rec.step(found.length
                ? t(`取出 ${nameOf(cell)}，把沒走過的鄰格放進佇列，距離 ${dist.get(cell) + 1}：${found.map(nameOf).join(' ')}`,
                    `Take ${nameOf(cell)} and add its new neighbours at distance ${dist.get(cell) + 1}: ${found.map(nameOf).join(' ')}`)
                : t(`取出 ${nameOf(cell)}，旁邊沒有新的格子。`, `Take ${nameOf(cell)}: nothing new next to it.`), { [cell]: 'current' });
            rec.set(cell, 'done');
        }
        rec.list = null;
        if (!goal) {
            rec.step(t(`完成：走得到 ${dist.size} 格，格子角落是最短距離。`, `Done: ${dist.size} cells can be reached; the corner shows the distance.`));
            return { dist };
        }
        if (!dist.has(goal)) {
            rec.set(goal, 'no');
            rec.step(t(`佇列空了，走不到終點 ${nameOf(goal)}。`, `The queue is empty: the goal ${nameOf(goal)} cannot be reached.`));
            return { dist, path: null };
        }
        const path = [goal];
        while (path[0] !== start) path.unshift(from.get(path[0]));
        for (const key of path) rec.set(key, 'path');
        rec.step(t(`到達終點 ${nameOf(goal)}，最短距離 ${dist.get(goal)}，橘色是其中一條最短路。`,
            `Reached the goal ${nameOf(goal)}: the shortest distance is ${dist.get(goal)}, one such path is orange.`));
        return { dist, path };
    },

    flood(grid, rec) {
        const { around, nameOf } = grid, kind = key => floodKind(grid, key), target = floodTarget(grid);
        const name = target === '' ? t('空白', 'blank') : t(`「${target}」`, `"${target}"`);
        const wanted = grid.keys.filter(key => kind(key) === target), seen = new Set(), sizes = [];
        rec.step(t(`找出相鄰${name.zh}組成的連通塊，每塊一個顏色。點別種格子可以改數那一種。`,
            `Find the regions of adjacent ${name.en} cells, one colour each. Click a different kind of cell to count that instead.`));
        for (const first of wanted) {
            if (seen.has(first)) continue;
            const number = sizes.length + 1, color = `group${sizes.length % 6}`, queue = [first];
            const showQueue = () => rec.show('佇列', 'Queue', queue.map(nameOf));
            let size = 0;
            seen.add(first);
            rec.set(first, color, number); showQueue();
            rec.step(t(`${nameOf(first)} 還沒塗過：第 ${number} 塊。`, `${nameOf(first)} has no colour yet: region ${number}.`), { [first]: 'current' });
            while (queue.length) {
                const cell = queue.shift();
                size++;
                const found = around(cell).filter(key => !seen.has(key) && kind(key) === target);
                for (const key of found) { seen.add(key); queue.push(key); rec.set(key, color, number); }
                showQueue();
                if (found.length) rec.step(t(`從 ${nameOf(cell)} 擴散到 ${found.map(nameOf).join(' ')}`, `Spread from ${nameOf(cell)} to ${found.map(nameOf).join(' ')}`), { [cell]: 'current' });
            }
            sizes.push(size);
        }
        rec.list = null;
        rec.step(t(`完成：${name.zh}共有 ${sizes.length} 塊，最大的有 ${Math.max(0, ...sizes)} 格。`,
            `Done: ${sizes.length} ${sizes.length === 1 ? 'region' : 'regions'} of ${name.en}, the largest has ${Math.max(0, ...sizes)} cells.`));
        return { sizes };
    },

    prefix({ numbers, height, width }, rec) {
        const zero = typeof numbers[0][0] === 'bigint' ? 0n : 0, line = height === 1 || width === 1;
        const sums = numbers.map(row => row.map(() => zero));
        rec.step(line
            ? t('前綴和 = 自己 + 前一格的前綴和，寫在格子角落。', 'Prefix sum = the cell + the prefix sum before it, written in the corner.')
            : t('前綴和 = 自己 + 上 + 左 − 左上，寫在格子角落。左上被加了兩次，要扣掉一次。', 'Prefix sum = the cell + up + left − upper left, written in the corner. The upper left was added twice, so subtract it once.'));
        for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) {
            const up = r ? sums[r - 1][c] : zero, left = c ? sums[r][c - 1] : zero, corner = r && c ? sums[r - 1][c - 1] : zero;
            sums[r][c] = numbers[r][c] + up + left - corner;
            const look = { [keyOf(r, c)]: 'current' }, zh = [show(numbers[r][c])], en = [show(numbers[r][c])];
            const add = (key, sign, value, zhName, enName, state) => {
                look[key] = state;
                zh.push(`${sign} ${zhName} ${term(value)}`); en.push(`${sign} ${enName} ${term(value)}`);
            };
            if (r) add(keyOf(r - 1, c), '+', up, '上', 'up', 'open');
            if (c) add(keyOf(r, c - 1), '+', left, '左', 'left', 'open');
            if (r && c) add(keyOf(r - 1, c - 1), '−', corner, '左上', 'upper left', 'no');
            rec.set(keyOf(r, c), 'done', show(sums[r][c]));
            const name = line ? `pre[${r + c + 1}]` : `pre[${r + 1}][${c + 1}]`;
            const sum = parts => `${name} = ${parts.join(' ')}${parts.length > 1 ? ` = ${show(sums[r][c])}` : ''}`;
            rec.step(t(sum(zh), sum(en)), look);
        }
        const total = show(sums[height - 1][width - 1]);
        rec.step(t(`完成：最後一格 ${total} 就是全部的總和。`, `Done: the last cell, ${total}, is the sum of everything.`));
        return { sums: sums.map(row => row.map(show)) };
    },

    minpath({ numbers, height, width, base }, rec) {
        const best = numbers.map(row => [...row]), from = new Map();
        rec.step(t('從左上走到右下，只能往右或往下。每格記下走到這裡的最小總和。', 'Go from the top left to the bottom right, only right or down. Each cell keeps the smallest sum on the way to it.'));
        for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) {
            const key = keyOf(r, c), own = numbers[r][c], look = { [key]: 'current' };
            const up = r ? best[r - 1][c] : null, left = c ? best[r][c - 1] : null;
            if (r) look[keyOf(r - 1, c)] = 'open';
            if (c) look[keyOf(r, c - 1)] = 'open';
            const useUp = r && (!c || up <= left), previous = useUp ? up : left;
            if (previous !== null) {
                best[r][c] = own + previous;
                from.set(key, useUp ? keyOf(r - 1, c) : keyOf(r, c - 1));
            }
            rec.set(key, 'done', show(best[r][c]));
            const name = `dp[${r + base}][${c + base}]`, sum = `${show(own)} + ${term(previous ?? own)} = ${show(best[r][c])}`;
            rec.step(previous === null ? t(`${name} = ${show(own)}，起點就是自己。`, `${name} = ${show(own)}: the start itself.`)
                : r && c ? t(`${name} = ${show(own)} + min(上 ${show(up)}, 左 ${show(left)}) = ${show(best[r][c])}`, `${name} = ${show(own)} + min(up ${show(up)}, left ${show(left)}) = ${show(best[r][c])}`)
                    : t(`${name} = ${sum}，只能從${useUp ? '上面' : '左邊'}來。`, `${name} = ${sum}: only reachable from ${useUp ? 'above' : 'the left'}.`), look);
        }
        const path = [keyOf(height - 1, width - 1)];
        while (from.has(path[0])) path.unshift(from.get(path[0]));
        for (const key of path) rec.set(key, 'path');
        const answer = show(best[height - 1][width - 1]);
        rec.step(t(`完成：最小路徑和是 ${answer}，從終點往回找就是橘色的路。`, `Done: the minimum path sum is ${answer}; walking back from the end gives the orange path.`));
        return { answer, path };
    },

    kadane({ numbers, keys, base }, rec) {
        const values = numbers.flat();
        let sum = null, from = 0, best = null, range = [0, 0];
        const span = (a, b) => a === b ? t(`第 ${a + base} 格`, `cell ${a + base}`) : t(`第 ${a + base}～${b + base} 格`, `cells ${a + base}–${b + base}`);
        rec.step(t('角落寫「以這格結尾」的最大和：接在前一段後面，或從自己重新開始。', 'The corner shows the best sum ending at that cell: extend the run before it, or start again here.'));
        values.forEach((value, at) => {
            const extend = sum !== null && sum > 0, before = sum;
            if (!extend) { for (let i = from; i < at; i++) rec.set(keys[i], 'wall'); from = at; }
            sum = extend ? sum + value : value;
            const better = best === null || sum > best;
            if (better) { best = sum; range = [from, at]; }
            rec.set(keys[at], 'open', show(sum));
            const news = better ? t(`目前最大 ${show(best)}。`, `Best so far: ${show(best)}.`) : t(`最大還是 ${show(best)}。`, `The best is still ${show(best)}.`);
            rec.step(before === null ? t(`從第 ${base} 格開始，和是 ${show(sum)}。${news.zh}`, `Start at cell ${base} with ${show(sum)}. ${news.en}`)
                : extend ? t(`前一段的和 ${show(before)} 是正的，接上去：${show(before)} + ${term(value)} = ${show(sum)}。${news.zh}`, `The run before sums to ${show(before)} > 0, extend it: ${show(before)} + ${term(value)} = ${show(sum)}. ${news.en}`)
                    : t(`前一段的和 ${show(before)} 不是正的，丟掉，從第 ${at + base} 格重新開始：${show(sum)}。${news.zh}`, `The run before sums to ${show(before)}, which does not help: start again at cell ${at + base} with ${show(sum)}. ${news.en}`),
            { [keys[at]]: 'current' });
        });
        keys.forEach((key, at) => rec.set(key, at >= range[0] && at <= range[1] ? 'path' : 'wall'));
        rec.step(t(`完成：最大子陣列和是 ${show(best)}，在${span(...range).zh}。`, `Done: the maximum subarray sum is ${show(best)}, ${span(...range).en}.`));
        return { best: show(best), range };
    },

    binary(grid, rec) {
        const { keys, base } = grid, values = grid.numbers.flat(), target = values[keys.indexOf(grid.start || grid.near || keys[0])];
        let left = 0, right = values.length - 1, tries = 0;
        const mark = middle => {
            keys.forEach((key, at) => rec.set(key, at < left || at > right ? 'wall' : 'open',
                [at === left && 'l', at === middle && 'm', at === right && 'r'].filter(Boolean).join(' ')));
        };
        mark(-1);
        rec.step(t(`在排好的數列裡找 ${show(target)}：l = ${base}，r = ${right + base}。點別的格子可以換要找的數。`, `Look for ${show(target)} in the sorted row: l = ${base}, r = ${right + base}. Click another cell to look for its value.`));
        while (left <= right) {
            const middle = (left + right) >> 1, value = values[middle];
            const head = `m = (${left + base} + ${right + base}) / 2 = ${middle + base}`, item = `a[${middle + base}]`;
            tries++;
            mark(middle);
            if (value === target) {
                rec.set(keys[middle], 'done');
                rec.step(t(`${head}，${item} = ${show(value)}，找到了，比較 ${tries} 次。`, `${head}, ${item} = ${show(value)}: found after ${tries} ${tries === 1 ? 'comparison' : 'comparisons'}.`));
                return { found: middle, tries };
            }
            const small = value < target;
            rec.step(small
                ? t(`${head}，${item} = ${show(value)} 太小，左半邊都不用看：l = ${middle + 1 + base}。`, `${head}, ${item} = ${show(value)} is too small, drop the left half: l = ${middle + 1 + base}.`)
                : t(`${head}，${item} = ${show(value)} 太大，右半邊都不用看：r = ${middle - 1 + base}。`, `${head}, ${item} = ${show(value)} is too large, drop the right half: r = ${middle - 1 + base}.`), { [keys[middle]]: 'current' });
            if (small) left = middle + 1; else right = middle - 1;
        }
        return { found: -1, tries };       // not reached: the value comes from the row itself
    }
};

function bfsStart({ start, near, maze, keys }) {
    const open = key => key && !maze.wall(...cellOf(key));
    return start || maze.start || (open(near) ? near : keys.find(open)) || null;
}

/** In a maze every open cell counts as floor (also S and E); otherwise equal values belong together. */
function floodKind({ maze, rows }, key) {
    const [r, c] = cellOf(key);
    return maze?.drawn ? (maze.wall(r, c) ? '#' : '.') : rows[r][c];
}

/** What to count: the clicked kind, else islands of 1 in a 0/1 grid, rooms in a maze, the commonest value. */
function floodTarget(grid) {
    const { keys, maze, start } = grid, count = new Map();
    if (start) return floodKind(grid, start);
    for (const key of keys) count.set(floodKind(grid, key), (count.get(floodKind(grid, key)) || 0) + 1);
    if (maze?.binary && count.has('1')) return '1';
    if (maze?.drawn && count.has('.')) return '.';
    return [...count].reduce((a, b) => b[1] > a[1] ? b : a)[0];
}

/** The cell or value an algorithm begins with, for the head of the card. */
export function gridStartName(id, input) {
    const grid = readGrid(input);
    if (gridProblem(id, grid)) return '';
    if (id === 'bfs') { const start = bfsStart(grid); return start ? grid.nameOf(start) : ''; }
    if (id === 'flood') return floodTarget(grid);
    if (id !== 'binary') return '';
    const [r, c] = cellOf(grid.start || grid.near || grid.keys[0]);
    return grid.rows[r][c];
}

function gridProblem(id, { rows, height, width, numbers, maze }) {
    if (!height || !width || !rows.flat().some(Boolean)) return t('矩陣是空的。', 'The matrix is empty.');
    if (height * width > MAX_GRID_CELLS) return t(`矩陣太大：逐步示範最多 ${MAX_GRID_CELLS} 格。`, `The matrix is too large to step through: at most ${MAX_GRID_CELLS} cells.`);
    if (id === 'bfs' && !maze) return t('這不是迷宮：牆要用 #，或整張只有 0 和 1（1 是牆）。', 'This is not a maze: use # for walls, or only 0 and 1 (1 is a wall).');
    if (id === 'bfs' || id === 'flood') return null;
    if (['kadane', 'binary'].includes(id) && height > 1 && width > 1) return t('需要只有一列的矩陣（陣列）。', 'This needs a matrix with a single row (an array).');
    if (!numbers) return t('每一格都要是數字。', 'Every cell must be a number.');
    if (id === 'binary' && numbers.flat().some((value, at, all) => at && value < all[at - 1])) return t('數列要先由小到大排好。', 'The row must be sorted in ascending order.');
    return null;
}

/** Why an algorithm cannot run on this matrix, or null. */
export const gridAlgorithmProblem = (algorithm, input) => gridProblem(algorithm.id, readGrid(input));

export function runGridAlgorithm(id, input) {
    if (!RUN[id]) return { error: t('沒有這個演算法。', 'Unknown algorithm.') };
    const grid = readGrid(input), problem = gridProblem(id, grid);
    if (problem) return { error: problem };
    const rec = new GridRecorder(), result = RUN[id](grid, rec);
    return result.error ? { error: result.error } : { ...result, steps: rec.steps };
}
