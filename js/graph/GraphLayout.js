/**
 * Graph layout entry point.
 *
 * layout(nodes, edges, options) mutates node.x / node.y and returns the
 * {width, height} content area (never smaller than options.width/height).
 *
 *  - iterations > 0 (a fresh build): structure-aware layout from
 *    GraphAutoLayout.js — trees, paths, cycles, DAGs, dense bipartite and
 *    small dense graphs get dedicated drawings, everything else stress
 *    majorization; components are packed side by side. A shared polish pass
 *    then enforces node clearance and visible edge lengths. Deterministic.
 *    Pass `directed: true` so DAGs / arborescences are drawn top-down, and
 *    `algorithm: 'force'` to get the legacy spring simulation instead.
 *    `freeTrees: true` draws trees as ordinary graphs, not top-down.
 *  - iterations = 0 or preservePositions (resize, JSON restore): positions
 *    are kept and only repaired (collisions, node-on-edge, bounds).
 */
import { computeAutoLayout } from './GraphAutoLayout.js';

const topologyCache = new WeakMap();
// Node-vs-edge clearance checks cost O(nodes * edges). Above this budget the
// check is intentionally skipped (reported as "no conflict"): dense graphs
// would otherwise stall layout and previews, and at that density nodes
// inevitably sit near edges anyway.
const MAX_NODE_EDGE_CHECKS = 1_000_000;

function forEachNodeEdgeConflict(nodes, firstIndexes, secondIndexes, nodeRadius, onConflict = null) {
    if (!firstIndexes.length || nodes.length * firstIndexes.length > MAX_NODE_EDGE_CHECKS) {
        return false;
    }

    const clearance = nodeRadius + 14;
    const clearanceSquared = clearance * clearance;
    let found = false;
    for (let edgeIndex = 0; edgeIndex < firstIndexes.length; edgeIndex++) {
        const firstIndex = firstIndexes[edgeIndex];
        const secondIndex = secondIndexes[edgeIndex];
        const first = nodes[firstIndex];
        const second = nodes[secondIndex];
        const edgeX = second.x - first.x;
        const edgeY = second.y - first.y;
        const edgeLength = Math.hypot(edgeX, edgeY);
        if (edgeLength <= nodeRadius * 2 + 1) continue;

        // Edges are drawn behind node circles. Test only the visible segment,
        // trimmed at each endpoint, and leave a small corridor around it.
        const trim = Math.min(0.45, nodeRadius / edgeLength);
        const startX = first.x + edgeX * trim;
        const startY = first.y + edgeY * trim;
        const segmentX = edgeX * (1 - 2 * trim);
        const segmentY = edgeY * (1 - 2 * trim);
        const segmentLengthSquared = segmentX * segmentX + segmentY * segmentY;
        if (segmentLengthSquared <= 1e-8) continue;

        for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex++) {
            if (nodeIndex === firstIndex || nodeIndex === secondIndex) continue;
            const node = nodes[nodeIndex];
            const fromStartX = node.x - startX;
            const fromStartY = node.y - startY;
            const projection = Math.max(0, Math.min(1,
                (fromStartX * segmentX + fromStartY * segmentY) / segmentLengthSquared
            ));
            const nearestX = startX + segmentX * projection;
            const nearestY = startY + segmentY * projection;
            const awayX = node.x - nearestX;
            const awayY = node.y - nearestY;
            const distanceSquared = awayX * awayX + awayY * awayY;
            if (distanceSquared >= clearanceSquared) continue;

            found = true;
            if (!onConflict) return true;

            let sideCross = segmentX * awayY - segmentY * awayX;
            if (Math.abs(sideCross) < 1e-6) {
                const [stableX, stableY] = GraphLayout._stableDirection(nodeIndex, edgeIndex, 1);
                sideCross = segmentX * stableY - segmentY * stableX;
            }
            const side = sideCross < 0 ? -1 : 1;
            const length = Math.sqrt(segmentLengthSquared);
            onConflict(node, -segmentY / length * side, segmentX / length * side,
                Math.sqrt(distanceSquared), nodeIndex, edgeIndex);
        }
    }
    return found;
}

