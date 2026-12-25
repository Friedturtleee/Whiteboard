import test from 'node:test';
import assert from 'node:assert/strict';
import { ALGORITHMS, runAlgorithm } from '../js/graph/Algorithms.js';
import { combineValues, generateStructure, splitRangeLabel } from '../js/graph/StructureGenerators.js';

const graph = (text, options = {}) => {
    const edges = text.trim().split(';').map(line => {
        const [u, v, w] = line.trim().split(' ');
        return { u, v, ...(w !== undefined && { w }) };
    });
    const nodes = [...new Set(edges.flatMap(({ u, v }) => [u, v]))].sort((a, b) => a - b);
    return { nodes, edges, directed: false, start: nodes[0], ...options };
};
const notes = result => Object.fromEntries([...result.steps.at(-1).nodes].map(([id, { note }]) => [id, note]));
const edgesIn = (result, state) => [...result.steps.at(-1).edges].filter(([, value]) => value === state).map(([index]) => index);

/** Small random graphs checked against brute force. */
function* randomGraphs(count, { directed, min = 1 }) {
    let seed = 7;
    const random = limit => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * limit); };
    for (let round = 0; round < count; round++) {
        const size = 2 + random(6), nodes = Array.from({ length: size }, (_, index) => String(index + 1));
        const edges = Array.from({ length: random(size * 2) + 1 }, () => ({
            u: nodes[random(size)], v: nodes[random(size)], w: String(min + random(9))
        }));
        yield { nodes, edges, directed, start: '1' };
    }
}

function floyd({ nodes, edges, directed }, unit = false) {
    const dist = new Map(nodes.map(a => [a, new Map(nodes.map(b => [b, a === b ? 0 : Infinity]))]));
    const put = (a, b, w) => dist.get(a).set(b, Math.min(dist.get(a).get(b), w));
    for (const { u, v, w } of edges) { put(u, v, unit ? 1 : Number(w)); if (!directed) put(v, u, unit ? 1 : Number(w)); }
    for (const k of nodes) for (const a of nodes) for (const b of nodes) put(a, b, dist.get(a).get(k) + dist.get(k).get(b));
    return dist;
}

test('every step of BFS is a snapshot of its own, with the queue of that moment', () => {
    const { steps } = runAlgorithm('bfs', graph('1 2;1 3;2 4;3 4'));
    assert.deepEqual(steps[0].list.items, ['1']);
    assert.equal(steps[0].nodes.get('1').state, 'open');
    assert.equal(steps[1].nodes.get('1').state, 'current');
    assert.deepEqual(steps[3].list.items, ['2', '3']);
    assert.equal(steps.at(-1).nodes.get('4').note, '2');
    assert.ok(steps.every(step => step.text.zh && step.text.en && !/undefined|NaN/.test(step.text.zh + step.text.en)));
});

test('BFS, Dijkstra and Bellman-Ford agree with Floyd-Warshall', () => {
    for (const directed of [false, true]) {
        for (const item of randomGraphs(120, { directed })) {
            const check = (id, unit) => {
                const expected = floyd(item, unit).get('1'), found = notes(runAlgorithm(id, item));
                for (const node of item.nodes) {
                    assert.equal(found[node] ?? '∞', expected.get(node) === Infinity ? '∞' : String(expected.get(node)), `${id} ${JSON.stringify(item)}`);
                }
            };
            check('bfs', true);
            check('dijkstra');
            check('bellman');
        }
    }
});

test('Bellman-Ford handles negative weights and reports a negative cycle; Dijkstra refuses them', () => {
    const fine = graph('1 2 4;1 3 2;3 2 -1', { directed: true });
    assert.equal(notes(runAlgorithm('bellman', fine))[2], '1');
    assert.match(runAlgorithm('dijkstra', fine).error.zh, /負/);
    assert.match(runAlgorithm('bellman', graph('1 2 1;2 3 -3;3 1 1', { directed: true })).steps.at(-1).text.zh, /負環/);
    assert.match(runAlgorithm('kruskal', graph('1 2 x')).error.en, /not a number/);
});

test('Kruskal finds the minimum weight (checked against every subset)', () => {
    for (const item of randomGraphs(60, { directed: false })) {
        if (item.edges.length > 10) continue;
        const parts = chosen => {
            const parent = new Map(item.nodes.map(id => [id, id]));
            const find = id => parent.get(id) === id ? id : find(parent.get(id));
            for (const { u, v } of chosen) parent.set(find(u), find(v));
            return new Set(item.nodes.map(find)).size;
        };
        const goal = parts(item.edges);
        let best = Infinity;
        for (let mask = 0; mask < 1 << item.edges.length; mask++) {
            const chosen = item.edges.filter((_, index) => mask >> index & 1);
            if (parts(chosen) === goal) best = Math.min(best, chosen.reduce((sum, { w }) => sum + Number(w), 0));
        }
        const result = runAlgorithm('kruskal', item);
        const total = edgesIn(result, 'edge').reduce((sum, index) => sum + Number(item.edges[index].w), 0);
        assert.equal(total, best, JSON.stringify(item));
        assert.match(result.steps.at(-1).text.en, new RegExp(` ${best}\\.$`));
    }
});

