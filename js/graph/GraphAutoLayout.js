/**
 * GraphAutoLayout — structure-aware, deterministic initial layout for graphs.
 *
 * Every connected component is classified and drawn with the layout that
 * reads best for its shape:
 *   - paths            → a straight line, or a serpentine for long paths
 *   - cycles           → a circle in cycle order
 *   - trees            → a tidy layered (Reingold–Tilford style) drawing
 *   - directed DAGs    → layered (Sugiyama style) drawing
 *   - dense bipartite  → two rows with crossing-reduced order
 *   - small dense      → circle
 *   - everything else  → stress majorization (SMACOF) seeded by pivot MDS,
 *                        pendant leaves fanned into the free angular gap
 * Components are then packed side by side in shelves.
 *
 * The module works on plain index arrays so it has no DOM/model coupling.
 * Same input → same output (no randomness, stable tie-breaks).
 */

const TAU = Math.PI * 2;

/**
 * @param {number} count - number of nodes
 * @param {Uint32Array|number[]} firstIndexes - deduplicated undirected pairs (no self-loops)
 * @param {Uint32Array|number[]} secondIndexes
 * @param {Object} options
 *   edgeLength, minDistance, siblingSpacing, aspectRatio,
 *   arcs: Array<[from, to]> directed arcs (for DAG / arborescence detection)
 *   freeTrees: draw trees as an ordinary graph instead of top-down
 * @returns {{ xs: Float64Array, ys: Float64Array, kinds: string[] }}
 */
export function computeAutoLayout(count, firstIndexes, secondIndexes, options = {}) {
    const L = options.edgeLength || 84;
    const minDistance = options.minDistance || 48;
    const xs = new Float64Array(count);
    const ys = new Float64Array(count);
    if (!count) return { xs, ys, kinds: [] };

    // CSR adjacency (sorted neighbor lists keep traversal deterministic).
    const degree = new Uint32Array(count);
    for (let e = 0; e < firstIndexes.length; e++) {
        degree[firstIndexes[e]]++;
        degree[secondIndexes[e]]++;
    }
    const start = new Uint32Array(count + 1);
    for (let i = 0; i < count; i++) start[i + 1] = start[i] + degree[i];
    const adj = new Uint32Array(start[count]);
    const fill = start.slice(0, count);
    for (let e = 0; e < firstIndexes.length; e++) {
        const a = firstIndexes[e], b = secondIndexes[e];
        adj[fill[a]++] = b;
        adj[fill[b]++] = a;
    }
    for (let i = 0; i < count; i++) {
        const slice = adj.subarray(start[i], start[i + 1]);
        slice.sort();
    }
    const graph = { count, degree, start, adj };

    // Directed arcs, if any (used for DAG / rooted-tree detection).
    let outArcs = null, inDegree = null;
    if (options.arcs?.length) {
        outArcs = Array.from({ length: count }, () => []);
        inDegree = new Uint32Array(count);
        const seen = new Set();
        for (const [u, v] of options.arcs) {
            if (u === v) continue;
            const key = u * count + v;
            if (seen.has(key)) continue;
            seen.add(key);
            outArcs[u].push(v);
            inDegree[v]++;
        }
        for (const list of outArcs) list.sort((a, b) => a - b);
    }

    // Connected components, discovered in index order.
    const componentOf = new Int32Array(count).fill(-1);
    const components = [];
    for (let s = 0; s < count; s++) {
        if (componentOf[s] >= 0) continue;
        const members = [s];
        componentOf[s] = components.length;
        for (let head = 0; head < members.length; head++) {
            const v = members[head];
            for (let k = start[v]; k < start[v + 1]; k++) {
                const w = adj[k];
                if (componentOf[w] < 0) {
                    componentOf[w] = components.length;
                    members.push(w);
                }
            }
        }
        members.sort((a, b) => a - b);
        components.push(members);
    }

    const ctx = { graph, L, minDistance, outArcs, inDegree, options,
        siblingSpacing: options.siblingSpacing || Math.max(minDistance + 16, L * 0.76) };
    const placed = [];
    const kinds = [];
    for (const members of components) {
        const local = layoutComponent(members, ctx);
        kinds.push(local.kind);
        placed.push({ members, ...local, ...measure(local.xs, local.ys) });
    }
    packComponents(placed, xs, ys, L, options.aspectRatio || 4 / 3);
    return { xs, ys, kinds };
}

/**
 * Rooted, top-down drawing: every component hangs below its root (breadth-first, so it also gives a
 * readable layered view of a graph with cycles). `neighbors[v]` lists indices in child order;
 * `roots` are tried first, then the lowest free index. Returns positions and, per node, its children.
 */
export function computeRootedLayout(neighbors, roots, { spacing, levelGap, clearance, aspectRatio = 4 / 3 }) {
    const count = neighbors.length;
    const xs = new Float64Array(count), ys = new Float64Array(count);
    const localOf = new Int32Array(count).fill(-1);
    const childrenOf = Array.from({ length: count }, () => []);
    const placed = [], rootOrder = [];
    for (const root of [...roots, ...neighbors.keys()]) {
        if (localOf[root] >= 0) continue;
        rootOrder.push(root);
        const members = [root], children = [[]], depth = [0];
        localOf[root] = 0;
        for (let head = 0; head < members.length; head++) {
            for (const next of neighbors[members[head]]) {
                if (localOf[next] >= 0) continue;
                localOf[next] = members.length;
                children[head].push(members.length);
                childrenOf[members[head]].push(next);
                members.push(next);
                children.push([]);
                depth.push(depth[head] + 1);
            }
        }
        const order = members.map((_, index) => index);
        const localX = tidyTreeX(children, order, depth, spacing);
        const levels = treeLevelOffsets(children, order, localX, depth, levelGap, clearance);
        const localY = Float64Array.from(depth, level => levels[level]);
        placed.push({ members, xs: localX, ys: localY, ...measure(localX, localY) });
    }
    packComponents(placed, xs, ys, spacing * 1.2, aspectRatio, 0);
    return { xs, ys, childrenOf, rootOrder };
}