function getGraphTopology(nodes, nodesArr, edges) {
    const cached = topologyCache.get(edges);
    if (cached && cached.nodeRefs.length === nodesArr.length &&
        cached.edgeSources.length === edges.length) {
        let isCurrent = true;
        let nodeIndex = 0;
        for (const [id, node] of nodes) {
            if (cached.nodeKeys[nodeIndex] !== id || cached.nodeRefs[nodeIndex] !== node) {
                isCurrent = false;
                break;
            }
            nodeIndex++;
        }
        if (isCurrent) {
            for (let index = 0; index < edges.length; index++) {
                const edge = edges[index];
                if (cached.edgeSources[index] !== edge.u || cached.edgeTargets[index] !== edge.v) {
                    isCurrent = false;
                    break;
                }
            }
        }
        if (isCurrent) return cached;
    }

    const nodeIndex = new Map();
    for (let index = 0; index < nodesArr.length; index++) {
        nodeIndex.set(nodesArr[index], index);
    }
    const nodeKeys = [];
    const nodeRefs = [];
    for (const [id, node] of nodes) {
        nodeKeys.push(id);
        nodeRefs.push(node);
    }

    const attractionFirstIndexes = [];
    const attractionSecondIndexes = [];
    const seenPairs = new Set();
    for (const edge of edges) {
        if (edge.u === edge.v) continue;
        const first = nodes.get(edge.u);
        const second = nodes.get(edge.v);
        if (!first || !second) continue;
        const firstIndex = nodeIndex.get(first);
        const secondIndex = nodeIndex.get(second);
        if (firstIndex === undefined || secondIndex === undefined) continue;
        // Numeric pair key on node indices (cheap on 100k-edge inputs).
        const low = Math.min(firstIndex, secondIndex);
        const high = Math.max(firstIndex, secondIndex);
        const key = low * nodesArr.length + high;
        if (seenPairs.has(key)) continue;
        seenPairs.add(key);
        attractionFirstIndexes.push(firstIndex);
        attractionSecondIndexes.push(secondIndex);
    }
    const degrees = new Uint32Array(nodesArr.length);
    for (let edgeIndex = 0; edgeIndex < attractionFirstIndexes.length; edgeIndex++) {
        degrees[attractionFirstIndexes[edgeIndex]]++;
        degrees[attractionSecondIndexes[edgeIndex]]++;
    }
    const placementOrder = Array.from({ length: nodesArr.length }, (_, index) => index)
        .sort((first, second) => degrees[second] - degrees[first] || first - second);
    const metadata = {
        nodeKeys,
        nodeRefs,
        edgeSources: edges.map(edge => edge.u),
        edgeTargets: edges.map(edge => edge.v),
        attractionFirstIndexes: Uint32Array.from(attractionFirstIndexes),
        attractionSecondIndexes: Uint32Array.from(attractionSecondIndexes),
        degrees,
        placementOrder
    };
    topologyCache.set(edges, metadata);
    return metadata;
}

