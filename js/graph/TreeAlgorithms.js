/**
 * Algorithms on trees, as steps (see Algorithms.js): diameter, centroid, lowest common ancestor, and the range
 * query of a segment tree. The direction of the edges does not matter to them. Pure.
 */
import { add, adjacency, readWeights, t } from './AlgorithmSteps.js';
import { combineValues } from './StructureGenerators.js';

export function isTree({ nodes, edges }) {
    if (edges.length !== nodes.length - 1) return false;
    const next = adjacency({ nodes, edges, directed: false }), seen = new Set([nodes[0]]);
    for (const id of seen) for (const { to } of next.get(id)) seen.add(to);
    return seen.size === nodes.length;
}

/** From `root` to the leaves: { order, parent: Map, via: Map(node → edge index), depth: Map }. */
function hang(next, root) {
    const parent = new Map([[root, null]]), via = new Map(), depth = new Map([[root, 0]]), order = [root];
    for (const u of order) for (const { to, index } of next.get(u)) {
        if (parent.has(to)) continue;
        parent.set(to, u); via.set(to, index); depth.set(to, depth.get(u) + 1);
        order.push(to);
    }
    return { order, parent, via, depth };
}

const OPERATION_NAMES = { sum: t('總和', 'Sum'), min: t('最小值', 'Minimum'), max: t('最大值', 'Maximum'), gcd: t('GCD', 'GCD'), xor: t('XOR', 'XOR') };