/* ───────────────────────── component dispatch ───────────────────────── */

function layoutComponent(members, ctx) {
    const n = members.length;
    const { graph } = ctx;
    const lx = new Float64Array(n), ly = new Float64Array(n);
    if (n === 1) return { xs: lx, ys: ly, kind: 'single' };

    // Local re-indexing: local index ↔ global index.
    const localOf = new Map();
    members.forEach((g, i) => localOf.set(g, i));
    const nbrs = new Array(n);
    let edgeCount = 0, maxDegree = 0;
    for (let i = 0; i < n; i++) {
        const g = members[i];
        const list = [];
        for (let k = graph.start[g]; k < graph.start[g + 1]; k++) list.push(localOf.get(graph.adj[k]));
        nbrs[i] = list;
        edgeCount += list.length;
        if (list.length > maxDegree) maxDegree = list.length;
    }
    edgeCount /= 2;
    const comp = { n, nbrs, members, localOf, edgeCount, maxDegree, lx, ly };

    if (edgeCount === n - 1) {
        if (maxDegree <= 2) return pathLayout(comp, ctx);
        const tree = ctx.options.freeTrees ? null : treeLayout(comp, ctx);
        if (tree) return tree;
        return stressLayout(comp, ctx);
    }
    if (edgeCount === n && maxDegree === 2) return cycleLayout(comp, ctx);

    const isDirected = ctx.outArcs && isComponentDirected(comp, ctx);
    if (isDirected && n <= 160) {
        const dag = dagLayout(comp, ctx);
        if (dag) return dag;
    }

    const possibleEdges = n * (n - 1) / 2;
    if (n <= 14 && edgeCount >= possibleEdges * 0.62) return denseCircleLayout(comp, ctx);

    if (n <= 40) {
        const sides = bipartition(comp);
        // Only clearly bipartite-dense inputs: sparse ones (even cycles,
        // grids, near-trees) read better with stress.
        if (sides && edgeCount >= 0.5 * sides[0].length * sides[1].length &&
            edgeCount >= n + 2 && Math.min(sides[0].length, sides[1].length) >= 3) {
            return twoLayerLayout(comp, ctx, sides);
        }
    }
    return stressLayout(comp, ctx);
}

function isComponentDirected(comp, ctx) {
    for (const g of comp.members) if (ctx.outArcs[g].length || ctx.inDegree[g]) return true;
    return false;
}

/* ───────────────────────── simple shapes ───────────────────────── */

function pathLayout(comp, ctx) {
    const { n, nbrs, lx, ly } = comp;
    const L = ctx.L;
    // Walk from the lower-indexed endpoint.
    let startNode = -1;
    for (let i = 0; i < n; i++) if (nbrs[i].length <= 1) { startNode = i; break; }
    const order = [startNode];
    let prev = -1, cur = startNode;
    while (order.length < n) {
        const next = nbrs[cur][0] !== prev ? nbrs[cur][0] : nbrs[cur][1];
        prev = cur; cur = next;
        order.push(cur);
    }
    if (n <= 10) {
        order.forEach((v, i) => { lx[v] = i * L; ly[v] = 0; });
        return { xs: lx, ys: ly, kind: 'path' };
    }
    // Serpentine: rows alternate direction so consecutive nodes stay adjacent.
    const columns = Math.max(6, Math.round(Math.sqrt(n * 2.2)));
    const rowGap = L * 0.9;
    order.forEach((v, i) => {
        const row = Math.floor(i / columns);
        const col = i % columns;
        lx[v] = (row % 2 === 0 ? col : columns - 1 - col) * L;
        ly[v] = row * rowGap;
    });
    return { xs: lx, ys: ly, kind: 'serpentine' };
}

function circlePositions(order, chord, lx, ly) {
    const n = order.length;
    const radius = chord / (2 * Math.sin(Math.PI / n));
    order.forEach((v, i) => {
        const angle = -Math.PI / 2 + i * TAU / n;
        lx[v] = Math.cos(angle) * radius;
        ly[v] = Math.sin(angle) * radius;
    });
}

function cycleLayout(comp, ctx) {
    const { n, nbrs, lx, ly } = comp;
    // Start at the lowest index and continue toward its lower neighbor.
    const order = [0];
    let prev = 0, cur = Math.min(nbrs[0][0], nbrs[0][1]);
    while (order.length < n) {
        order.push(cur);
        const next = nbrs[cur][0] !== prev ? nbrs[cur][0] : nbrs[cur][1];
        prev = cur; cur = next;
    }
    const chord = n <= 12 ? ctx.L : Math.max(ctx.minDistance + 14, ctx.L * 0.8);
    circlePositions(order, chord, lx, ly);
    return { xs: lx, ys: ly, kind: 'cycle' };
}

function denseCircleLayout(comp, ctx) {
    const { n, lx, ly, edgeCount } = comp;
    let order;
    if (edgeCount === n * (n - 1) / 2) {
        order = Array.from({ length: n }, (_, i) => i);
    } else {
        // Order around the circle by the angle a stress layout gives each
        // node: neighbors stay close on the rim, reducing chord crossings.
        stressCoordinates(comp, ctx, comp.lx, comp.ly);
        let cx = 0, cy = 0;
        for (let i = 0; i < n; i++) { cx += lx[i]; cy += ly[i]; }
        cx /= n; cy /= n;
        const angles = Array.from({ length: n }, (_, i) => Math.atan2(ly[i] - cy, lx[i] - cx));
        order = Array.from({ length: n }, (_, i) => i).sort((a, b) => angles[a] - angles[b] || a - b);
        // Rotate so the lowest index sits at the top.
        const at = order.indexOf(0);
        order = order.slice(at).concat(order.slice(0, at));
    }
    const chord = Math.max(ctx.L * (n <= 6 ? 1.1 : 0.95), ctx.minDistance + 16);
    circlePositions(order, chord, lx, ly);
    return { xs: lx, ys: ly, kind: 'circle' };
}