test('topological order respects every edge, and a cycle is reported', () => {
    for (const item of randomGraphs(150, { directed: true })) {
        const last = runAlgorithm('topo', item).steps.at(-1);
        const place = new Map(last.list.items.map((id, index) => [id, index]));
        const reach = floyd(item, true);
        const cyclic = item.edges.some(({ u, v }) => reach.get(v).get(u) < Infinity);
        assert.equal(/環/.test(last.text.zh), cyclic, JSON.stringify(item));
        if (!cyclic) for (const { u, v } of item.edges) assert.ok(place.get(u) < place.get(v));
    }
});

test('bridges and cut vertices match removing each one', () => {
    const count = (nodes, edges) => {
        const seen = new Set();
        let parts = 0;
        for (const root of nodes) {
            if (seen.has(root)) continue;
            parts++;
            const stack = [root];
            seen.add(root);
            while (stack.length) {
                const id = stack.pop();
                for (const { u, v } of edges) for (const [a, b] of [[u, v], [v, u]]) {
                    if (a === id && nodes.includes(b) && !seen.has(b)) { seen.add(b); stack.push(b); }
                }
            }
        }
        return parts;
    };
    for (const item of randomGraphs(200, { directed: false })) {
        const { nodes, edges } = item, whole = count(nodes, edges);
        const result = runAlgorithm('bridges', item);
        assert.deepEqual(result.bridges.map(pair => pair.sort().join()).sort(),
            edges.filter((_, index) => count(nodes, edges.filter((__, other) => other !== index)) > whole).map(({ u, v }) => [u, v].sort().join()).sort(), JSON.stringify(item));
        assert.deepEqual(result.cuts, nodes.filter(id => {
            const alone = !edges.some(({ u, v }) => u !== v && (u === id || v === id));
            return !alone && count(nodes.filter(other => other !== id), edges.filter(({ u, v }) => u !== id && v !== id)) > whole;
        }), JSON.stringify(item));
    }
});

test('strongly connected components are the sets of mutually reachable nodes', () => {
    for (const item of randomGraphs(200, { directed: true })) {
        const reach = floyd(item, true);
        const expected = new Set(item.nodes.map(a => item.nodes.filter(b => reach.get(a).get(b) < Infinity && reach.get(b).get(a) < Infinity).join()));
        const found = runAlgorithm('scc', item).groups.map(members => members.sort().join());
        assert.deepEqual(new Set(found), expected, JSON.stringify(item));
        assert.equal(found.length, expected.size);
    }
});

test('DFS gives nested entry and exit times', () => {
    for (const item of randomGraphs(60, { directed: false })) {
        const times = Object.values(notes(runAlgorithm('dfs', item))).filter(Boolean).map(note => note.split('/').map(Number));
        assert.deepEqual(times.flat().sort((a, b) => a - b), Array.from({ length: times.length * 2 }, (_, index) => index + 1));
        for (const [a, b] of times) for (const [c, d] of times) assert.ok(!(a < c && c < b && b < d), 'intervals never overlap partly');
    }
});

test('unsuitable graphs get a reason instead of steps', () => {
    assert.match(runAlgorithm('topo', graph('1 2')).error.zh, /有向/);
    assert.match(runAlgorithm('kruskal', graph('1 2', { directed: true })).error.zh, /無向/);
    assert.match(runAlgorithm('bfs', graph('1 2', { start: '9' })).error.zh, /起點/);
    assert.match(runAlgorithm('bfs', { nodes: Array.from({ length: 301 }, (_, i) => String(i)), edges: [], start: '0' }).error.zh, /300/);
    for (const { id } of ALGORITHMS) assert.ok(runAlgorithm(id, { nodes: [], edges: [] }).error);
});

/** Random trees, their edges written in either direction. */
function* randomTrees(count) {
    let seed = 11;
    const random = limit => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * limit); };
    for (let round = 0; round < count; round++) {
        const size = 1 + random(12), nodes = Array.from({ length: size }, (_, index) => String(index + 1)), edges = [];
        for (let v = 2; v <= size; v++) {
            const ends = [String(1 + random(v - 1)), String(v)];
            if (random(2)) ends.reverse();
            edges.push({ u: ends[0], v: ends[1], w: String(random(9)) });
        }
        yield { nodes, edges, directed: round % 2 === 1, root: nodes[random(size)], start: nodes[random(size)], end: nodes[random(size)] };
    }
}