export class GraphLayout {
    static layout(nodes, edges = [], options = {}) {
        const requestedWidth = Number.isFinite(options.width)
            ? Math.max(1, options.width)
            : 400;
        const requestedHeight = Number.isFinite(options.height)
            ? Math.max(1, options.height)
            : 300;
        if (nodes.size === 0) return { width: requestedWidth, height: requestedHeight };

        const nodesArr = Array.from(nodes.values());
        const avoidNodeEdges = options.avoidNodeEdges !== false;
        const nodeRadius = Number.isFinite(options.nodeRadius)
            ? Math.max(1, options.nodeRadius)
            : 20;
        const minDistance = Math.max(
            2 * nodeRadius + 8,
            options.minNodeDistance || 0
        );
        const dimensions = GraphLayout._fitArea(
            nodesArr.length,
            requestedWidth,
            requestedHeight,
            minDistance,
            options.aspectRatio
        );
        const width = dimensions.width;
        const height = dimensions.height;

        if (nodesArr.length === 1) {
            const node = nodesArr[0];
            node.x = width / 2;
            node.y = height / 2;
            node.vx = 0;
            node.vy = 0;
            return { width, height };
        }

        const topology = getGraphTopology(nodes, nodesArr, edges);
        const {
            attractionFirstIndexes,
            attractionSecondIndexes,
            degrees,
            placementOrder
        } = topology;

        // Keep interactive previews responsive on dense/parallel-edge inputs.
        // Parallel edges still render individually, but only one attraction
        // force per endpoint pair is needed for the layout.
        const repulsionPairs = nodesArr.length * (nodesArr.length - 1) / 2;
        const estimatedWorkPerIteration = repulsionPairs + attractionFirstIndexes.length;
        const workBudget = Number.isFinite(options.workBudget) && options.workBudget > 0
            ? options.workBudget
            : 6000000;
        const budgetedIterations = Math.max(
            8,
            Math.floor(workBudget / Math.max(1, estimatedWorkPerIteration))
        );
        const requestedIterations = options.iterations === undefined
            ? 80
            : Number.isFinite(Number(options.iterations))
                ? Math.max(0, Math.floor(Number(options.iterations)))
                : 80;
        const iterations = Math.min(requestedIterations, budgetedIterations);

        if (iterations > 0 && !options.preservePositions && options.algorithm !== 'force') {
            return GraphLayout._structuredLayout(nodes, nodesArr, edges, topology, {
                nodeRadius, minDistance, avoidNodeEdges,
                width: requestedWidth, height: requestedHeight,
                aspectRatio: Number.isFinite(options.aspectRatio) && options.aspectRatio > 0
                    ? options.aspectRatio : requestedWidth / requestedHeight,
                directed: options.directed === true, freeTrees: options.freeTrees === true
            });
        }

        const grid = GraphLayout._makeInitialGrid(nodesArr.length, width, height, minDistance);
        for (let gridIndex = 0; gridIndex < nodesArr.length; gridIndex++) {
            const node = nodesArr[placementOrder[gridIndex]];
            if (!Number.isFinite(node.x) || !Number.isFinite(node.y) ||
                (node.x === 0 && node.y === 0)) {
                node.x = grid.positions[gridIndex].x;
                node.y = grid.positions[gridIndex].y;
            }
            node.vx = 0;
            node.vy = 0;
        }

        if (options.preservePositions && !GraphLayout._hasOverlaps(nodesArr, minDistance) &&
            (!avoidNodeEdges || !GraphLayout._hasNodeEdgeOverlaps(
                nodesArr, attractionFirstIndexes, attractionSecondIndexes, nodeRadius
            ))) {
            return GraphLayout._ensureBounds(nodesArr, nodeRadius + 4, width, height);
        }

        const k = Math.sqrt((width * height) / nodesArr.length);
        const repel = distance => (k * k) / distance;
        const attract = distance => (distance * distance) / k;
        let temperature = Math.min(width, height) / 10;
        const margin = nodeRadius + 4;

        for (let iteration = 0; iteration < iterations; iteration++) {
            // Repulsion
            for (let a = 0; a < nodesArr.length; a++) {
                for (let b = a + 1; b < nodesArr.length; b++) {
                    const first = nodesArr[a];
                    const second = nodesArr[b];
                    let dx = first.x - second.x;
                    let dy = first.y - second.y;
                    if (dx === 0 && dy === 0) {
                        [dx, dy] = GraphLayout._stableDirection(a, b, 0.01);
                    }
                    const distance = Math.sqrt(dx * dx + dy * dy) || 0.1;
                    const force = repel(distance);
                    const fx = (dx / distance) * force;
                    const fy = (dy / distance) * force;
                    first.vx += fx;
                    first.vy += fy;
                    second.vx -= fx;
                    second.vy -= fy;
                }
            }

            // Attraction
            for (let edgeIndex = 0; edgeIndex < attractionFirstIndexes.length; edgeIndex++) {
                const firstIndex = attractionFirstIndexes[edgeIndex];
                const secondIndex = attractionSecondIndexes[edgeIndex];
                const first = nodesArr[firstIndex];
                const second = nodesArr[secondIndex];
                let dx = first.x - second.x;
                let dy = first.y - second.y;
                if (dx === 0 && dy === 0) {
                    [dx, dy] = GraphLayout._stableDirection(firstIndex, secondIndex, 0.01);
                }
                const distance = Math.sqrt(dx * dx + dy * dy) || 0.1;
                const force = attract(distance);
                const fx = (dx / distance) * force;
                const fy = (dy / distance) * force;
                first.vx -= fx;
                first.vy -= fy;
                second.vx += fx;
                second.vy += fy;
            }

            // Apply forces. The working area has enough capacity for the nodes;
            // clamping here keeps the spring simulation stable.
            for (const node of nodesArr) {
                const magnitude = Math.sqrt(node.vx * node.vx + node.vy * node.vy) || 1;
                const displacement = Math.min(magnitude, temperature);
                node.x += (node.vx / magnitude) * displacement;
                node.y += (node.vy / magnitude) * displacement;
                node.vx = 0;
                node.vy = 0;
                node.x = Math.max(margin, Math.min(width - margin, node.x));
                node.y = Math.max(margin, Math.min(height - margin, node.y));
            }
            temperature *= 0.95;
        }

        GraphLayout._resolveOverlaps(nodesArr, minDistance, degrees, options.maxCollisionPasses);
        const repairPasses = Number.isFinite(options.maxCollisionPasses)
            ? Math.max(1, Math.min(60, Math.floor(options.maxCollisionPasses)))
            : Math.min(120, Math.max(24, nodesArr.length));
        if (avoidNodeEdges) GraphLayout._resolveNodeAndEdgeOverlaps(
            nodesArr, attractionFirstIndexes, attractionSecondIndexes,
            nodeRadius, minDistance, degrees, repairPasses
        );
        if (GraphLayout._hasOverlaps(nodesArr, minDistance) ||
            (avoidNodeEdges && GraphLayout._hasNodeEdgeOverlaps(
                nodesArr, attractionFirstIndexes, attractionSecondIndexes, nodeRadius
            ))) {
            // A very dense complete graph can keep pulling a tight cluster
            // together faster than the local collision solver can untangle
            // it. Use a spaced grid only for that unresolved case.
            const grid = GraphLayout._makeInitialGrid(nodesArr.length, width, height, minDistance);
            for (let gridIndex = 0; gridIndex < nodesArr.length; gridIndex++) {
                const node = nodesArr[placementOrder[gridIndex]];
                node.x = grid.positions[gridIndex].x;
                node.y = grid.positions[gridIndex].y;
            }
            if (avoidNodeEdges) GraphLayout._resolveNodeAndEdgeOverlaps(
                nodesArr, attractionFirstIndexes, attractionSecondIndexes,
                nodeRadius, minDistance, degrees, repairPasses
            );
            // Edge avoidance can nudge nearby circles back into each other.
            // Finish with a dedicated spacing pass so the fallback layout
            // always preserves the node clearance even when edge constraints
            // remain difficult to satisfy together.
            GraphLayout._resolveOverlaps(
                nodesArr, minDistance, degrees, Math.max(repairPasses, 160)
            );
            if (avoidNodeEdges && nodesArr.length <= 32 && GraphLayout._hasNodeEdgeOverlaps(
                nodesArr, attractionFirstIndexes, attractionSecondIndexes, nodeRadius
            )) {
                // On a convex polygon every nonincident chord stays away from
                // the other vertices. Give its closest chord (between the two
                // neighboring vertices) enough clearance for the node circle.
                const angle = 2 * Math.PI / nodesArr.length;
                const radius = Math.max(
                    (nodeRadius + 15) / (1 - Math.cos(angle)),
                    minDistance / (2 * Math.sin(angle / 2))
                );
                const radiusX = Math.max(radius, (width - margin * 2) / 2);
                const radiusY = Math.max(radius, (height - margin * 2) / 2);
                for (let index = 0; index < nodesArr.length; index++) {
                    const node = nodesArr[placementOrder[index]];
                    const phase = index * angle - Math.PI / 2;
                    node.x = margin + radiusX + Math.cos(phase) * radiusX;
                    node.y = margin + radiusY + Math.sin(phase) * radiusY;
                }
            }
            return GraphLayout._ensureBounds(nodesArr, margin, width, height);
        }
        if (options.preservePositions) {
            return GraphLayout._ensureBounds(nodesArr, margin, width, height);
        }
        return GraphLayout._normalizeAndMeasure(nodesArr, margin, width, height);
    }