/* ───────────────────────── trees ───────────────────────── */

function bfsFrom(comp, root) {
    const { n, nbrs } = comp;
    const dist = new Int32Array(n).fill(-1);
    const parent = new Int32Array(n).fill(-1);
    const order = [root];
    dist[root] = 0;
    for (let head = 0; head < order.length; head++) {
        const v = order[head];
        for (const w of nbrs[v]) {
            if (dist[w] < 0) { dist[w] = dist[v] + 1; parent[w] = v; order.push(w); }
        }
    }
    return { dist, parent, order };
}

function treeCenter(comp) {
    const a = bfsFrom(comp, 0);
    let far = a.order[a.order.length - 1];
    const b = bfsFrom(comp, far);
    let end = b.order[b.order.length - 1];
    const path = [];
    for (let v = end; v >= 0; v = b.parent[v]) path.push(v);
    return path[Math.floor((path.length - 1) / 2)];
}

function treeLayout(comp, ctx) {
    const candidates = [];
    // A directed arborescence keeps its natural source as the root.
    if (ctx.outArcs && isComponentDirected(comp, ctx)) {
        const roots = comp.members.map((g, i) => [g, i]).filter(([g]) => ctx.inDegree[g] === 0);
        if (roots.length === 1) candidates.push(roots[0][1]);
    }
    candidates.push(0);
    const center = treeCenter(comp);
    if (!candidates.includes(center)) candidates.push(center);

    for (const root of candidates) {
        const result = tidyTree(comp, ctx, root);
        const width = result.width, height = result.height;
        const tooWide = width > Math.max(3 * height, 7 * ctx.L);
        const tooTall = height > Math.max(3.5 * width, 9 * ctx.L);
        if (!tooWide && !tooTall) return result;
    }
    return null;
}

function tidyTree(comp, ctx, root) {
    const { n, lx, ly } = comp;
    const { parent, order } = bfsFrom(comp, root);
    const children = Array.from({ length: n }, () => []);
    for (const v of order) if (parent[v] >= 0) children[parent[v]].push(v);
    const depth = new Int32Array(n);
    for (const v of order) if (parent[v] >= 0) depth[v] = depth[parent[v]] + 1;
    const xs = tidyTreeX(children, order, depth, ctx.siblingSpacing);
    const levelGap = Math.max(ctx.L, ctx.minDistance * 1.7);
    const levelY = treeLevelOffsets(children, order, xs, depth, levelGap, ctx.minDistance / 2 + 16);
    let minX = Infinity, maxX = -Infinity, height = 0;
    for (let v = 0; v < n; v++) {
        lx[v] = xs[v];
        ly[v] = levelY[depth[v]];
        minX = Math.min(minX, xs[v]); maxX = Math.max(maxX, xs[v]);
        height = Math.max(height, ly[v]);
    }
    return { xs: lx, ys: ly, kind: 'tree', width: maxX - minX, height };
}

/**
 * Reingold–Tilford style x placement with lazily shifted contours.
 * children[v] lists child indices left→right; `order` is a top-down order
 * starting at the root. Returns absolute x per node (root at 0).
 * Iterative, and each merge costs O(height of the shallower subtree).
 * `null` entries in children[v] are ignored (binary-tree placeholders), so
 * unary chains stay vertical.
 */
export function tidyTreeX(children, order, depth, spacing) {
    const n = children.length;
    const rel = new Float64Array(n);       // x relative to parent
    const contours = new Array(n);
    for (let index = order.length - 1; index >= 0; index--) {
        const v = order[index];
        const slots = children[v];
        const kids = [];
        for (const c of slots) if (c !== null && c !== undefined) kids.push(c);
        if (!kids.length) {
            contours[v] = makeContour(depth[v], 0);
            continue;
        }
        let acc = contours[kids[0]];
        const shifts = [0];
        contours[kids[0]] = null;
        for (let k = 1; k < kids.length; k++) {
            const next = contours[kids[k]];
            contours[kids[k]] = null;
            // Required shift so `next` clears the accumulated right contour.
            let shift = shifts[k - 1] + spacing;
            const from = depth[v] + 1;
            const to = Math.min(acc.maxDepth, next.maxDepth);
            for (let d = from; d <= to; d++) {
                const need = (acc.right[acc.maxDepth - d] + acc.offset) -
                    (next.left[next.maxDepth - d] + next.offset) + spacing;
                if (need > shift) shift = need;
            }
            shifts.push(shift);
            acc = mergeContours(acc, next, shift);
        }
        const mid = (shifts[0] + shifts[shifts.length - 1]) / 2;
        for (let k = 0; k < kids.length; k++) rel[kids[k]] = shifts[k] - mid;
        acc.offset -= mid;
        // Add the parent's own row (shallower rows are pushed at the end).
        acc.left.push(-acc.offset);
        acc.right.push(-acc.offset);
        contours[v] = acc;
    }
    const x = new Float64Array(n);
    for (const v of order) {
        for (const c of children[v]) if (c !== null && c !== undefined) x[c] = x[v] + rel[c];
    }
    return x;
}

/**
 * Y offset of every depth. A row is pushed down when a wide fan of children
 * would otherwise let an outer edge run too close to the neighboring sibling
 * (clearance measured from that sibling's center).
 */