test('diameter, centroid and LCA agree with brute force', () => {
    for (const tree of randomTrees(200)) {
        const { nodes, root, start, end } = tree, undirected = { ...tree, directed: false };
        const dist = floyd(undirected), hops = floyd(undirected, true), message = JSON.stringify(tree);

        const { ends: [a, b], length } = runAlgorithm('diameter', tree);
        assert.equal(Number(length), Math.max(...nodes.flatMap(u => nodes.map(v => dist.get(u).get(v)))), message);
        assert.equal(dist.get(a).get(b), Number(length));

        // A centroid is a node with the smallest sum of distances to all others.
        const sums = nodes.map(u => nodes.reduce((sum, v) => sum + hops.get(u).get(v), 0));
        assert.deepEqual(runAlgorithm('centroid', tree).centroids.sort(), nodes.filter((_, index) => sums[index] === Math.min(...sums)).sort(), message);

        // The LCA lies on all three paths between the two nodes and the root.
        const between = (x, y) => nodes.filter(m => hops.get(x).get(m) + hops.get(m).get(y) === hops.get(x).get(y));
        const [meeting] = between(start, end).filter(m => between(start, root).includes(m) && between(end, root).includes(m));
        const found = runAlgorithm('lca', tree);
        assert.deepEqual([found.lca, found.length], [meeting, hops.get(start).get(end)], message);
    }
});

test('two-colouring finds an odd cycle exactly when there is one', () => {
    for (const item of randomGraphs(200, { directed: false })) {
        const index = new Map(item.nodes.map((id, at) => [id, at]));
        const colourable = Array.from({ length: 2 ** item.nodes.length }).some((_, mask) =>
            item.edges.every(({ u, v }) => (mask >> index.get(u) & 1) !== (mask >> index.get(v) & 1)));
        const { isBipartite, cycle } = runAlgorithm('bipartite', item);
        assert.equal(isBipartite, colourable, JSON.stringify(item));
        if (isBipartite) continue;
        assert.equal(cycle.length % 2, 1);
        const degree = new Map();
        for (const { u, v } of cycle.map(at => item.edges[at])) for (const id of [u, v]) degree.set(id, (degree.get(id) || 0) + 1);
        assert.ok([...degree.values()].every(count => count === 2), 'a closed cycle');
    }
});

test('the maximum flow equals the smallest cut', () => {
    for (const directed of [true, false]) for (const item of randomGraphs(150, { directed, min: 0 })) {
        const { nodes, edges } = item, start = nodes[0], end = nodes.at(-1);
        let least = Infinity;
        for (let mask = 0; mask < 2 ** nodes.length; mask++) {
            const has = id => mask >> nodes.indexOf(id) & 1;
            if (!has(start) || has(end)) continue;
            least = Math.min(least, edges.reduce((sum, { u, v, w }) => sum + (has(u) && !has(v) || !directed && has(v) && !has(u) ? Number(w) : 0), 0));
        }
        const { flow, cut, steps } = runAlgorithm('maxflow', { ...item, end });
        assert.equal(Number(flow), least, JSON.stringify(item));
        assert.equal(cut.reduce((sum, index) => sum + Number(edges[index].w), 0), least);
        for (const text of steps.at(-1).edgeTexts.values()) { const [used, room] = text.split('/').map(Number); assert.ok(used <= room); }
    }
    assert.match(runAlgorithm('maxflow', graph('1 2 3', { end: '1' })).error.zh, /同一個/);
});

test('a range query of a segment tree gives the value of the range, and visits few nodes', () => {
    const values = ['12', '18', '6', '24', '9', '30', '15', '21', '-4', '7', '5'];
    for (const op of ['sum', 'min', 'max', 'gcd', 'xor']) for (const zeroBased of [false, true]) {
        const { nodes, edges, labels } = generateStructure({ kind: 'segment', input: values.join(' '), options: { op, zeroBased } });
        const ranges = new Map(nodes.map(id => [id, splitRangeLabel(labels.get(id))])), base = zeroBased ? 0 : 1;
        for (let l = 0; l < values.length; l++) for (let r = 0; r < values.length; r++) {
            const query = { nodes, edges, directed: false, ranges, op, start: String(l + base), end: String(r + base) };
            const { result, steps } = runAlgorithm('segquery', query);
            const [from, to] = [Math.min(l, r), Math.max(l, r)];
            const abs = text => text.replace('-', '');               // the gcd of one number keeps its sign here
            assert.equal(op === 'gcd' ? abs(result) : result, op === 'gcd' ? abs(combineValues(op, values.slice(from, to + 1))) : combineValues(op, values.slice(from, to + 1)));
            assert.ok(steps.length <= 4 * 4 + 3);
        }
    }
    assert.match(runAlgorithm('segquery', graph('1 2', { end: '2' })).error.zh, /線段樹/);
    assert.match(runAlgorithm('lca', graph('1 2;2 3;3 1', { end: '2' })).error.zh, /樹/);
});
