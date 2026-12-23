/**
 * Graph algorithms as a list of steps to look at one by one (js/ui/AlgorithmPlayer.js draws them).
 * Pure: no DOM and no canvas.
 *
 *   runAlgorithm('bfs', { nodes: ['1', '2'], edges: [{ u: '1', v: '2', w: 5 }], directed: false, start: '1' })
 *     → { steps: [{ text: { zh, en }, nodes: Map(id → { state, note }), edges: Map(index → state), list }] }
 *     → { error: { zh, en } }
 *
 * States: 'current' (being processed), 'open' (waiting in the queue / stack), 'done', 'edge' (part of the
 * answer), 'look' (being examined), 'no' (rejected). `list` is the data structure to show: { zh, en, items }.
 * Neighbours are visited in the order of `nodes`, so the result does not depend on the order of the edges.
 */
export const MAX_ALGORITHM_NODES = 300;
export const MAX_ALGORITHM_EDGES = 2000;
/** Every step holds a whole picture. Bellman-Ford can need nodes × edges of them, all others stay below this. */
const MAX_UPDATE_STEPS = 2000;

export const ALGORITHMS = [
    { id: 'bfs', zh: 'BFS 廣度優先', en: 'BFS', needsStart: true },
    { id: 'dfs', zh: 'DFS 深度優先', en: 'DFS', needsStart: true },
    { id: 'dijkstra', zh: 'Dijkstra 最短路', en: 'Dijkstra', needsStart: true },
    { id: 'bellman', zh: 'Bellman-Ford 最短路', en: 'Bellman–Ford', needsStart: true },
    { id: 'kruskal', zh: 'Kruskal 最小生成樹', en: 'Kruskal MST', undirected: true },
    { id: 'topo', zh: '拓撲排序', en: 'Topological sort', directed: true },
    { id: 'bridges', zh: '橋與割點', en: 'Bridges & cut vertices', undirected: true },
    { id: 'scc', zh: '強連通分量', en: 'Strongly connected', directed: true }
];

const t = (zh, en) => ({ zh, en });

class Recorder {
    constructor(graph) {
        this.graph = graph;
        this.steps = [];
        this.nodeState = new Map();
        this.notes = new Map();
        this.edgeState = new Map();
        this.list = null;
    }

    node(id, state) { if (state) this.nodeState.set(id, state); else this.nodeState.delete(id); }
    note(id, text) { this.notes.set(id, String(text)); }
    edge(index, state) { if (state) this.edgeState.set(index, state); else this.edgeState.delete(index); }
    show(zh, en, items) { this.list = { zh, en, items: [...items] }; }

    /** Freeze the current picture. `edge` / `node` are highlighted in this step only. */
    step(text, { edge = -1, node = null } = {}) {
        const nodes = new Map();
        for (const id of this.graph.nodes) {
            const state = id === node ? 'current' : this.nodeState.get(id), note = this.notes.get(id);
            if (state || note !== undefined) nodes.set(id, { state, note });
        }
        const edges = new Map(this.edgeState);
        if (edge >= 0) edges.set(edge, 'look');
        this.steps.push({ text, nodes, edges, list: this.list });
    }
}

function adjacency({ nodes, edges, directed }) {
    const order = new Map(nodes.map((id, index) => [id, index]));
    const out = new Map(nodes.map(id => [id, []]));
    edges.forEach(({ u, v }, index) => {
        out.get(u)?.push({ to: v, index });
        if (!directed && u !== v) out.get(v)?.push({ to: u, index });
    });
    for (const list of out.values()) list.sort((a, b) => order.get(a.to) - order.get(b.to) || a.index - b.index);
    return out;
}

const WHOLE_NUMBER = /^[+-]?\d+$/;
const weightText = edge => String(edge.w ?? '') || '1';
const badWeight = edges => edges.find(edge => !Number.isFinite(Number(weightText(edge))));
/** The weights as numbers – BigInt when all are whole, so that sums stay exact – and the zero to start from. */
function readWeights(edges) {
    const texts = edges.map(weightText);
    return texts.every(text => WHOLE_NUMBER.test(text)) ? { weights: texts.map(text => BigInt(text)), zero: 0n } : { weights: texts.map(Number), zero: 0 };
}
const add = (a, b) => typeof a === 'bigint' ? a + b : Number((a + b).toPrecision(15));
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const INF = '∞';