export function treeLevelOffsets(children, order, xs, depth, baseGap, clearance) {
    let maxDepth = 0;
    for (const v of order) maxDepth = Math.max(maxDepth, depth[v]);
    const gaps = new Float64Array(maxDepth + 1).fill(baseGap);
    for (const v of order) {
        const kids = children[v].filter(c => c !== null && c !== undefined);
        if (kids.length < 3) continue;
        for (const [outer, inner] of [[kids[0], kids[1]], [kids[kids.length - 1], kids[kids.length - 2]]]) {
            const g = Math.abs(xs[outer] - xs[inner]);
            const dx = Math.abs(xs[outer] - xs[v]);
            if (g <= clearance * 1.05) continue;
            const need = clearance * dx / Math.sqrt(g * g - clearance * clearance);
            const row = depth[v] + 1;
            gaps[row] = Math.max(gaps[row], Math.min(baseGap * 2.2, need));
        }
    }
    const offsets = new Float64Array(maxDepth + 1);
    for (let d = 1; d <= maxDepth; d++) offsets[d] = offsets[d - 1] + gaps[d];
    return offsets;
}

// Contour rows are stored deepest-first: row for depth d is at [maxDepth - d].
// Stored values are relative; the real x is value + offset.
function makeContour(depthValue, x) {
    return { maxDepth: depthValue, left: [x], right: [x], offset: 0 };
}

function mergeContours(acc, next, shift) {
    // Both contours start at the same (children) depth.
    const accTop = acc.maxDepth - acc.left.length + 1;
    if (next.maxDepth > acc.maxDepth) {
        // Reuse the deeper `next`: copy acc's left contour over the shared rows.
        next.offset += shift;
        for (let d = accTop; d <= acc.maxDepth; d++) {
            next.left[next.maxDepth - d] = acc.left[acc.maxDepth - d] + acc.offset - next.offset;
        }
        return next;
    }
    // acc is at least as deep: take next's right contour on the shared rows.
    const nextTop = next.maxDepth - next.left.length + 1;
    for (let d = nextTop; d <= next.maxDepth; d++) {
        acc.right[acc.maxDepth - d] = next.right[next.maxDepth - d] + next.offset + shift - acc.offset;
    }
    return acc;
}

/* ───────────────────────── DAG (layered) ───────────────────────── */

function dagLayout(comp, ctx) {
    const { n, members, localOf, lx, ly } = comp;
    const succ = Array.from({ length: n }, () => []);
    const pred = Array.from({ length: n }, () => []);
    for (let i = 0; i < n; i++) {
        for (const g of ctx.outArcs[members[i]]) {
            const j = localOf.get(g);
            if (j === undefined) continue;
            succ[i].push(j); pred[j].push(i);
        }
    }
    // Every undirected edge must be oriented, otherwise mixed graphs fall back.
    let arcCount = 0;
    for (const list of succ) arcCount += list.length;
    if (arcCount < comp.edgeCount) return null;
    // Kahn topological order (lowest index first) — also detects cycles.
    const indeg = pred.map(list => list.length);
    const ready = [];
    for (let i = 0; i < n; i++) if (!indeg[i]) ready.push(i);
    const topo = [];
    while (ready.length) {
        ready.sort((a, b) => b - a);
        const v = ready.pop();
        topo.push(v);
        for (const w of succ[v]) if (--indeg[w] === 0) ready.push(w);
    }
    if (topo.length < n) return null;
    // Longest-path layering, then pull nodes down next to their successors.
    const layer = new Int32Array(n);
    for (const v of topo) for (const w of succ[v]) layer[w] = Math.max(layer[w], layer[v] + 1);
    for (let index = topo.length - 1; index >= 0; index--) {
        const v = topo[index];
        if (!succ[v].length) continue;
        let minSucc = Infinity;
        for (const w of succ[v]) minSucc = Math.min(minSucc, layer[w]);
        if (pred[v].length === 0) layer[v] = minSucc - 1;
    }
    let layerCount = 0;
    for (let i = 0; i < n; i++) layerCount = Math.max(layerCount, layer[i] + 1);

    // Build the proper layered graph with dummy chains for long arcs.
    const nodeLayer = Array.from(layer);
    const isDummy = new Array(n).fill(false);
    const up = Array.from({ length: n }, () => []);
    const down = Array.from({ length: n }, () => []);
    for (let v = 0; v < n; v++) {
        for (const w of succ[v]) {
            let prev = v;
            for (let l = layer[v] + 1; l < layer[w]; l++) {
                const d = nodeLayer.length;
                nodeLayer.push(l); isDummy.push(true); up.push([]); down.push([]);
                down[prev].push(d); up[d].push(prev);
                prev = d;
                // Many long arcs: straight edges would cut through rows, so
                // a stress layout reads better.
                if (nodeLayer.length > 2 * n + 8) return null;
            }
            down[prev].push(w); up[w].push(prev);
        }
    }
    const total = nodeLayer.length;
    const layers = Array.from({ length: layerCount }, () => []);
    // Initial order: DFS discovery from sources keeps related nodes together.
    const seen = new Uint8Array(total);
    const visit = [];
    for (const s of topo) if (!up[s].length) visit.push(s);
    const stack = visit.reverse();
    while (stack.length) {
        const v = stack.pop();
        if (seen[v]) continue;
        seen[v] = 1;
        layers[nodeLayer[v]].push(v);
        for (let k = down[v].length - 1; k >= 0; k--) if (!seen[down[v][k]]) stack.push(down[v][k]);
    }
    for (let v = 0; v < total; v++) if (!seen[v]) layers[nodeLayer[v]].push(v);

    const pos = new Float64Array(total);
    const setPositions = () => layers.forEach(row => row.forEach((v, i) => { pos[v] = i; }));
    setPositions();
    const countCrossings = () => {
        let crossings = 0;
        for (let l = 0; l + 1 < layers.length; l++) {
            const segments = [];
            for (const v of layers[l]) for (const w of down[v]) segments.push([pos[v], pos[w]]);
            segments.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
            for (let a = 0; a < segments.length; a++) {
                for (let b = a + 1; b < segments.length; b++) {
                    if (segments[a][0] < segments[b][0] && segments[a][1] > segments[b][1]) crossings++;
                }
            }
        }
        return crossings;
    };
    let best = layers.map(row => row.slice());
    let bestCrossings = countCrossings();
    for (let sweep = 0; sweep < 12 && bestCrossings > 0; sweep++) {
        const downward = sweep % 2 === 0;
        const range = downward
            ? Array.from({ length: layerCount - 1 }, (_, i) => i + 1)
            : Array.from({ length: layerCount - 1 }, (_, i) => layerCount - 2 - i);
        for (const l of range) {
            const row = layers[l];
            const bary = new Map();
            for (const v of row) {
                const refs = downward ? up[v] : down[v];
                bary.set(v, refs.length
                    ? refs.reduce((sum, r) => sum + pos[r], 0) / refs.length
                    : pos[v]);
            }
            row.sort((a, b) => bary.get(a) - bary.get(b) || pos[a] - pos[b]);
            row.forEach((v, i) => { pos[v] = i; });
        }
        const crossings = countCrossings();
        if (crossings < bestCrossings) {
            bestCrossings = crossings;
            best = layers.map(row => row.slice());
        }
    }
    for (let l = 0; l < layerCount; l++) layers[l] = best[l];

    // Coordinate assignment: average neighbor positions, then restore order
    // with minimum gaps (dummies are narrow so long arcs run straight).
    const realGap = ctx.siblingSpacing;
    const dummyGap = Math.max(ctx.minDistance * 0.55, 26);
    const gapBetween = (a, b) => (isDummy[a] && isDummy[b] ? dummyGap
        : isDummy[a] || isDummy[b] ? (realGap + dummyGap) / 2 : realGap);
    const x = new Float64Array(total);
    for (const row of layers) {
        let cursor = 0;
        row.forEach((v, i) => { if (i) cursor += gapBetween(row[i - 1], v); x[v] = cursor; });
        const shift = cursor / 2;
        for (const v of row) x[v] -= shift;
    }
    const want = new Float64Array(total);
    for (let round = 0; round < 24; round++) {
        const useUp = round % 2 === 0;
        for (let v = 0; v < total; v++) {
            const refs = round % 3 === 2 ? up[v].concat(down[v]) : (useUp ? up[v] : down[v]);
            want[v] = refs.length ? refs.reduce((sum, r) => sum + x[r], 0) / refs.length : x[v];
            // Dummies are pulled harder toward a straight chain.
            if (!isDummy[v]) want[v] = 0.5 * want[v] + 0.5 * x[v];
        }
        for (const row of layers) placeRow(row, want, x, gapBetween);
    }
    const levelGap = Math.max(ctx.L, ctx.minDistance * 1.75);
    for (let v = 0; v < n; v++) {
        lx[v] = x[v];
        ly[v] = nodeLayer[v] * levelGap;
    }
    return { xs: lx, ys: ly, kind: 'dag' };
}