    /**
     * Structure-aware initial layout (trees, paths, cycles, DAGs, bipartite,
     * stress for general graphs; components packed side by side), followed
     * by the shared collision / node-edge clearance polish.
     */
    static _structuredLayout(nodes, nodesArr, edges, topology, opts) {
        const { nodeRadius, minDistance, avoidNodeEdges, width, height } = opts;
        const { attractionFirstIndexes, attractionSecondIndexes, degrees } = topology;
        const count = nodesArr.length;
        let maxLabel = 0;
        for (const edge of edges) {
            if (edge.w != null && edge.w !== '') {
                maxLabel = Math.max(maxLabel, Math.min(12, String(edge.w).length));
            }
        }
        const baseLength = Math.max(minDistance * 1.75, nodeRadius * 2 + 44);
        const edgeLength = maxLabel
            ? Math.max(baseLength, nodeRadius * 2 + maxLabel * 7 + 30)
            : baseLength;
        const siblingSpacing = Math.max(minDistance + 16, edgeLength * 0.76,
            maxLabel ? 2 * (maxLabel * 7 + 16) : 0);

        let arcs = null;
        const indexOf = new Map();
        topology.nodeKeys.forEach((id, index) => indexOf.set(id, index));
        for (const edge of edges) {
            if (!(edge.directed || opts.directed) || edge.u === edge.v) continue;
            const from = indexOf.get(edge.u), to = indexOf.get(edge.v);
            if (from === undefined || to === undefined) continue;
            (arcs ||= []).push([from, to]);
        }
        const { xs, ys } = computeAutoLayout(count, attractionFirstIndexes, attractionSecondIndexes, {
            edgeLength, minDistance, siblingSpacing, aspectRatio: opts.aspectRatio, arcs, freeTrees: opts.freeTrees
        });
        for (let index = 0; index < count; index++) {
            const node = nodesArr[index];
            node.x = xs[index];
            node.y = ys[index];
        }

        // Polish: structured layouts rarely need it, but stress layouts of
        // dense graphs and big leaf fans can leave a few close pairs.
        const margin = nodeRadius + 4;
        // Only the coarse work here: the passes after it move nodes again and end with a full one.
        GraphLayout._resolveOverlaps(nodesArr, minDistance, degrees, 40);
        // Dense neighborhoods can squeeze adjacent nodes until their edge is
        // hidden between the circles; keep every edge visibly long.
        GraphLayout._enforceEdgeLength(nodesArr, attractionFirstIndexes, attractionSecondIndexes,
            Math.max(minDistance + 14, nodeRadius * 2 + 26), degrees, minDistance);
        const edgeChecks = count * attractionFirstIndexes.length;
        if (avoidNodeEdges && edgeChecks <= 40_000 && GraphLayout._hasNodeEdgeOverlaps(
            nodesArr, attractionFirstIndexes, attractionSecondIndexes, nodeRadius
        )) {
            GraphLayout._resolveNodeAndEdgeOverlaps(
                nodesArr, attractionFirstIndexes, attractionSecondIndexes,
                nodeRadius, minDistance, degrees, Math.min(120, Math.max(24, count))
            );
            GraphLayout._resolveOverlaps(nodesArr, minDistance, degrees, 200);
            GraphLayout._enforceEdgeLength(nodesArr, attractionFirstIndexes, attractionSecondIndexes,
                Math.max(minDistance + 14, nodeRadius * 2 + 26), degrees, minDistance);
            // Small graphs only: the clearance-safe polygon grows quickly
            // with n and would blow larger drawings up.
            if (count <= 12 && GraphLayout._hasNodeEdgeOverlaps(
                nodesArr, attractionFirstIndexes, attractionSecondIndexes, nodeRadius
            )) {
                // A convex polygon keeps every chord clear of the other nodes.
                const angle = 2 * Math.PI / count;
                const radius = Math.max(
                    (nodeRadius + 15) / (1 - Math.cos(angle)),
                    minDistance / (2 * Math.sin(angle / 2)),
                    edgeLength / (2 * Math.sin(angle / 2))
                );
                for (let index = 0; index < count; index++) {
                    const phase = index * angle - Math.PI / 2;
                    nodesArr[index].x = Math.cos(phase) * radius;
                    nodesArr[index].y = Math.sin(phase) * radius;
                }
            }
        }
        if (GraphLayout._hasOverlaps(nodesArr, minDistance)) {
            GraphLayout._resolveOverlaps(nodesArr, minDistance, degrees,
                Math.min(1000, Math.max(160, count * 2)));
        }
        return GraphLayout._normalizeAndMeasure(nodesArr, margin, width, height);
    }