const RUN = {
    bfs(graph, rec) {
        const next = adjacency(graph), { start } = graph;
        const dist = new Map([[start, 0]]), queue = [start];
        const showQueue = () => rec.show('佇列', 'Queue', queue);
        rec.node(start, 'open'); rec.note(start, 0); showQueue();
        rec.step(t(`從 ${start} 開始，放進佇列，距離 0。`, `Start at ${start}: put it in the queue, distance 0.`));
        while (queue.length) {
            const u = queue.shift();
            showQueue();
            rec.node(u, 'current');
            rec.step(t(`取出佇列最前面的 ${u}。`, `Take ${u} from the front of the queue.`));
            for (const { to, index } of next.get(u)) {
                if (dist.has(to)) continue;
                dist.set(to, dist.get(u) + 1);
                queue.push(to);
                rec.node(to, 'open'); rec.note(to, dist.get(to)); showQueue();
                rec.step(t(`${to} 還沒走過，距離 ${dist.get(to)}，放進佇列。`, `${to} is new: distance ${dist.get(to)}, add it to the queue.`), { edge: index });
                rec.edge(index, 'edge');
            }
            rec.node(u, 'done');
        }
        return finishReach(graph, rec, dist.size);
    },

    dfs(graph, rec) {
        const next = adjacency(graph), { start } = graph;
        const entered = new Map(), stack = [];
        let clock = 0;
        const showStack = () => rec.show('遞迴堆疊', 'Call stack', stack.map(frame => frame.id));
        const enter = (id, index) => {
            entered.set(id, ++clock);
            stack.push({ id, at: 0, index });
            rec.node(id, 'open'); rec.note(id, clock); showStack();
        };
        enter(start, -1);
        rec.step(t(`從 ${start} 開始，進入時間 1。`, `Start at ${start}, entry time 1.`), { node: start });
        while (stack.length) {
            const frame = stack.at(-1), link = next.get(frame.id)[frame.at++];
            if (!link) {
                stack.pop();
                rec.node(frame.id, 'done'); rec.note(frame.id, `${entered.get(frame.id)}/${++clock}`); showStack();
                const back = stack.at(-1)?.id;
                rec.step(back === undefined
                    ? t(`${frame.id} 的鄰居都走完了，離開時間 ${clock}。`, `${frame.id} is finished, exit time ${clock}.`)
                    : t(`${frame.id} 沒有新的鄰居，離開時間 ${clock}，退回 ${back}。`, `${frame.id} has no new neighbours: exit time ${clock}, back to ${back}.`),
                { node: back });
                continue;
            }
            if (entered.has(link.to)) continue;
            enter(link.to, link.index);
            rec.step(t(`從 ${frame.id} 走到 ${link.to}，進入時間 ${clock}。`, `Go from ${frame.id} to ${link.to}, entry time ${clock}.`), { edge: link.index, node: link.to });
            rec.edge(link.index, 'edge');
        }
        return finishReach(graph, rec, entered.size);
    },

    dijkstra(graph, rec) {
        const { weights, zero } = readWeights(graph.edges);
        const negative = graph.edges[weights.findIndex(weight => weight < 0)];
        if (negative) return { error: t(`邊 ${negative.u}–${negative.v} 的權重是負的，Dijkstra 不適用，請改用 Bellman-Ford。`, `Edge ${negative.u}–${negative.v} has a negative weight; use Bellman–Ford instead of Dijkstra.`) };
        const next = adjacency(graph), { start, nodes } = graph;
        const dist = new Map(nodes.map(id => [id, Infinity])), via = new Map(), done = new Set();
        const order = new Map(nodes.map((id, index) => [id, index]));
        const waiting = () => nodes.filter(id => !done.has(id) && dist.get(id) < Infinity)
            .sort((a, b) => compare(dist.get(a), dist.get(b)) || order.get(a) - order.get(b));
        const showHeap = () => rec.show('優先佇列', 'Priority queue', waiting().map(id => `${id} (${dist.get(id)})`));
        dist.set(start, zero);
        for (const id of nodes) rec.note(id, id === start ? 0 : INF);
        rec.node(start, 'open'); showHeap();
        rec.step(t(`dist[${start}] = 0，其他都是 ∞。`, `dist[${start}] = 0, everything else is ∞.`));
        for (let u; (u = waiting()[0]) !== undefined;) {
            done.add(u);
            rec.node(u, 'current'); showHeap();
            rec.step(t(`取出距離最小的 ${u}，dist = ${dist.get(u)} 已確定。`, `Take ${u}, the closest one: dist = ${dist.get(u)} is final.`));
            for (const { to, index } of next.get(u)) {
                if (done.has(to)) continue;
                const candidate = add(dist.get(u), weights[index]), old = dist.get(to);
                if (candidate >= old) {
                    rec.step(t(`經過 ${u} 到 ${to} 是 ${candidate}，沒有比 ${old} 短。`, `Reaching ${to} through ${u} costs ${candidate}, not better than ${old}.`), { edge: index });
                    continue;
                }
                dist.set(to, candidate);
                if (via.has(to)) rec.edge(via.get(to), null);
                via.set(to, index);
                rec.node(to, 'open'); rec.note(to, candidate); showHeap();
                rec.step(t(`dist[${to}] 更新：${old === Infinity ? INF : old} → ${candidate}。`, `dist[${to}] improves: ${old === Infinity ? INF : old} → ${candidate}.`), { edge: index });
                rec.edge(index, 'edge');
            }
            rec.node(u, 'done');
        }
        return finishReach(graph, rec, done.size);
    },

    bellman(graph, rec) {
        const { start, nodes, edges, directed } = graph, { weights, zero } = readWeights(edges);
        const arcs = edges.flatMap((edge, index) => directed || edge.u === edge.v
            ? [{ from: edge.u, to: edge.v, index }]
            : [{ from: edge.u, to: edge.v, index }, { from: edge.v, to: edge.u, index }]);
        const dist = new Map(nodes.map(id => [id, Infinity])), via = new Map();
        dist.set(start, zero);
        let updates = 0;
        for (const id of nodes) rec.note(id, id === start ? 0 : INF);
        rec.node(start, 'done');
        rec.step(t(`dist[${start}] = 0，其他都是 ∞。最多做 ${nodes.length - 1} 輪。`, `dist[${start}] = 0, everything else is ∞. At most ${nodes.length - 1} rounds.`));
        for (let turn = 1; turn <= nodes.length; turn++) {
            let changed = 0;
            for (const { from, to, index } of arcs) {
                if (dist.get(from) === Infinity) continue;
                const candidate = add(dist.get(from), weights[index]), old = dist.get(to);
                if (candidate >= old) continue;
                if (turn === nodes.length) {
                    rec.node(to, 'no'); rec.edge(index, 'no');
                    rec.step(t(`第 ${turn} 輪 dist[${to}] 還能更小：有負環，最短路不存在。`, `Round ${turn} still improves dist[${to}]: there is a negative cycle, so no shortest path exists.`));
                    return {};
                }
                changed++;
                dist.set(to, candidate);
                if (via.has(to)) rec.edge(via.get(to), null);
                via.set(to, index);
                rec.node(to, 'done'); rec.note(to, candidate);
                updates++;
                if (updates <= MAX_UPDATE_STEPS) rec.step(t(`第 ${turn} 輪：dist[${to}] ${old === Infinity ? INF : old} → ${candidate}（經過 ${from}）。`, `Round ${turn}: dist[${to}] ${old === Infinity ? INF : old} → ${candidate} (through ${from}).`), { edge: index, node: to });
                else if (updates === MAX_UPDATE_STEPS + 1) rec.step(t('更新太多，後面的不再逐一顯示，下一步就是結果。', 'Too many updates to show one by one: the next step is the result.'));
                if (to !== start) rec.edge(index, 'edge');
            }
            if (!changed) {
                rec.step(t(`第 ${turn} 輪沒有任何更新，結束。`, `Round ${turn} changes nothing: finished.`));
                break;
            }
        }
        return {};
    },

    kruskal(graph, rec) {
        const { nodes, edges } = graph, { weights, zero } = readWeights(edges);
        const parent = new Map(nodes.map(id => [id, id]));
        const find = id => { while (parent.get(id) !== id) { parent.set(id, parent.get(parent.get(id))); id = parent.get(id); } return id; };
        const order = edges.map((edge, index) => index).filter(index => edges[index].u !== edges[index].v)
            .sort((a, b) => compare(weights[a], weights[b]) || a - b);
        const name = index => `${edges[index].u}–${edges[index].v} (${weights[index]})`;
        const showRest = at => rec.show('剩下的邊（由小到大）', 'Edges left, lightest first', order.slice(at).map(name));
        let total = zero, taken = 0;
        showRest(0);
        rec.step(t('把所有邊依權重由小到大排序。', 'Sort all edges by weight.'));
        for (let at = 0; at < order.length && taken < nodes.length - 1; at++) {
            const index = order[at], { u, v } = edges[index];
            showRest(at + 1);
            if (find(u) === find(v)) {
                rec.step(t(`${name(index)}：${u} 和 ${v} 已經連通，加了會成環，跳過。`, `${name(index)}: ${u} and ${v} are already connected, it would close a cycle. Skip.`), { edge: index });
                rec.edge(index, 'no');
                continue;
            }
            parent.set(find(u), find(v));
            total = add(total, weights[index]);
            taken++;
            rec.node(u, 'done'); rec.node(v, 'done');
            rec.step(t(`選 ${name(index)}，目前總和 ${total}。`, `Take ${name(index)}; total so far ${total}.`), { edge: index });
            rec.edge(index, 'edge');
        }
        rec.list = null;
        const parts = new Set(nodes.map(find)).size;
        rec.step(parts === 1
            ? t(`完成：最小生成樹的總權重是 ${total}。`, `Done: the minimum spanning tree weighs ${total}.`)
            : t(`完成：圖不連通，最小生成森林有 ${parts} 棵樹，總權重 ${total}。`, `Done: the graph is not connected. The minimum spanning forest has ${parts} trees and weighs ${total}.`));
        return {};
    },

    topo(graph, rec) {
        const next = adjacency(graph), { nodes, edges } = graph;
        const indegree = new Map(nodes.map(id => [id, 0]));
        for (const { v } of edges) indegree.set(v, indegree.get(v) + 1);
        const queue = nodes.filter(id => !indegree.get(id)), order = [];
        for (const id of nodes) rec.note(id, indegree.get(id));
        for (const id of queue) rec.node(id, 'open');
        const show = () => rec.show('佇列', 'Queue', queue);
        show();
        rec.step(t('算出每個節點的入度，入度 0 的放進佇列。', 'Count incoming edges; nodes with none go into the queue.'));
        while (queue.length) {
            const u = queue.shift();
            order.push(u);
            rec.node(u, 'current'); show();
            rec.step(t(`取出 ${u}，目前順序：${order.join(' ')}`, `Take ${u}. Order so far: ${order.join(' ')}`));
            for (const { to, index } of next.get(u)) {
                indegree.set(to, indegree.get(to) - 1);
                rec.note(to, indegree.get(to));
                const ready = !indegree.get(to);
                if (ready) { queue.push(to); rec.node(to, 'open'); show(); }
                rec.step(ready
                    ? t(`拿掉 ${u}→${to}，${to} 的入度變成 0，放進佇列。`, `Remove ${u}→${to}: ${to} has no incoming edges left, add it to the queue.`)
                    : t(`拿掉 ${u}→${to}，${to} 的入度變成 ${indegree.get(to)}。`, `Remove ${u}→${to}: ${to} still has ${indegree.get(to)}.`), { edge: index });
                rec.edge(index, 'edge');
            }
            rec.node(u, 'done'); rec.note(u, `#${order.length}`);
        }
        rec.list = { zh: '拓撲順序', en: 'Order', items: order };
        if (order.length < nodes.length) {
            for (const id of nodes) if (indegree.get(id)) rec.node(id, 'no');
            rec.step(t(`還有 ${nodes.length - order.length} 個節點的入度不是 0：圖裡有環，沒有拓撲順序。`, `${nodes.length - order.length} nodes still have incoming edges: there is a cycle, so no topological order exists.`));
        } else rec.step(t(`完成：${order.join(' ')}`, `Done: ${order.join(' ')}`));
        return {};
    },

    bridges(graph, rec) {
        const next = adjacency(graph), { nodes, edges } = graph;
        const dfn = new Map(), low = new Map(), cuts = new Set(), bridges = [];
        let clock = 0;
        const note = id => rec.note(id, `${dfn.get(id)}/${low.get(id)}`);
        rec.step(t('做 DFS，節點旁寫 dfn/low：low 是不走父邊時最早能回到的時間。', 'Run a DFS and write dfn/low: low is the earliest time reachable without the parent edge.'));
        for (const root of nodes) {
            if (dfn.has(root)) continue;
            const stack = [{ id: root, by: -1, at: 0, children: 0 }];
            dfn.set(root, ++clock); low.set(root, clock);
            rec.node(root, 'open'); note(root);
            rec.step(t(`從 ${root} 開始，dfn = low = ${clock}。`, `Start at ${root}: dfn = low = ${clock}.`), { node: root });
            while (stack.length) {
                const frame = stack.at(-1), { id: u } = frame, link = next.get(u)[frame.at++];
                if (link) {
                    if (link.index === frame.by || link.to === u) continue;
                    if (!dfn.has(link.to)) {
                        dfn.set(link.to, ++clock); low.set(link.to, clock);
                        rec.node(link.to, 'open'); note(link.to);
                        rec.step(t(`走到 ${link.to}，dfn = low = ${clock}。`, `Go to ${link.to}: dfn = low = ${clock}.`), { edge: link.index, node: link.to });
                        rec.edge(link.index, 'edge');
                        frame.children++;
                        stack.push({ id: link.to, by: link.index, at: 0, children: 0 });
                    } else if (dfn.get(link.to) < low.get(u)) {
                        low.set(u, dfn.get(link.to));
                        note(u);
                        rec.step(t(`${u} 有邊回到 ${link.to}，low[${u}] = ${low.get(u)}。`, `${u} has an edge back to ${link.to}: low[${u}] = ${low.get(u)}.`), { edge: link.index, node: u });
                    }
                    continue;
                }
                stack.pop();
                rec.node(u, cuts.has(u) ? 'no' : 'done');
                const above = stack.at(-1);
                if (!above) {
                    if (frame.children > 1) {
                        cuts.add(u); rec.node(u, 'no');
                        rec.step(t(`根 ${u} 有 ${frame.children} 棵子樹，是割點。`, `The root ${u} has ${frame.children} subtrees: it is a cut vertex.`), {});
                    }
                    continue;
                }
                const p = above.id;
                if (low.get(u) < low.get(p)) { low.set(p, low.get(u)); note(p); }
                const isBridge = low.get(u) > dfn.get(p), isCut = above.by !== -1 && low.get(u) >= dfn.get(p);
                if (isBridge) { bridges.push(frame.by); rec.edge(frame.by, 'no'); }
                if (isCut) { cuts.add(p); rec.node(p, 'no'); }
                rec.step(isBridge
                    ? t(`low[${u}] > dfn[${p}]：${p}–${u} 是橋${isCut ? `，${p} 是割點` : ''}。`, `low[${u}] > dfn[${p}]: ${p}–${u} is a bridge${isCut ? ` and ${p} a cut vertex` : ''}.`)
                    : isCut ? t(`low[${u}] ≥ dfn[${p}]：${p} 是割點。`, `low[${u}] ≥ dfn[${p}]: ${p} is a cut vertex.`)
                        : t(`${u} 完成，退回 ${p}，low[${p}] = ${low.get(p)}。`, `${u} is finished, back to ${p}: low[${p}] = ${low.get(p)}.`),
                isCut ? {} : { node: p });
            }
        }
        const cutList = nodes.filter(id => cuts.has(id));
        rec.step(t(`完成：${bridges.length} 條橋，${cutList.length} 個割點${cutList.length ? `（${cutList.join(' ')}）` : ''}，都標成紅色。`,
            `Done: ${bridges.length} bridges and ${cutList.length} cut vertices${cutList.length ? ` (${cutList.join(' ')})` : ''}, shown in red.`));
        return { bridges: bridges.map(index => [edges[index].u, edges[index].v]), cuts: cutList };
    },

    scc(graph, rec) {
        const next = adjacency(graph), { nodes } = graph;
        const dfn = new Map(), low = new Map(), onStack = new Set(), kept = [], group = new Map(), groups = [];
        let clock = 0;
        const note = id => rec.note(id, `${dfn.get(id)}/${low.get(id)}`);
        const show = () => rec.show('堆疊', 'Stack', kept);
        const enter = (stack, id, index) => {
            dfn.set(id, ++clock); low.set(id, clock); kept.push(id); onStack.add(id);
            rec.node(id, 'open'); note(id); show();
            rec.step(t(`走到 ${id}，dfn = low = ${clock}，放進堆疊。`, `Go to ${id}: dfn = low = ${clock}, push it.`), { edge: index, node: id });
            stack.push({ id, at: 0 });
        };
        for (const root of nodes) {
            if (dfn.has(root)) continue;
            const stack = [];
            enter(stack, root, -1);
            while (stack.length) {
                const frame = stack.at(-1), { id: u } = frame, link = next.get(u)[frame.at++];
                if (link) {
                    if (!dfn.has(link.to)) enter(stack, link.to, link.index);
                    else if (onStack.has(link.to) && dfn.get(link.to) < low.get(u)) {
                        low.set(u, dfn.get(link.to)); note(u);
                        rec.step(t(`${u} 能回到堆疊裡的 ${link.to}，low[${u}] = ${low.get(u)}。`, `${u} reaches ${link.to} on the stack: low[${u}] = ${low.get(u)}.`), { edge: link.index, node: u });
                    }
                    continue;
                }
                stack.pop();
                if (low.get(u) === dfn.get(u)) {
                    const members = kept.splice(kept.indexOf(u));
                    groups.push(members);
                    for (const id of members) { onStack.delete(id); group.set(id, groups.length); rec.node(id, `group${(groups.length - 1) % 6}`); rec.note(id, `#${groups.length}`); }
                    show();
                    rec.step(t(`low[${u}] = dfn[${u}]：彈出第 ${groups.length} 個分量 { ${members.join(' ')} }。`, `low[${u}] = dfn[${u}]: pop component ${groups.length} { ${members.join(' ')} }.`));
                }
                const p = stack.at(-1)?.id;
                if (p !== undefined && onStack.has(u) && low.get(u) < low.get(p)) {
                    low.set(p, low.get(u)); note(p);
                    rec.step(t(`退回 ${p}，low[${p}] = ${low.get(p)}。`, `Back to ${p}: low[${p}] = ${low.get(p)}.`), { node: p });
                }
            }
        }
        rec.list = null;
        rec.step(t(`完成：共 ${groups.length} 個強連通分量，同色為同一個。`, `Done: ${groups.length} strongly connected components, one colour each.`));
        return { groups };
    }
};