// Place a row as close as possible to `want` while preserving order and gaps
// (pool-adjacent-violators on the gap-adjusted targets).
function placeRow(row, want, x, gapBetween) {
    const m = row.length;
    if (!m) return;
    const offsets = new Float64Array(m);
    for (let i = 1; i < m; i++) offsets[i] = offsets[i - 1] + gapBetween(row[i - 1], row[i]);
    const blocks = [];
    for (let i = 0; i < m; i++) {
        let block = { start: i, end: i, sum: want[row[i]] - offsets[i], count: 1 };
        block.value = block.sum / block.count;
        while (blocks.length && blocks[blocks.length - 1].value > block.value) {
            const prev = blocks.pop();
            block = { start: prev.start, end: block.end, sum: prev.sum + block.sum, count: prev.count + block.count };
            block.value = block.sum / block.count;
        }
        blocks.push(block);
    }
    for (const block of blocks) {
        for (let i = block.start; i <= block.end; i++) x[row[i]] = block.value + offsets[i];
    }
}

/* ───────────────────────── bipartite two-layer ───────────────────────── */

function bipartition(comp) {
    const { n, nbrs } = comp;
    const side = new Int8Array(n).fill(-1);
    side[0] = 0;
    const queue = [0];
    for (let head = 0; head < queue.length; head++) {
        const v = queue[head];
        for (const w of nbrs[v]) {
            if (side[w] < 0) { side[w] = 1 - side[v]; queue.push(w); }
            else if (side[w] === side[v]) return null;
        }
    }
    const a = [], b = [];
    for (let i = 0; i < n; i++) (side[i] === 0 ? a : b).push(i);
    return [a, b];
}