    /** Push apart adjacent nodes closer than `minLength`, then re-separate circles. */
    static _enforceEdgeLength(nodes, firstIndexes, secondIndexes, minLength, degrees, minDistance) {
        if (!firstIndexes.length || nodes.length * firstIndexes.length > 4_000_000) return;
        for (let pass = 0; pass < 10; pass++) {
            let moved = false;
            for (let edge = 0; edge < firstIndexes.length; edge++) {
                const a = nodes[firstIndexes[edge]], b = nodes[secondIndexes[edge]];
                let dx = b.x - a.x, dy = b.y - a.y;
                let length = Math.hypot(dx, dy);
                if (length >= minLength - 0.5) continue;
                if (length < 1e-6) {
                    [dx, dy] = GraphLayout._stableDirection(firstIndexes[edge], secondIndexes[edge], 1);
                    length = 1;
                }
                const mobilityA = 1 / (1 + degrees[firstIndexes[edge]]);
                const mobilityB = 1 / (1 + degrees[secondIndexes[edge]]);
                const push = (minLength - length) / (mobilityA + mobilityB);
                a.x -= dx / length * push * mobilityA; a.y -= dy / length * push * mobilityA;
                b.x += dx / length * push * mobilityB; b.y += dy / length * push * mobilityB;
                moved = true;
            }
            if (!moved) break;
            GraphLayout._resolveOverlaps(nodes, minDistance, degrees, 6);
        }
        GraphLayout._resolveOverlaps(nodes, minDistance, degrees);
    }