function finishReach(graph, rec, reached) {
    rec.list = null;
    const missing = graph.nodes.length - reached;
    rec.step(missing
        ? t(`完成：走到 ${reached} 個節點，還有 ${missing} 個從 ${graph.start} 到不了。`, `Done: reached ${reached} nodes; ${missing} cannot be reached from ${graph.start}.`)
        : t(`完成：${reached} 個節點都走過了。`, `Done: all ${reached} nodes were reached.`));
    return {};
}

/** Why `algorithm` cannot run on this graph, or null. */
export function algorithmProblem(algorithm, { nodes, edges, directed }) {
    if (!nodes.length) return t('圖是空的。', 'The graph is empty.');
    if (nodes.length > MAX_ALGORITHM_NODES || edges.length > MAX_ALGORITHM_EDGES) {
        return t(`圖太大：逐步示範最多 ${MAX_ALGORITHM_NODES} 個節點、${MAX_ALGORITHM_EDGES} 條邊。`, `The graph is too large to step through: at most ${MAX_ALGORITHM_NODES} nodes and ${MAX_ALGORITHM_EDGES} edges.`);
    }
    if (algorithm.directed && !directed) return t('這個演算法需要有向圖。', 'This algorithm needs a directed graph.');
    if (algorithm.undirected && directed) return t('這個演算法需要無向圖。', 'This algorithm needs an undirected graph.');
    if (['dijkstra', 'bellman', 'kruskal'].includes(algorithm.id)) {
        const edge = badWeight(edges);
        if (edge) return t(`邊 ${edge.u}–${edge.v} 的權重「${edge.w}」不是數字。`, `The weight "${edge.w}" of edge ${edge.u}–${edge.v} is not a number.`);
    }
    return null;
}

export function runAlgorithm(id, graph) {
    const algorithm = ALGORITHMS.find(item => item.id === id);
    if (!algorithm) return { error: t('沒有這個演算法。', 'Unknown algorithm.') };
    const problem = algorithmProblem(algorithm, graph);
    if (problem) return { error: problem };
    if (algorithm.needsStart && !graph.nodes.includes(graph.start)) return { error: t('請選擇起點。', 'Choose a start node.') };
    const rec = new Recorder(graph);
    const result = RUN[id](graph, rec);
    return result.error ? { error: result.error } : { ...result, steps: rec.steps };
}