function twoLayerLayout(comp, ctx, [top, bottom]) {
    const { nbrs, lx, ly } = comp;
    const pos = new Float64Array(comp.n);
    top.forEach((v, i) => { pos[v] = i; });
    bottom.forEach((v, i) => { pos[v] = i; });
    const crossings = () => {
        const segments = [];
        for (const v of top) for (const w of nbrs[v]) segments.push([pos[v], pos[w]]);
        let count = 0;
        for (let a = 0; a < segments.length; a++) for (let b = a + 1; b < segments.length; b++) {
            const s = segments[a], t = segments[b];
            if ((s[0] - t[0]) * (s[1] - t[1]) < 0) count++;
        }
        return count;
    };
    let rows = [top.slice(), bottom.slice()];
    let best = rows.map(r => r.slice()), bestCount = crossings();
    for (let sweep = 0; sweep < 10 && bestCount > 0; sweep++) {
        const row = rows[(sweep + 1) % 2];
        const bary = new Map(row.map(v => [v,
            nbrs[v].reduce((sum, w) => sum + pos[w], 0) / Math.max(1, nbrs[v].length)]));
        row.sort((a, b) => bary.get(a) - bary.get(b) || pos[a] - pos[b]);
        row.forEach((v, i) => { pos[v] = i; });
        const count = crossings();
        if (count < bestCount) { bestCount = count; best = rows.map(r => r.slice()); }
    }
    rows = best;
    const gap = ctx.siblingSpacing;
    const rowGap = Math.max(ctx.L * 1.5, gap * 2);
    rows.forEach((row, r) => {
        const width = (row.length - 1) * gap;
        row.forEach((v, i) => { lx[v] = i * gap - width / 2; ly[v] = r * rowGap; });
    });
    return { xs: lx, ys: ly, kind: 'bipartite' };
}

/* ───────────────────────── stress majorization ───────────────────────── */

function stressLayout(comp, ctx) {
    const { n, nbrs, lx, ly } = comp;
    // Lay out the core without pendant leaves, then fan the leaves around
    // their parent. Hubs with many leaves then form tidy rings instead of a
    // pile the collision pass has to untangle.
    const isLeaf = new Uint8Array(n);
    let coreSize = 0;
    for (let i = 0; i < n; i++) {
        if (nbrs[i].length === 1 && nbrs[nbrs[i][0]].length > 1) isLeaf[i] = 1;
        else coreSize++;
    }
    if (coreSize < 1) { isLeaf.fill(0); coreSize = n; }
    const core = [];
    const coreIndex = new Int32Array(n).fill(-1);
    for (let i = 0; i < n; i++) if (!isLeaf[i]) { coreIndex[i] = core.length; core.push(i); }
    const coreNbrs = core.map(v => nbrs[v].filter(w => !isLeaf[w]).map(w => coreIndex[w]));
    const cx = new Float64Array(core.length), cy = new Float64Array(core.length);
    stressCoordinates({ n: core.length, nbrs: coreNbrs }, ctx, cx, cy);
    core.forEach((v, i) => { lx[v] = cx[i]; ly[v] = cy[i]; });
    placeLeaves(comp, ctx, isLeaf);
    spreadDenseLayout(lx, ly, ctx.minDistance);
    orientLayout(comp, lx, ly);
    return { xs: lx, ys: ly, kind: 'stress' };
}

/** All-pairs BFS hop distances (Uint16) or a dense-graph approximation. */
function hopDistances(n, nbrs) {
    const dist = new Uint16Array(n * n);
    let edgeEnds = 0;
    for (const list of nbrs) edgeEnds += list.length;
    if (n * edgeEnds / 2 > 6_000_000) {
        // Very dense: almost every non-adjacent pair is two hops apart.
        dist.fill(2);
        for (let i = 0; i < n; i++) {
            dist[i * n + i] = 0;
            for (const j of nbrs[i]) dist[i * n + j] = 1;
        }
        return dist;
    }
    const queue = new Int32Array(n);
    for (let s = 0; s < n; s++) {
        const row = s * n;
        dist.fill(65535, row, row + n);
        dist[row + s] = 0;
        let head = 0, tail = 0;
        queue[tail++] = s;
        while (head < tail) {
            const v = queue[head++];
            const next = dist[row + v] + 1;
            for (const w of nbrs[v]) {
                if (dist[row + w] === 65535) { dist[row + w] = next; queue[tail++] = w; }
            }
        }
        for (let j = 0; j < n; j++) if (dist[row + j] === 65535) dist[row + j] = n;
    }
    return dist;
}

export function stressCoordinates(comp, ctx, xs, ys) {
    const { n, nbrs } = comp;
    const L = ctx.L;
    if (n === 1) { xs[0] = 0; ys[0] = 0; return; }
    if (n === 2) { xs[0] = 0; ys[0] = 0; xs[1] = L; ys[1] = 0; return; }
    const dist = hopDistances(n, nbrs);
    pivotMds(n, dist, xs, ys);

    // Break exact collinearity (stress updates never leave a line).
    for (let i = 0; i < n; i++) {
        xs[i] += Math.cos(i * 2.399963) * 1e-3;
        ys[i] += Math.sin(i * 2.399963) * 1e-3;
    }
    // Scale the seed to minimize stress before iterating.
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) {
        const row = i * n;
        for (let j = i + 1; j < n; j++) {
            const d = dist[row + j];
            const dx = xs[i] - xs[j], dy = ys[i] - ys[j];
            const e = Math.sqrt(dx * dx + dy * dy);
            const w = 1 / (d * d);
            num += w * d * e; den += w * e * e;
        }
    }
    const scale = den > 0 ? L * num / den : L;
    for (let i = 0; i < n; i++) { xs[i] *= scale; ys[i] *= scale; }

    // Gauss-Seidel stress majorization with weights d^-2: every node in turn goes toward its best place
    // for where the others are now, and a bit past it (over-relaxation), which takes half the rounds.
    const maxIterations = Math.max(10, Math.min(200, Math.floor(2_400_000 / (n * n))));
    const overshoot = 1.7;
    const tolerance = L * 6e-3;
    const weights = new Float64Array(n + 2);
    const pull = new Float64Array(n + 2);
    for (let d = 1; d < weights.length; d++) { weights[d] = 1 / (d * d); pull[d] = L / d; }
    const rowWeight = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        let sum = 0;
        const row = i * n;
        for (let j = 0; j < n; j++) if (j !== i) sum += weights[dist[row + j]];
        rowWeight[i] = sum;
    }
    const best = new Float64Array(2);
    for (let iteration = 0; iteration < maxIterations; iteration++) {
        let moved = 0;
        for (let i = 0; i < n; i++) {
            bestPlace(i, n, dist, xs, ys, weights, pull, best);
            const dx = best[0] / rowWeight[i] - xs[i], dy = best[1] / rowWeight[i] - ys[i];
            moved = Math.max(moved, Math.abs(dx) + Math.abs(dy));
            xs[i] += overshoot * dx; ys[i] += overshoot * dy;
        }
        if (moved < tolerance) break;
    }
}