    static _fitArea(count, width, height, minDistance, requestedAspectRatio) {
        // Keep the grid shape tied to the requested outer frame. Recomputing
        // the ratio from the expanded content area feeds the grid's rounded
        // row/column counts back into the next resize and can make repeated
        // shrink operations drift toward an extremely wide or tall frame.
        const aspectRatio = Number.isFinite(requestedAspectRatio) && requestedAspectRatio > 0
            ? requestedAspectRatio
            : width / height;
        const columns = Math.max(1, Math.ceil(Math.sqrt(count * aspectRatio)));
        const rows = Math.ceil(count / columns);
        return {
            width: Math.max(width, columns * minDistance),
            height: Math.max(height, rows * minDistance)
        };
    }

    static _makeInitialGrid(count, width, height, minDistance) {
        const aspectRatio = width / height;
        const columns = Math.max(1, Math.ceil(Math.sqrt(count * aspectRatio)));
        const rows = Math.ceil(count / columns);
        const spacingX = Math.max(minDistance, width / columns);
        const spacingY = Math.max(minDistance, height / rows);
        const gridWidth = spacingX * columns;
        const gridHeight = spacingY * rows;
        const left = (width - gridWidth) / 2 + spacingX / 2;
        const top = (height - gridHeight) / 2 + spacingY / 2;
        const positions = Array.from({ length: count }, (_, index) => ({
            x: left + (index % columns) * spacingX,
            y: top + Math.floor(index / columns) * spacingY
        }));
        const centerX = width / 2;
        const centerY = height / 2;
        positions.sort((first, second) => {
            const firstDistance = (first.x - centerX) ** 2 + (first.y - centerY) ** 2;
            const secondDistance = (second.x - centerX) ** 2 + (second.y - centerY) ** 2;
            return firstDistance - secondDistance || first.y - second.y || first.x - second.x;
        });
        return { positions };
    }

    /**
     * Resolve circle collisions with a spatial hash. Rebuilding the grid on
     * each pass keeps each node's candidate set local while nodes are moved.
     */
    static _resolveOverlaps(nodes, minDistance, degrees = null, requestedPasses = null) {
        const count = nodes.length;
        const minDistanceSquared = minDistance * minDistance;
        const cellSize = minDistance;
        // Large force simulations can leave a few hundred close pairs behind.
        // A fixed 40 passes sent many 250+ node graphs back to the fallback
        // grid even when local separation was converging. Scale the budget
        // with graph size, with a cap to keep dense inputs responsive.
        const passes = Number.isFinite(requestedPasses)
            ? Math.max(0, Math.floor(requestedPasses))
            : Math.min(1000, Math.max(40, count * 2));
        const cellXs = new Int32Array(count);
        const cellYs = new Int32Array(count);
        const mobilities = new Float64Array(count);
        for (let index = 0; index < count; index++) {
            mobilities[index] = degrees ? 1 / (1 + degrees[index]) : 1;
        }
        // Allocation-free spatial hash: a bucket head per hashed cell plus a
        // per-node "next" link. Lists are built in ascending index order and
        // filtered by exact cell, so hash collisions never pair far nodes.
        let tableSize = 16;
        while (tableSize < count * 2) tableSize <<= 1;
        const mask = tableSize - 1;
        const heads = new Int32Array(tableSize);
        const links = new Int32Array(count);
        const hashCell = (x, y) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) & mask;

