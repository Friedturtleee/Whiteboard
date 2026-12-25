/** Two-colouring and maximum flow, as steps (see Algorithms.js). Pure. */
import { MAX_UPDATE_STEPS, add, adjacency, readWeights, t } from './AlgorithmSteps.js';

const SIDES = [{ state: 'group0', zh: '藍色', en: 'blue' }, { state: 'group2', zh: '橘色', en: 'orange' }];

export const FLOW_RUN = {
    bipartite(graph, rec) {
        const next = adjacency(graph), { nodes } = graph, side = new Map(), above = new Map(), queue = [];
        const paint = (id, color, from) => { side.set(id, color); above.set(id, from); queue.push(id); rec.node(id, SIDES[color].state); };
        const showQueue = () => rec.show('佇列', 'Queue', queue);
        /** The cycle that the edge u–v closes, as edge indices. */
        const cycle = (u, v, index) => {
            const steps = id => { const list = [id]; while (above.get(list.at(-1))) list.push(above.get(list.at(-1)).id); return list; };
            const ups = steps(u), others = new Set(steps(v)), meet = ups.find(id => others.has(id)), edges = [index];
            for (let id of [u, v]) while (id !== meet) { edges.push(above.get(id).index); id = above.get(id).id; }
            return edges;
        };
        for (const root of nodes) {
            if (side.has(root)) continue;
            paint(root, 0, null); showQueue();
            rec.step(t(`${root} 還沒塗色，塗成藍色。`, `${root} has no colour yet: paint it blue.`));
            while (queue.length) {
                const u = queue.shift(), color = side.get(u);
                showQueue();
                for (const { to, index } of next.get(u)) {
                    if (!side.has(to)) {
                        paint(to, 1 - color, { id: u, index }); showQueue();
                        rec.step(t(`${to} 和 ${u} 相鄰，塗成${SIDES[1 - color].zh}。`, `${to} is next to ${u}: paint it ${SIDES[1 - color].en}.`), { edge: index });
                        rec.edge(index, 'edge');
                    } else if (side.get(to) === color) {
                        const odd = cycle(u, to, index);
                        for (const edge of odd) rec.edge(edge, 'no');
                        rec.list = null;
                        rec.step(t(`${u} 和 ${to} 相鄰卻同色：紅色是長度 ${odd.length} 的奇環，不是二分圖。`, `${u} and ${to} are neighbours of the same colour: the red cycle has odd length ${odd.length}, so the graph is not bipartite.`));
                        return { isBipartite: false, cycle: odd };
                    }
                }
            }
        }
        rec.list = null;
        const blue = nodes.filter(id => !side.get(id)).length;
        rec.step(t(`完成：是二分圖，藍色 ${blue} 個、橘色 ${nodes.length - blue} 個。`, `Done: the graph is bipartite, ${blue} blue and ${nodes.length - blue} orange.`));
        return { isBipartite: true };
    },

    maxflow(graph, rec) {
        const { nodes, edges, directed, start: s, end: e } = graph, { weights, zero } = readWeights(edges);
        const negative = edges[weights.findIndex(weight => weight < 0)];
        if (negative) return { error: t(`邊 ${negative.u}–${negative.v} 的容量是負的。`, `Edge ${negative.u}–${negative.v} has a negative capacity.`) };
        if (s === e) return { error: t('源點和匯點不能是同一個節點。', 'Source and sink must be two different nodes.') };
        // Arc 2i runs along edge i and arc 2i+1 against it; `left` is what each can still carry.
        const left = [], out = new Map(nodes.map(id => [id, []]));
        edges.forEach(({ u, v }, index) => {
            left.push(weights[index], directed ? zero : weights[index]);
            if (u !== v) { out.get(u).push({ to: v, arc: 2 * index }); out.get(v).push({ to: u, arc: 2 * index + 1 }); }
        });
        const flowOf = index => { const flow = add(weights[index], -left[2 * index]); return flow < 0 ? -flow : flow; };
        const write = () => {
            rec.edgeTexts = new Map(edges.map(({ u, v }, index) => [index, `${u === v ? 0 : flowOf(index)}/${weights[index]}`]));
            edges.forEach((_, index) => rec.edge(index, rec.edgeTexts.get(index).startsWith('0/') ? null : 'edge'));
        };
        /** Breadth first through what is left → Map(node → { from, arc }). */
        const search = () => {
            const found = new Map([[s, null]]);
            for (const [u] of found) for (const { to, arc } of out.get(u)) if (!found.has(to) && left[arc] > 0) found.set(to, { from: u, arc });
            return found;
        };
        const ends = () => { rec.node(s, 'current'); rec.node(e, 'current'); };
        let total = zero, rounds = 0, found;
        write(); ends();
        rec.step(t(`邊上寫「流量/容量」，沒寫權重的邊容量是 1。從 ${s} 流到 ${e}。`, `Each edge shows flow/capacity; an edge without a weight has capacity 1. Send flow from ${s} to ${e}.`));
        while ((found = search()).has(e)) {
            const path = [e], arcs = [];
            for (let at = found.get(e); at; at = found.get(at.from)) { path.unshift(at.from); arcs.unshift(at.arc); }
            const amount = arcs.reduce((least, arc) => left[arc] < least ? left[arc] : least, left[arcs[0]]);
            const back = arcs.filter(arc => directed && arc % 2).length;
            const isShown = ++rounds * 2 < MAX_UPDATE_STEPS;
            if (isShown) {
                for (const id of path.slice(1, -1)) rec.node(id, 'open');
                for (const arc of arcs) rec.edge(arc >> 1, 'look');
                rec.step(t(`最短的增廣路 ${path.join(' → ')}，最多還能流 ${amount}${back ? `；其中 ${back} 條是退回已經流過的量` : ''}。`,
                    `Shortest augmenting path ${path.join(' → ')}: room for ${amount}${back ? `; ${back} of its edges give flow back` : ''}.`));
                for (const id of path.slice(1, -1)) rec.node(id, null);
            }
            for (const arc of arcs) { left[arc] = add(left[arc], -amount); left[arc ^ 1] = add(left[arc ^ 1], amount); }
            total = add(total, amount);
            if (!isShown) continue;
            write();
            rec.step(t(`沿著這條路多流 ${amount}，總流量 ${total}。`, `Send ${amount} along it; total flow ${total}.`));
        }
        write();
        const cut = edges.map((_, index) => index).filter(index => {
            const { u, v } = edges[index];
            return weights[index] > 0 && (found.has(u) && !found.has(v) || !directed && found.has(v) && !found.has(u));
        });
        for (const id of nodes) rec.node(id, found.has(id) ? 'open' : null);
        for (const index of cut) rec.edge(index, 'no');
        rec.step(t(`沒有增廣路了：最大流是 ${total}。藍色是 ${s} 還走得到的點，紅色邊是最小割，容量和也是 ${total}。`,
            `No augmenting path is left: the maximum flow is ${total}. ${s} still reaches the blue nodes; the red edges are the minimum cut, with the same capacity ${total}.`));
        return { flow: String(total), cut };
    }
};