/**
 * Where the others want node i, summed over their weights (Σ_j w_ij is constant per row, so the caller divides). Per pair:
 *   w·(x_j + d·L·(x_i − x_j)/|x_i − x_j|) = w·x_j + (L/d)·(x_i − x_j)/|…|
 * This is the hot loop of the layout; as a function of its own the browser compiles it to twice as fast code.
 */
function bestPlace(i, n, dist, xs, ys, weights, pull, best) {
    const row = i * n, xi = xs[i], yi = ys[i];
    let sx = 0, sy = 0;
    for (let j = 0; j < n; j++) {
        const d = dist[row + j];
        if (d === 0) continue;      // i itself
        const xj = xs[j], yj = ys[j], w = weights[d];
        const dx = xi - xj, dy = yi - yj, length = Math.sqrt(dx * dx + dy * dy);
        const k = length < 1e-9 ? 0 : pull[d] / length;
        sx += w * xj + dx * k;
        sy += w * yj + dy * k;
    }
    best[0] = sx; best[1] = sy;
}

/** Pivot MDS (Brandes & Pich) — deterministic seed for stress. */
function pivotMds(n, dist, xs, ys) {
    const k = Math.min(n, 48);
    const pivots = [0];
    const minDist = new Float64Array(n).fill(Infinity);
    while (pivots.length < k) {
        const p = pivots[pivots.length - 1];
        let best = -1, bestValue = -1;
        for (let i = 0; i < n; i++) {
            const d = dist[p * n + i];
            if (d < minDist[i]) minDist[i] = d;
            if (minDist[i] > bestValue) { bestValue = minDist[i]; best = i; }
        }
        if (bestValue <= 0) break;
        pivots.push(best);
    }
    const m = pivots.length;
    // C = double-centered squared distances (n × m).
    const C = new Float64Array(n * m);
    const colMean = new Float64Array(m);
    const rowMean = new Float64Array(n);
    let grand = 0;
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < m; j++) {
            const d = dist[pivots[j] * n + i];
            const sq = d * d;
            C[i * m + j] = sq;
            rowMean[i] += sq / m;
            colMean[j] += sq / n;
            grand += sq / (n * m);
        }
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
        C[i * m + j] = -0.5 * (C[i * m + j] - rowMean[i] - colMean[j] + grand);
    }
    // M = Cᵀ C (m × m), then its top two eigenvectors by power iteration.
    const M = new Float64Array(m * m);
    for (let a = 0; a < m; a++) for (let b = a; b < m; b++) {
        let sum = 0;
        for (let i = 0; i < n; i++) sum += C[i * m + a] * C[i * m + b];
        M[a * m + b] = sum; M[b * m + a] = sum;
    }
    const vectors = [];
    for (let e = 0; e < 2; e++) {
        let v = new Float64Array(m);
        for (let j = 0; j < m; j++) v[j] = Math.sin(j * (e + 1) * 1.7 + e + 0.5) + 0.01 * j;
        for (let iteration = 0; iteration < 120; iteration++) {
            const next = new Float64Array(m);
            for (let a = 0; a < m; a++) {
                let sum = 0;
                for (let b = 0; b < m; b++) sum += M[a * m + b] * v[b];
                next[a] = sum;
            }
            for (const u of vectors) {
                let dot = 0;
                for (let j = 0; j < m; j++) dot += next[j] * u[j];
                for (let j = 0; j < m; j++) next[j] -= dot * u[j];
            }
            let norm = 0;
            for (let j = 0; j < m; j++) norm += next[j] * next[j];
            norm = Math.sqrt(norm);
            if (norm < 1e-12) break;
            let change = 0;
            for (let j = 0; j < m; j++) { next[j] /= norm; change += Math.abs(next[j] - v[j]); }
            v = next;
            if (change < 1e-9) break;
        }
        vectors.push(v);
    }
    for (let i = 0; i < n; i++) {
        let x = 0, y = 0;
        for (let j = 0; j < m; j++) {
            x += C[i * m + j] * vectors[0][j];
            y += C[i * m + j] * vectors[1][j];
        }
        xs[i] = x; ys[i] = y;
    }
}