        for (let pass = 0; pass < passes; pass++) {
            heads.fill(-1);
            for (let index = count - 1; index >= 0; index--) {
                const node = nodes[index];
                const cellX = Math.floor(node.x / cellSize);
                const cellY = Math.floor(node.y / cellSize);
                cellXs[index] = cellX;
                cellYs[index] = cellY;
                const bucket = hashCell(cellX, cellY);
                links[index] = heads[bucket];
                heads[bucket] = index;
            }

            let resolvedAny = false;
            for (let firstIndex = 0; firstIndex < count; firstIndex++) {
                const first = nodes[firstIndex];
                const cellX = cellXs[firstIndex];
                const cellY = cellYs[firstIndex];
                for (let offsetY = -1; offsetY <= 1; offsetY++) {
                    for (let offsetX = -1; offsetX <= 1; offsetX++) {
                        const targetX = cellX + offsetX, targetY = cellY + offsetY;
                        for (let secondIndex = heads[hashCell(targetX, targetY)]; secondIndex >= 0;
                            secondIndex = links[secondIndex]) {
                            if (secondIndex <= firstIndex ||
                                cellXs[secondIndex] !== targetX || cellYs[secondIndex] !== targetY) continue;
                            const second = nodes[secondIndex];
                            let dx = second.x - first.x;
                            let dy = second.y - first.y;
                            let distanceSquared = dx * dx + dy * dy;
                            if (distanceSquared >= minDistanceSquared) continue;

                            if (distanceSquared < 1e-8) {
                                [dx, dy] = GraphLayout._stableDirection(firstIndex, secondIndex, 1);
                                distanceSquared = 1;
                            }
                            const distance = Math.sqrt(distanceSquared);
                            // Slight over-relaxation clears crowded clusters
                            // faster. High-degree nodes get less mobility so
                            // collision repair keeps graph hubs near the center.
                            const correction = (minDistance - distance + 0.01) * 1.2;
                            const firstMobility = mobilities[firstIndex];
                            const secondMobility = mobilities[secondIndex];
                            const mobilityTotal = firstMobility + secondMobility;
                            const firstPush = correction * firstMobility / mobilityTotal;
                            const secondPush = correction * secondMobility / mobilityTotal;
                            first.x -= dx / distance * firstPush;
                            first.y -= dy / distance * firstPush;
                            second.x += dx / distance * secondPush;
                            second.y += dy / distance * secondPush;
                            resolvedAny = true;
                        }
                    }
                }
            }
            if (!resolvedAny) break;
        }
    }

    static _hasOverlaps(nodes, minDistance) {
        const minDistanceSquared = minDistance * minDistance - 1e-6;
        if (nodes.some(node => !Number.isFinite(node.x) || !Number.isFinite(node.y))) {
            return true;
        }
        for (let first = 0; first < nodes.length; first++) {
            for (let second = first + 1; second < nodes.length; second++) {
                const dx = nodes[second].x - nodes[first].x;
                const dy = nodes[second].y - nodes[first].y;
                if (dx * dx + dy * dy < minDistanceSquared) return true;
            }
        }
        return false;
    }

    static _hasNodeEdgeOverlaps(nodes, firstIndexes, secondIndexes, nodeRadius) {
        return forEachNodeEdgeConflict(nodes, firstIndexes, secondIndexes, nodeRadius);
    }

    static _resolveNodeEdgeOverlaps(nodes, firstIndexes, secondIndexes, nodeRadius, requestedPasses = 4) {
        const passes = Math.max(0, Math.floor(requestedPasses));
        const clearance = nodeRadius + 14;
        for (let pass = 0; pass < passes; pass++) {
            let moved = false;
            forEachNodeEdgeConflict(nodes, firstIndexes, secondIndexes, nodeRadius,
                (node, normalX, normalY, distance) => {
                    const correction = clearance - distance + 0.5;
                    node.x += normalX * correction;
                    node.y += normalY * correction;
                    moved = true;
                });
            if (!moved) break;
        }
    }

    static _resolveNodeAndEdgeOverlaps(
        nodes, firstIndexes, secondIndexes, nodeRadius, minDistance, degrees, collisionPasses
    ) {
        const pairs = nodes.length * firstIndexes.length;
        if (!pairs || pairs > MAX_NODE_EDGE_CHECKS) return;
        // Small diagrams get several repair rounds. Bound the total work on
        // large graphs so each pointer move cannot repeat a full V×E scan
        // eight times; the final spacing pass still separates node circles.
        const passes = Math.max(1, Math.min(8, Math.floor(400_000 / pairs)));
        for (let pass = 0; pass < passes; pass++) {
            GraphLayout._resolveNodeEdgeOverlaps(
                nodes, firstIndexes, secondIndexes, nodeRadius, 1
            );
            GraphLayout._resolveOverlaps(nodes, minDistance, degrees, collisionPasses);
            if (!GraphLayout._hasOverlaps(nodes, minDistance) &&
                !GraphLayout._hasNodeEdgeOverlaps(nodes, firstIndexes, secondIndexes, nodeRadius)) {
                break;
            }
        }
    }

    static hasOverlaps(nodes, minDistance) {
        const nodeList = nodes instanceof Map ? Array.from(nodes.values()) : nodes;
        return GraphLayout._hasOverlaps(nodeList, minDistance);
    }

    static hasNodeEdgeOverlaps(nodes, edges, nodeRadius = 20) {
        const nodeMap = nodes instanceof Map
            ? nodes
            : new Map(nodes.map((node, index) => [String(index), node]));
        const nodesArr = Array.from(nodeMap.values());
        if (nodesArr.length < 3 || !edges?.length) return false;
        const topology = getGraphTopology(nodeMap, nodesArr, edges);
        return GraphLayout._hasNodeEdgeOverlaps(
            nodesArr,
            topology.attractionFirstIndexes,
            topology.attractionSecondIndexes,
            nodeRadius
        );
    }

    static _normalizeAndMeasure(nodes, margin, minimumWidth, minimumHeight) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const node of nodes) {
            minX = Math.min(minX, node.x);
            minY = Math.min(minY, node.y);
            maxX = Math.max(maxX, node.x);
            maxY = Math.max(maxY, node.y);
        }
        const width = Math.max(minimumWidth, maxX - minX + margin * 2);
        const height = Math.max(minimumHeight, maxY - minY + margin * 2);
        const offsetX = (width - (maxX - minX)) / 2 - minX;
        const offsetY = (height - (maxY - minY)) / 2 - minY;
        for (const node of nodes) {
            node.x += offsetX;
            node.y += offsetY;
        }
        return {
            width,
            height
        };
    }

    static _ensureBounds(nodes, margin, minimumWidth, minimumHeight) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const node of nodes) {
            minX = Math.min(minX, node.x);
            minY = Math.min(minY, node.y);
            maxX = Math.max(maxX, node.x);
            maxY = Math.max(maxY, node.y);
        }
        const offsetX = Math.max(0, margin - minX);
        const offsetY = Math.max(0, margin - minY);
        for (const node of nodes) {
            node.x += offsetX;
            node.y += offsetY;
        }
        return {
            width: Math.max(minimumWidth, maxX + offsetX + margin),
            height: Math.max(minimumHeight, maxY + offsetY + margin)
        };
    }

    static _stableDirection(firstIndex, secondIndex, magnitude) {
        // Antisymmetric, stable direction for a coincident node pair.
        const lowIndex = Math.min(firstIndex, secondIndex);
        const highIndex = Math.max(firstIndex, secondIndex);
        const seed = Math.imul(lowIndex + 1, 73856093) ^ Math.imul(highIndex + 1, 19349663);
        const angle = ((seed >>> 0) / 0x100000000) * Math.PI * 2;
        const sign = firstIndex <= secondIndex ? 1 : -1;
        return [Math.cos(angle) * magnitude * sign, Math.sin(angle) * magnitude * sign];
    }
}