export const TREE_RUN = {
    diameter(graph, rec) {
        const { weights, zero } = readWeights(graph.edges), next = adjacency({ ...graph, directed: false });
        const negative = graph.edges[weights.findIndex(weight => weight < 0)];
        if (negative) return { error: t(`邊 ${negative.u}–${negative.v} 的權重是負的，走兩次的做法不適用。`, `Edge ${negative.u}–${negative.v} has a negative weight; walking twice does not work then.`) };
        const walk = from => {
            const { order, parent, via } = hang(next, from), dist = new Map([[from, zero]]);
            let far = from;
            rec.clear();
            rec.node(from, 'open'); rec.note(from, 0);
            rec.step(t(`從 ${from} 出發，算出到每個節點的距離。`, `Start at ${from} and work out the distance to every node.`));
            for (const v of order.slice(1)) {
                const u = parent.get(v);
                dist.set(v, add(dist.get(u), weights[via.get(v)]));
                if (dist.get(v) > dist.get(far)) far = v;
                rec.node(v, 'done'); rec.note(v, dist.get(v));
                rec.step(t(`從 ${u} 走到 ${v}，距離 ${dist.get(v)}。`, `From ${u} to ${v}: distance ${dist.get(v)}.`), { edge: via.get(v), node: v });
                rec.edge(via.get(v), 'edge');
            }
            return { far, dist, parent, via };
        };
        const first = walk(graph.start), a = first.far;
        rec.step(t(`離 ${graph.start} 最遠的是 ${a}，它一定是直徑的一端。`, `${a} is farthest from ${graph.start}, so it is one end of the diameter.`), { node: a });
        const { far: b, dist, parent, via } = walk(a), path = [b];
        rec.clear();
        for (const [id, distance] of dist) rec.note(id, distance);
        while (path.at(-1) !== a) { rec.edge(via.get(path.at(-1)), 'edge'); path.push(parent.get(path.at(-1))); }
        for (const id of path) rec.node(id, 'done');
        rec.step(t(`離 ${a} 最遠的是 ${b}：直徑是 ${a} 到 ${b}，長度 ${dist.get(b)}，經過 ${path.length - 1} 條邊。`,
            `${b} is farthest from ${a}: the diameter runs from ${a} to ${b}, length ${dist.get(b)}, ${path.length - 1} edges.`));
        return { ends: [a, b], length: String(dist.get(b)) };
    },

    centroid(graph, rec) {
        const { nodes, start } = graph, n = nodes.length, { order, parent, via } = hang(adjacency({ ...graph, directed: false }), start);
        const size = new Map(nodes.map(id => [id, 1])), heaviest = new Map(nodes.map(id => [id, 0])), centroids = [];
        rec.step(t(`以 ${start} 為根，從最下面往上算子樹大小，寫在節點旁。`, `Root the tree at ${start} and work out subtree sizes from the bottom up.`), { node: start });
        for (const u of order.reverse()) {
            const p = parent.get(u), most = Math.max(heaviest.get(u), n - size.get(u)), isCentroid = most * 2 <= n;
            rec.note(u, size.get(u));
            rec.node(u, isCentroid ? 'path' : 'done');
            if (isCentroid) centroids.push(u);
            rec.step(isCentroid
                ? t(`size[${u}] = ${size.get(u)}。拿掉 ${u} 後最大的一塊有 ${most} 個節點，不超過 ${n} 的一半：是重心。`, `size[${u}] = ${size.get(u)}. Without ${u} the largest part has ${most} nodes, at most half of ${n}: a centroid.`)
                : t(`size[${u}] = ${size.get(u)}。拿掉 ${u} 後最大的一塊有 ${most} 個節點。`, `size[${u}] = ${size.get(u)}. Without ${u} the largest part has ${most} nodes.`), isCentroid ? {} : { node: u });
            if (p === null) continue;
            size.set(p, size.get(p) + size.get(u));
            heaviest.set(p, Math.max(heaviest.get(p), size.get(u)));
            rec.edge(via.get(u), 'edge');
        }
        rec.step(t(`完成：重心是 ${centroids.join(' 和 ')}（橘色）。`, `Done: the centroid is ${centroids.join(' and ')} (orange).`));
        return { centroids };
    },

    lca(graph, rec) {
        const { nodes, start, end } = graph, root = nodes.includes(graph.root) ? graph.root : nodes[0];
        const { parent, via, depth } = hang(adjacency({ ...graph, directed: false }), root);
        const up = [parent];
        while (2 ** up.length < nodes.length) {
            const last = up.at(-1);
            up.push(new Map(nodes.map(id => [id, last.get(id) === null ? null : last.get(last.get(id))])));
        }
        for (const id of nodes) rec.note(id, depth.get(id));
        let a = start, b = end;
        const showBoth = () => { rec.node(a, 'current'); rec.node(b, 'current'); };
        const jump = (from, k) => {
            const to = up[k].get(from);
            rec.node(from, 'done');
            for (let id = from; id !== to; id = parent.get(id)) rec.edge(via.get(id), 'edge');
            return to;
        };
        const steps = k => k ? t(`2^${k} = ${2 ** k} 步`, `2^${k} = ${2 ** k} steps`) : t('1 步', '1 step');
        showBoth();
        rec.step(t(`以 ${root} 為根，節點旁寫深度。要找 ${start} 和 ${end} 的最近公共祖先。`, `Root the tree at ${root}; the depth is written beside each node. Look for the lowest common ancestor of ${start} and ${end}.`));
        for (let k = up.length - 1; k >= 0; k--) {
            const gap = depth.get(a) - depth.get(b);
            if (Math.abs(gap) < 2 ** k || !gap) continue;
            const from = gap > 0 ? a : b, to = jump(from, k);
            if (gap > 0) a = to; else b = to;
            showBoth();
            rec.step(t(`${from} 比較深，往上跳 ${steps(k).zh}到 ${to}。`, `${from} is deeper: jump up ${steps(k).en} to ${to}.`));
        }
        for (let k = up.length - 1; k >= 0 && a !== b; k--) {
            const nextA = up[k].get(a), nextB = up[k].get(b);
            if (nextA === nextB) {
                rec.step(t(`深度相同。一起跳 ${steps(k).zh}會${nextA === null ? '超過根' : `都到 ${nextA}`}，可能跳過頭，先不跳。`, `Same depth. Jumping ${steps(k).en} would ${nextA === null ? 'pass the root' : `bring both to ${nextA}`}, maybe too far: do not jump.`));
                continue;
            }
            const [fromA, fromB] = [a, b];
            a = jump(a, k); b = jump(b, k);
            showBoth();
            rec.step(t(`一起往上跳 ${steps(k).zh}：${fromA} 到 ${a}，${fromB} 到 ${b}，還是不同。`, `Jump up ${steps(k).en} together: ${fromA} to ${a}, ${fromB} to ${b}, still different.`));
        }
        if (a !== b) { a = jump(a, 0); b = jump(b, 0); }
        rec.node(a, 'path');
        const length = depth.get(start) + depth.get(end) - 2 * depth.get(a);
        rec.step(t(`LCA(${start}, ${end}) = ${a}（橘色），兩點相距 ${length} 條邊。`, `LCA(${start}, ${end}) = ${a} (orange); the two are ${length} edges apart.`));
        return { lca: a, length };
    },

    segquery(graph, rec) {
        const { ranges, op, start, end } = graph, l = Math.min(start, end), r = Math.max(start, end), taken = [];
        const children = new Map([...ranges.keys()].map(id => [id, []])), below = new Set();
        graph.edges.forEach(({ u, v }, index) => { children.get(u).push({ to: v, index }); below.add(v); });
        for (const list of children.values()) list.sort((a, b) => ranges.get(a.to).l - ranges.get(b.to).l);
        const result = () => combineValues(op, taken), show = () => rec.show('已取的值', 'Values taken', taken);
        let visited = 0;
        const visit = (u, edge) => {
            const { l: a, r: b, value } = ranges.get(u), name = `[${a},${b}]`;
            visited++;
            if (b < l || a > r) {
                rec.node(u, 'no');
                rec.step(t(`${name} 和 [${l},${r}] 沒有重疊，不用看下去。`, `${name} and [${l},${r}] do not overlap: stop here.`), { edge });
            } else if (l <= a && b <= r) {
                taken.push(value); show();
                rec.node(u, 'done');
                rec.step(t(`${name} 完全在範圍內，直接用 ${value}。目前結果 ${result()}。`, `${name} lies inside: use its value ${value}. Result so far ${result()}.`), { edge });
            } else {
                rec.node(u, 'open');
                rec.step(t(`${name} 只有一部分在 [${l},${r}] 裡，往下看兩個子節點。`, `Only a part of ${name} is in [${l},${r}]: look at both children.`), { edge });
                for (const { to, index } of children.get(u)) { rec.edge(index, 'edge'); visit(to, index); }
            }
        };
        show();
        visit(graph.nodes.find(id => !below.has(id)), -1);
        const name = OPERATION_NAMES[op];
        rec.step(t(`完成：[${l},${r}] 的${name.zh}是 ${result()}，看了 ${visited} 個節點，用到綠色的 ${taken.length} 個。`, `Done: ${name.en} of [${l},${r}] is ${result()}. Visited ${visited} nodes and used the ${taken.length} green ones.`));
        return { result: result() };
    }
};