/** Fan pendant leaves into the largest free angular gap around their parent. */
function placeLeaves(comp, ctx, isLeaf) {
    const { n, nbrs, lx, ly } = comp;
    const L = ctx.L;
    const spacing = ctx.minDistance * 1.2;
    const ringGap = ctx.minDistance * 1.12;
    for (let p = 0; p < n; p++) {
        if (isLeaf[p]) continue;
        const leaves = nbrs[p].filter(w => isLeaf[w]);
        if (!leaves.length) continue;
        const angles = nbrs[p].filter(w => !isLeaf[w])
            .map(w => Math.atan2(ly[w] - ly[p], lx[w] - lx[p]))
            .sort((a, b) => a - b);
        let gapStart = -Math.PI / 2, gapSize = TAU, full = true;
        if (angles.length) {
            full = false;
            gapSize = -1;
            for (let i = 0; i < angles.length; i++) {
                const a = angles[i];
                const b = i + 1 < angles.length ? angles[i + 1] : angles[0] + TAU;
                if (b - a > gapSize) { gapSize = b - a; gapStart = a; }
            }
            // Keep leaves away from the bounding core edges.
            const pad = Math.min(gapSize * 0.18, 0.6);
            gapStart += pad;
            gapSize -= pad * 2;
        }
        // One wider ring reads better than nested rings (whose spokes pass
        // between inner leaves) as long as it stays reasonably compact.
        const singleRadius = Math.max(L, leaves.length * spacing / Math.max(gapSize, 0.5));
        const single = singleRadius <= L * 4.5;
        let placed = 0, ring = 0;
        while (placed < leaves.length) {
            const radius = single ? singleRadius : L + ring * ringGap;
            const capacity = single ? leaves.length
                : Math.max(1, Math.floor(gapSize * radius / spacing) + (full ? 0 : 1));
            const count = Math.min(capacity, leaves.length - placed);
            const stagger = ring % 2 ? 0.5 : 0;
            for (let k = 0; k < count; k++) {
                let angle;
                if (full) angle = gapStart + (k + stagger) * TAU / count;
                else angle = count === 1 ? gapStart + gapSize / 2
                    : gapStart + gapSize * (k + (ring % 2 ? 0.5 : 0)) / (count - (ring % 2 ? 0 : 1));
                const v = leaves[placed + k];
                lx[v] = lx[p] + Math.cos(angle) * radius;
                ly[v] = ly[p] + Math.sin(angle) * radius;
            }
            placed += count;
            ring++;
        }
    }
}

/**
 * Rotate so edges align with the axes where possible, make the drawing
 * landscape, and flip so the lowest index sits toward the top-left.
 */
function orientLayout(comp, lx, ly) {
    const { n, nbrs } = comp;
    let c4 = 0, s4 = 0;
    for (let i = 0; i < n; i++) for (const j of nbrs[i]) {
        if (j <= i) continue;
        const angle = Math.atan2(ly[j] - ly[i], lx[j] - lx[i]);
        c4 += Math.cos(4 * angle); s4 += Math.sin(4 * angle);
    }
    let theta = Math.hypot(c4, s4) > 1e-6 ? -Math.atan2(s4, c4) / 4 : 0;
    rotate(lx, ly, theta);
    const box = measure(lx, ly);
    if (box.height > box.width * 1.05) rotate(lx, ly, Math.PI / 2);
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) { mx += lx[i]; my += ly[i]; }
    mx /= n; my /= n;
    if (lx[0] > mx + 1e-6) for (let i = 0; i < n; i++) lx[i] = 2 * mx - lx[i];
    if (ly[0] > my + 1e-6) for (let i = 0; i < n; i++) ly[i] = 2 * my - ly[i];
}

/**
 * Dense graphs have tiny graph distances, so stress packs them into a blob
 * far smaller than the nodes need. Scale such layouts up uniformly (keeping
 * their shape) so the collision pass only has local work left.
 */
function spreadDenseLayout(xs, ys, minDistance) {
    const n = xs.length;
    if (n < 3) return;
    const box = measure(xs, ys);
    const needed = n * (minDistance * 1.25) ** 2;
    const area = Math.max(1, (box.width + minDistance) * (box.height + minDistance)) * 0.8;
    if (area >= needed) return;
    const scale = Math.sqrt(needed / area);
    for (let i = 0; i < n; i++) { xs[i] *= scale; ys[i] *= scale; }
}

function rotate(xs, ys, theta) {
    if (!theta) return;
    const c = Math.cos(theta), s = Math.sin(theta);
    for (let i = 0; i < xs.length; i++) {
        const x = xs[i], y = ys[i];
        xs[i] = x * c - y * s;
        ys[i] = x * s + y * c;
    }
}

function measure(xs, ys) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < xs.length; i++) {
        if (xs[i] < minX) minX = xs[i];
        if (xs[i] > maxX) maxX = xs[i];
        if (ys[i] < minY) minY = ys[i];
        if (ys[i] > maxY) maxY = ys[i];
    }
    return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/* ───────────────────────── component packing ───────────────────────── */

function packComponents(placed, xs, ys, L, aspectRatio, align = 0.5) {
    const gap = L * 0.85;
    const items = placed.map((item, index) => ({ ...item, index }))
        .sort((a, b) => b.members.length - a.members.length || a.members[0] - b.members[0]);
    let area = 0, widest = 0;
    for (const item of items) {
        area += (item.width + gap) * (item.height + gap);
        widest = Math.max(widest, item.width);
    }
    const rowLimit = Math.max(widest, Math.sqrt(area * aspectRatio));
    let cursorX = 0, cursorY = 0, rowHeight = 0;
    const rows = [];
    let row = [];
    for (const item of items) {
        if (row.length && cursorX + item.width > rowLimit + 1e-6) {
            rows.push({ items: row, height: rowHeight, width: cursorX - gap });
            cursorY += rowHeight + gap;
            cursorX = 0; rowHeight = 0; row = [];
        }
        item.left = cursorX; item.top = cursorY;
        row.push(item);
        cursorX += item.width + gap;
        rowHeight = Math.max(rowHeight, item.height);
    }
    if (row.length) rows.push({ items: row, height: rowHeight, width: cursorX - gap });
    let fullWidth = 0;
    for (const r of rows) fullWidth = Math.max(fullWidth, r.width);
    for (const r of rows) {
        const rowShift = (fullWidth - r.width) / 2;
        for (const item of r.items) {
            const dy = item.top + (r.height - item.height) * align - item.minY;
            const dx = item.left + rowShift - item.minX;
            item.members.forEach((g, i) => {
                xs[g] = item.xs[i] + dx;
                ys[g] = item.ys[i] + dy;
            });
        }
    }
}
