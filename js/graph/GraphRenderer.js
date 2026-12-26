/**
 * GraphRenderer — draws graph nodes and edges on canvas.
 *
 * Drawing is batched: all regular edges are stroked as one path, arrowheads
 * filled as one path and node circles filled/stroked together, so a 500-node
 * graph costs a handful of canvas state changes per frame. Edge lane offsets,
 * resolved endpoints and loop neighbors are cached per edge array and only
 * rebuilt when the topology changes; positions are read live so dragging
 * nodes needs no invalidation.
 */
import { drawCanvasCellText, getNodeTextBounds, layoutCanvasCellText } from '../core/CanvasTextFit.js';
import { getLocalViewport, intersectsViewport } from '../canvas/Viewport.js';
import { RANGE_ROWS, rangeLabelSizes, splitRangeLabel } from './StructureGenerators.js';

/**
 * Maximum number of visibly separate lanes drawn for edges that share the same
 * node pair (and direction). Further parallel edges are merged into the last
 * lane, which is drawn once with a "xN" count label. This bounds both the
 * drawing cost and the size of the graph's rendered bounds.
 */
export const MAX_PARALLEL_EDGE_LANES = 16;
/** Font of edge weight labels (exported for tests and external tools). */
export const EDGE_LABEL_FONT = '11px Consolas, monospace';
const NODE_FONT_FAMILY = 'Consolas, monospace';
const LANE_SPACING = 12;
const WEIGHTED_LANE_SPACING = 22;
const LABEL_HEIGHT = 16;
const LABEL_PAD_X = 4;
const SELECTED_COLOR = 'hsl(210, 85%, 62%)';
const SELECTED_FILL = 'hsl(210, 45%, 26%)';
const SELECTED_TEXT = 'hsl(210, 90%, 92%)';
const NODE_FILL = '#262626';
const NOTE_FONT = '11px Consolas, monospace';
const NOTE_COLOR = '#ffd98a';
const LABEL_BACKGROUND = 'rgba(30, 30, 30, 0.94)';
const EDGE_ALPHA = 0.6;
const ARROW_ALPHA = 0.9;
// Edges stroked per canvas call. Small batches keep the state setup shared
// while avoiding the cost rasterizers pay to stroke one huge self-crossing
// path (which can be 10x slower than many short strokes).
const EDGE_BATCH = 1;
const SHAPE_BATCH = 16;

const edgeMetadataCache = new WeakMap();
const edgeLabelWidthCaches = new WeakMap();
// Last drawn (collision-resolved) label positions per edge array, in local
// coordinates, so clicking a label that slid along its edge still hits it.
const labelPositionCache = new WeakMap();

function getEdgeLabelWidthCache(ctx) {
    let cache = edgeLabelWidthCaches.get(ctx);
    if (!cache) {
        cache = new Map();
        edgeLabelWidthCaches.set(ctx, cache);
    }
    return cache;
}

function getEdgeMetadata(nodes, edges, directed) {
    const cached = edgeMetadataCache.get(edges);
    if (cached && cached.nodes === nodes && cached.directed === directed &&
        cached.sources.length === edges.length && cached.nodeRefs.length === nodes.size) {
        let isCurrent = true;
        let nodeIndex = 0;
        for (const [id, node] of nodes) {
            if (cached.nodeKeys[nodeIndex] !== id || cached.nodeRefs[nodeIndex] !== node) {
                isCurrent = false;
                break;
            }
            nodeIndex++;
        }
        for (let index = 0; index < edges.length; index++) {
            if (!isCurrent) break;
            const edge = edges[index];
            if (cached.sources[index] !== edge.u ||
                cached.targets[index] !== edge.v || cached.edgeDirections[index] !== edge.directed ||
                cached.weightedEdges[index] !== (edge.w != null && edge.w !== '')) {
                isCurrent = false;
                break;
            }
        }
        if (isCurrent) return cached;
    }

    const laneCounts = new Map();
    const weightedGroups = new Set();
    const groupKeys = new Array(edges.length);
    const sourceNodes = new Array(edges.length);
    const targetNodes = new Array(edges.length);
    const edgeOrientations = new Int8Array(edges.length);
    const nodeKeys = [];
    const nodeRefs = [];
    for (const [id, node] of nodes) {
        nodeKeys.push(id);
        nodeRefs.push(node);
    }
    // Endpoint pairs are keyed numerically by node index (ids that name no
    // node get their own fresh index), which is much cheaper than string
    // keys on 100k-edge inputs and cannot collide for odd ids like "a->b".
    const indexOfId = new Map();
    for (let index = 0; index < nodeKeys.length; index++) indexOfId.set(String(nodeKeys[index]), index);
    const idIndex = id => {
        const key = String(id);
        let index = indexOfId.get(key);
        if (index === undefined) { index = indexOfId.size; indexOfId.set(key, index); }
        return index;
    };
    const PAIR = 1048576;
    const sourceIndexes = new Float64Array(edges.length);
    const targetIndexes = new Float64Array(edges.length);
    let hasDirectedEdges = directed;
    for (let index = 0; index < edges.length; index++) {
        const edge = edges[index];
        sourceNodes[index] = nodes.get(edge.u);
        targetNodes[index] = nodes.get(edge.v);
        const source = String(edge.u);
        const target = String(edge.v);
        edgeOrientations[index] = source <= target ? 1 : -1;
        const a = idIndex(source), b = idIndex(target);
        sourceIndexes[index] = a; targetIndexes[index] = b;
        const isDirected = edge.directed || directed;
        const low = isDirected || source <= target ? a : b;
        const high = isDirected || source <= target ? b : a;
        const key = (low * PAIR + high) * 2 + (isDirected ? 1 : 0);
        groupKeys[index] = key;
        laneCounts.set(key, (laneCounts.get(key) || 0) + 1);
        if (edge.w != null && edge.w !== '') weightedGroups.add(key);
        if (edge.directed) hasDirectedEdges = true;
    }

    const edgeOffsets = new Float64Array(edges.length);
    const edgeLaneIndices = new Uint32Array(edges.length);
    const edgeLaneCounts = new Uint32Array(edges.length);
    const edgeSpacings = new Float64Array(edges.length);
    // 1 = merged into a lane's representative edge (not drawn / not hit-tested)
    const edgeHidden = new Uint8Array(edges.length);
    // >1 only on the representative edge of a merged last lane
    const edgeMergedCounts = new Uint32Array(edges.length);
    const laneIndices = new Map();
    for (let index = 0; index < edges.length; index++) {
        const key = groupKeys[index];
        const rawLane = laneIndices.get(key) || 0;
        const totalCount = laneCounts.get(key);
        const visibleLanes = Math.min(totalCount, MAX_PARALLEL_EDGE_LANES);
        const laneIndex = Math.min(rawLane, MAX_PARALLEL_EDGE_LANES - 1);
        edgeLaneIndices[index] = laneIndex;
        edgeLaneCounts[index] = visibleLanes;
        edgeSpacings[index] = weightedGroups.has(key) ? WEIGHTED_LANE_SPACING : LANE_SPACING;
        edgeOffsets[index] = (laneIndex - (visibleLanes - 1) / 2) * edgeSpacings[index];
        if (rawLane >= MAX_PARALLEL_EDGE_LANES) edgeHidden[index] = 1;
        else if (rawLane === MAX_PARALLEL_EDGE_LANES - 1 && totalCount > MAX_PARALLEL_EDGE_LANES) {
            edgeMergedCounts[index] = totalCount - MAX_PARALLEL_EDGE_LANES + 1;
        }
        laneIndices.set(key, rawLane + 1);
    }

    let edgeSet = null;
    if (hasDirectedEdges) {
        edgeSet = new Set();
        for (let index = 0; index < edges.length; index++) {
            edgeSet.add(sourceIndexes[index] * PAIR + targetIndexes[index]);
        }
    }
    const edgeHasReverse = new Uint8Array(edges.length);
    if (edgeSet) {
        for (let index = 0; index < edges.length; index++) {
            const edge = edges[index];
            if ((edge.directed || directed) &&
                edgeSet.has(targetIndexes[index] * PAIR + sourceIndexes[index])) {
                edgeHasReverse[index] = 1;
            }
        }
    }

    // Self-loops point into the widest free angle around their node, so
    // remember each looped node's distinct neighbors.
    let loopNeighbors = null;
    for (let index = 0; index < edges.length; index++) {
        if (edges[index].u !== edges[index].v || !sourceNodes[index]) continue;
        (loopNeighbors ||= new Map()).set(sourceNodes[index], []);
    }
    if (loopNeighbors) {
        for (let index = 0; index < edges.length; index++) {
            const u = sourceNodes[index], v = targetNodes[index];
            if (!u || !v || u === v) continue;
            const fromU = loopNeighbors.get(u), fromV = loopNeighbors.get(v);
            if (fromU && !fromU.includes(v)) fromU.push(v);
            if (fromV && !fromV.includes(u)) fromV.push(u);
        }
    }

    const metadata = {
        loopNeighbors,
        nodes,
        directed,
        nodeKeys,
        nodeRefs,
        sourceNodes,
        targetNodes,
        edgeOffsets,
        edgeLaneIndices,
        edgeSpacings,
        edgeHidden,
        edgeMergedCounts,
        edgeLaneCounts,
        edgeOrientations,
        edgeHasReverse,
        sources: edges.map(edge => edge.u),
        targets: edges.map(edge => edge.v),
        edgeDirections: edges.map(edge => edge.directed),
        weightedEdges: edges.map(edge => edge.w != null && edge.w !== '')
    };
    edgeMetadataCache.set(edges, metadata);
    return metadata;
}

function edgePath(u, v, radius, offset) {
    const dx = v.x - u.x, dy = v.y - u.y;
    const length = Math.hypot(dx, dy) || 1;
    const ux = dx / length, uy = dy / length;
    if (Math.abs(offset) < 1e-6) {
        const trim = Math.min(radius, length / 2);
        return { sx: u.x + ux * trim, sy: u.y + uy * trim,
            ex: v.x - ux * trim, ey: v.y - uy * trim, cx: null, cy: null,
            labelX: (u.x + v.x) / 2, labelY: (u.y + v.y) / 2, angle: Math.atan2(dy, dx) };
    }
    const cx = (u.x + v.x) / 2 - uy * offset * 2;
    const cy = (u.y + v.y) / 2 + ux * offset * 2;
    const fromLength = Math.hypot(cx - u.x, cy - u.y) || 1;
    const toLength = Math.hypot(cx - v.x, cy - v.y) || 1;
    const sx = u.x + (cx - u.x) / fromLength * radius;
    const sy = u.y + (cy - u.y) / fromLength * radius;
    const ex = v.x + (cx - v.x) / toLength * radius;
    const ey = v.y + (cy - v.y) / toLength * radius;
    return { sx, sy, ex, ey, cx, cy, labelX: (sx + 2 * cx + ex) / 4,
        labelY: (sy + 2 * cy + ey) / 4, angle: Math.atan2(ey - cy, ex - cx) };
}

function pointOnEdge(path, t) {
    const a = (1 - t) ** 2, b = 2 * (1 - t) * t, c = t * t;
    return { x: a * path.sx + b * path.cx + c * path.ex,
        y: a * path.sy + b * path.cy + c * path.ey };
}

function pathOffset(metadata, index, edge, directed) {
    if (edge.directed || directed) {
        // Keep every lane of each direction on its own side. Centering both
        // groups around +10 lets the outer lanes cross into the reverse group.
        return metadata.edgeHasReverse[index]
            ? Math.max(10, metadata.edgeSpacings[index] / 2) +
                metadata.edgeLaneIndices[index] * metadata.edgeSpacings[index]
            : metadata.edgeOffsets[index];
    }
    return metadata.edgeOffsets[index] * metadata.edgeOrientations[index];
}

/**
 * Radius, center and entry/exit angles of a self-loop drawn on `node`.
 * Several loops on one node fan out around the free direction instead of
 * nesting, so each keeps its own clear tip for its label.
 */
function loopGeometry(metadata, index, node, r) {
    const lane = metadata.edgeLaneIndices[index];
    const lanes = metadata.edgeLaneCounts[index] || 1;
    const loopR = Math.max(10, r * 0.7);
    const centerDistance = r + loopR * 0.45;
    const step = Math.min(0.8, (Math.PI * 1.6) / lanes);
    const angle = loopDirection(metadata.loopNeighbors?.get(node), node) +
        (lane - (lanes - 1) / 2) * step;
    const cx = node.x + Math.cos(angle) * centerDistance;
    const cy = node.y + Math.sin(angle) * centerDistance;
    // Where the loop circle crosses the node rim, seen from the loop center.
    const cosPhi = (centerDistance * centerDistance + loopR * loopR - r * r) /
        (2 * centerDistance * loopR);
    const phi = Math.acos(Math.max(-1, Math.min(1, cosPhi)));
    const start = angle + Math.PI + phi;
    const end = angle + Math.PI - phi + Math.PI * 2;
    const reach = centerDistance + loopR;
    return { cx, cy, loopR, start, end, angle,
        labelX: node.x + Math.cos(angle) * (reach + 11),
        labelY: node.y + Math.sin(angle) * (reach + 11) };
}

/** Middle of the widest angular gap between a node's neighbors (default: up). */
function loopDirection(neighbors, node) {
    if (!neighbors?.length) return -Math.PI / 2;
    const angles = [];
    for (const other of neighbors) {
        const dx = other.x - node.x, dy = other.y - node.y;
        if (dx || dy) angles.push(Math.atan2(dy, dx));
    }
    if (!angles.length) return -Math.PI / 2;
    angles.sort((a, b) => a - b);
    let best = -1, direction = -Math.PI / 2;
    for (let i = 0; i < angles.length; i++) {
        const a = angles[i];
        const b = i + 1 < angles.length ? angles[i + 1] : angles[0] + Math.PI * 2;
        // Prefer upward gaps on ties so loops read consistently.
        const gap = b - a + 1e-6 * -Math.sin((a + b) / 2);
        if (gap > best) { best = gap; direction = (a + b) / 2; }
    }
    return direction;
}

/** Fill shapes in moderate batches: fewer calls, no giant-path rasterizing. */
function fillInBatches(ctx, items, trace, stroke = false) {
    const batch = SHAPE_BATCH;
    for (let start = 0; start < items.length; start += batch) {
        ctx.beginPath();
        const end = Math.min(items.length, start + batch);
        for (let index = start; index < end; index++) trace(items[index], index);
        ctx.fill();
        if (stroke) stroke();
    }
}

/**
 * Keep edge-weight pills from covering each other: a label whose pill would
 * overlap one already placed slides along its own edge (t = 0.5 → 0.36 →
 * 0.64 → …) to the first free spot, or to the one where the least is covered.
 * It never slides under the node at an end. Labels are mutated in place.
 */
const LABEL_SLIDE_STEPS = [0.36, 0.64, 0.26, 0.74, 0.42, 0.58, 0.31, 0.69, 0.2, 0.8, 0.15, 0.85];
/** With more weights than this only the first six are tried: such a drawing is crowded anyway and has to stay fast. */
const MAX_THOROUGH_LABELS = 400;
function placeLabels(labels, widths) {
    if (labels.length < 2 || labels.length > 4000) return;
    const steps = labels.length > MAX_THOROUGH_LABELS ? LABEL_SLIDE_STEPS.slice(0, 6) : LABEL_SLIDE_STEPS;
    const cell = 48;
    const grid = new Map();
    /** The largest part of a placed pill that one here would cover; stops looking once it is `limit` or more. */
    const covered = (x, y, halfWidth, limit = Infinity) => {
        let most = 0;
        const halfHeight = LABEL_HEIGHT / 2 + 1;
        const x0 = Math.floor((x - halfWidth) / cell), x1 = Math.floor((x + halfWidth) / cell);
        const y0 = Math.floor((y - halfHeight) / cell), y1 = Math.floor((y + halfHeight) / cell);
        for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
            const bucket = grid.get(gx * 73856093 ^ gy * 19349663);
            if (!bucket) continue;
            for (const box of bucket) {
                const wide = box[2] + halfWidth - Math.abs(box[0] - x), high = box[3] + halfHeight - Math.abs(box[1] - y);
                if (wide > 0 && high > 0) most = Math.max(most, wide * high);
                if (most >= limit) return most;
            }
        }
        return most;
    };
    const insert = (x, y, halfWidth) => {
        const box = [x, y, halfWidth, LABEL_HEIGHT / 2 + 1];
        const x0 = Math.floor((x - halfWidth) / cell), x1 = Math.floor((x + halfWidth) / cell);
        const y0 = Math.floor((y - box[3]) / cell), y1 = Math.floor((y + box[3]) / cell);
        for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
            const key = gx * 73856093 ^ gy * 19349663;
            let bucket = grid.get(key);
            if (!bucket) grid.set(key, bucket = []);
            bucket.push(box);
        }
    };
    for (let index = 0; index < labels.length; index++) {
        const label = labels[index];
        const halfWidth = widths[index] / 2;
        const path = label[5];
        let least = path ? covered(label[0], label[1], halfWidth) : 0;
        if (least) {
            const length = Math.hypot(path.ex - path.sx, path.ey - path.sy);
            for (const t of steps) {
                if (Math.min(t, 1 - t) * length < halfWidth + 1) continue;
                const point = path.cx === null
                    ? { x: path.sx + (path.ex - path.sx) * t, y: path.sy + (path.ey - path.sy) * t }
                    : pointOnEdge(path, t);
                const x = point.x + label[6], y = point.y + label[7];
                const now = covered(x, y, halfWidth, least);
                if (now < least) { label[0] = x; label[1] = y; least = now; }
                if (!least) break;
            }
        }
        insert(label[0], label[1], halfWidth);
    }
}

function arrowSize(r) {
    return Math.max(8, Math.min(14, r * 0.55));
}

/** Notched arrowhead: tip, wing, notch, wing (4 points, filled by caller). */
function addArrowhead(ctx, tipX, tipY, dirX, dirY, length) {
    const half = length * 0.45;
    const baseX = tipX - dirX * length, baseY = tipY - dirY * length;
    const notchX = tipX - dirX * length * 0.72, notchY = tipY - dirY * length * 0.72;
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(baseX - dirY * half, baseY + dirX * half);
    ctx.lineTo(notchX, notchY);
    ctx.lineTo(baseX + dirY * half, baseY - dirX * half);
    ctx.closePath?.();
}

function nodeLabelFontSize(label, r) {
    const length = label.length;
    const base = r * 0.7;
    if (length <= 2) return base;
    if (length === 3) return r * 0.6;
    if (length === 4) return r * 0.5;
    return 0;   // fall back to the fitting text layout
}

/** How far a CSS line box has to be moved down so that its text falls on canvas text drawn at its middle. */
function middleOffset(ctx, font) {
    ctx.save();
    ctx.font = font;
    ctx.textBaseline = 'alphabetic';
    const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = ctx.measureText('0');
    ctx.textBaseline = 'middle';
    const above = ctx.measureText('0').fontBoundingBoxAscent;
    ctx.restore();
    return Number.isFinite(ascent + descent + above) ? (ascent + descent) / 2 - above : 0;
}

/**
 * How the label of a node is set, for the text box that takes its place while it is edited:
 * { fontSize, lineHeight, height, dy }, where `dy` is the middle of the text below the middle of the node.
 * `rangeOf`: only the value of a segment tree node is edited, its range stays below.
 */
export function nodeLabelMetrics(ctx, label, r, { labelFontSize, rangeSizes, rangeOf = null } = {}) {
    const oneRow = (fontSize, dy) => ({ fontSize, lineHeight: fontSize * 1.2, height: fontSize * 1.2,
        dy: dy + middleOffset(ctx, `${fontSize}px ${NODE_FONT_FAMILY}`) });
    if (rangeOf) {
        const own = rangeLabelSizes([{ value: label, range: rangeOf }], r).value;
        return oneRow(Math.min(own, rangeSizes?.value ?? own), r * RANGE_ROWS.value);
    }
    const size = /[\r\n]/.test(label) ? 0 : nodeLabelFontSize(label, r);
    if (size) return oneRow(size, size * 0.06);
    const box = getNodeTextBounds(label, r), base = labelFontSize || r * 0.6;
    ctx.save();
    ctx.font = `${base}px ${NODE_FONT_FAMILY}`;
    const { fontSize, lineHeight, height } = layoutCanvasCellText(ctx, label, base, box.width, box.height);
    ctx.restore();
    return { fontSize, lineHeight, height, dy: 0 };
}

/** The same for the weight of an edge: { x, y } is its place without the element's offset, null while it is not drawn. */
export function edgeLabelMetrics(ctx, edges, index) {
    const placed = labelPositionCache.get(edges), at = placed?.length === edges.length * 2 ? index * 2 : NaN;
    const fontSize = Number.parseFloat(EDGE_LABEL_FONT);
    return {
        place: Number.isFinite(placed?.[at]) ? { x: placed[at], y: placed[at + 1] } : null,
        fontSize, lineHeight: LABEL_HEIGHT, height: LABEL_HEIGHT, dy: 0.5 + middleOffset(ctx, EDGE_LABEL_FONT)
    };
}

/** The colour a node's label is drawn in. */
export function nodeLabelColor(node, color, overlay) {
    if (node.selected) return SELECTED_TEXT;
    return (overlay ? overlay.nodes.get(node.id)?.color : node.mark) ? '#ffffff' : color;
}

function viewScale(ctx) {
    const t = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
    return t ? Math.hypot(t.a, t.b) || 1 : 1;
}

function addTo(groups, key, item) {
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
}

function addRoundRect(ctx, x, y, w, h, radius) {
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, radius);
    else ctx.rect?.(x, y, w, h);
}

export class GraphRenderer {
    /** Bounds include the visible lanes, self-loops, and their weight labels. */
    static getContentBounds(nodes, edges, opts = {}) {
        if (!nodes.size) return null;
        const r = opts.nodeRadius || 20;
        const directed = opts.directed || false;
        const metadata = getEdgeMetadata(nodes, edges, directed);
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const include = (x, y, rx = 0, ry = rx) => {
            minX = Math.min(minX, x - rx); minY = Math.min(minY, y - ry);
            maxX = Math.max(maxX, x + rx); maxY = Math.max(maxY, y + ry);
        };
        for (const node of nodes.values()) {
            include(node.x, node.y, r);
            if (node.nodeWeight != null && node.nodeWeight !== '') {
                include(node.x, node.y + r + 8, String(node.nodeWeight).length * 3.2 + 8, 8);
            }
        }
        for (let index = 0; index < edges.length; index++) {
            const edge = edges[index], u = metadata.sourceNodes[index], v = metadata.targetNodes[index];
            if (!u || !v || metadata.edgeHidden[index]) continue;
            let labelX, labelY;
            if (edge.u === edge.v) {
                const loop = loopGeometry(metadata, index, u, r);
                include(loop.cx, loop.cy, loop.loopR + 1);
                labelX = loop.labelX; labelY = loop.labelY;
            } else {
                const path = edgePath(u, v, r, pathOffset(metadata, index, edge, directed));
                include(path.sx, path.sy, 2); include(path.ex, path.ey, 2);
                if (path.cx !== null) {
                    for (const [s, c, e] of [[path.sx, path.cx, path.ex], [path.sy, path.cy, path.ey]]) {
                        const denominator = s - 2 * c + e;
                        const t = denominator ? (s - c) / denominator : -1;
                        if (t > 0 && t < 1) {
                            const point = pointOnEdge(path, t);
                            include(point.x, point.y, 2);
                        }
                    }
                }
                labelX = path.labelX; labelY = path.labelY;
            }
            const labelText = GraphRenderer._edgeLabelText(edge, metadata.edgeMergedCounts[index]);
            if (labelText) {
                include(labelX, labelY, labelText.length * 3.4 + LABEL_PAD_X + 2, LABEL_HEIGHT / 2 + 1);
            }
        }
        return { minX, minY, maxX, maxY };
    }

    /**
     * Draw the entire graph.
     * @param {CanvasRenderingContext2D} ctx
     * @param {Map<string, {id, x, y, label, nodeWeight}>} nodes
     * @param {Array<{u, v, w?, directed}>} edges
     * @param {Object} opts - { nodeRadius, color, offsetX, offsetY, opacity, directed, overlay, labelFontSize, rangeSizes, editing }
     *   `labelFontSize` gives labels of several rows one size; without it each fills its circle. `rangeSizes`
     *   does the same for the value and the range of segment tree nodes.
     *   `editing`: { node } or { edge, text }, a text box on the board stands in for that value.
     *   Nodes and edges may carry a `mark` (hex colour). An overlay replaces the marks while an algorithm
     *   is stepped through: { nodes: Map(id → { color?, note? }), edges: Map(index → color) }.
     */
    static draw(ctx, nodes, edges, opts = {}) {
        const r = opts.nodeRadius || 20;
        const color = opts.color || '#e0e0e0';
        const ox = opts.offsetX || 0;
        const oy = opts.offsetY || 0;
        const opacity = opts.opacity ?? 1;
        const directed = opts.directed || false;
        const viewport = getLocalViewport(ctx, 16);
        // Level of detail: skip text when nodes are only a few pixels wide.
        const scale = viewScale(ctx);
        const drawText = r * scale >= 4;
        // Edge labels: skip once 11px text would be under ~5px on screen.
        const drawEdgeText = drawText && scale >= 0.45;
        // The element's stroke width (property panel) drives node borders;
        // edges are drawn a little thinner so circles stay dominant.
        const strokeWidth = Number.isFinite(opts.strokeWidth) && opts.strokeWidth > 0
            ? Math.min(12, opts.strokeWidth) : Math.max(1.5, Math.min(3, r * 0.1));
        const lineWidth = Math.max(1, strokeWidth * 0.8);
        const arrowLength = arrowSize(r) + Math.max(0, (opts.strokeWidth || 2) - 2) * 1.5;

        const metadata = getEdgeMetadata(nodes, edges, directed);
        const { sourceNodes, targetNodes } = metadata;
        const labelWidths = getEdgeLabelWidthCache(ctx);
        const labels = [];        // [x, y, text, selected]
        labels.editing = opts.editing?.edge === undefined ? null : opts.editing;
        const selectedEdges = [];
        const { overlay } = opts;
        labels.texts = overlay?.edgeTexts;
        const edgeMark = overlay ? index => overlay.edges.get(index) : index => edges[index].mark;
        const markedEdges = new Map();    // colour → edge indices

        // ── Pass 1: unselected edges, one shared style ─────────────────
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.globalAlpha = opacity * EDGE_ALPHA;
        const arrows = [];
        const batch = EDGE_BATCH;
        let pending = 0;
        ctx.beginPath();
        for (let index = 0; index < edges.length; index++) {
            const edge = edges[index];
            const u = sourceNodes[index], v = targetNodes[index];
            if (!u || !v || metadata.edgeHidden[index]) continue;
            if (edge.selected) { selectedEdges.push(index); continue; }
            const mark = edgeMark(index);
            if (mark) { addTo(markedEdges, mark, index); continue; }
            if (GraphRenderer._traceEdge(ctx, metadata, index, edge, u, v, r, ox, oy,
                directed, arrowLength, viewport, arrows, labels, drawEdgeText) && ++pending >= batch) {
                ctx.stroke();
                ctx.beginPath();
                pending = 0;
            }
        }
        if (pending) ctx.stroke();
        if (arrows.length) {
            ctx.fillStyle = color;
            ctx.globalAlpha = opacity * ARROW_ALPHA;
            fillInBatches(ctx, arrows, arrow => addArrowhead(ctx, ...arrow));
        }

        // ── Pass 2: marked and selected edges on top, one colour at a time ──────
        if (selectedEdges.length) markedEdges.set(SELECTED_COLOR, selectedEdges);
        for (const [markColor, indices] of markedEdges) {
            const markedArrows = [];
            ctx.beginPath();
            for (const index of indices) {
                GraphRenderer._traceEdge(ctx, metadata, index, edges[index],
                    sourceNodes[index], targetNodes[index], r, ox, oy, directed,
                    arrowLength, viewport, markedArrows, labels, drawEdgeText, indices === selectedEdges);
            }
            ctx.strokeStyle = markColor;
            ctx.lineWidth = lineWidth + (indices === selectedEdges ? 1.25 : 2);
            ctx.globalAlpha = opacity;
            ctx.stroke();
            if (markedArrows.length) {
                ctx.beginPath();
                for (const arrow of markedArrows) addArrowhead(ctx, ...arrow);
                ctx.fillStyle = markColor;
                ctx.fill();
            }
        }
        ctx.restore();

        // ── Pass 3: edge labels (pills above every line) ────────────────
        if (labels.length) {
            ctx.save();
            ctx.font = EDGE_LABEL_FONT;
            const widths = new Float64Array(labels.length);
            for (let index = 0; index < labels.length; index++) {
                widths[index] = Math.max(LABEL_HEIGHT,
                    GraphRenderer._labelWidth(ctx, labels[index][2], labelWidths) + LABEL_PAD_X * 2);
            }
            ctx.restore();
            placeLabels(labels, widths);
            // Remember where each label went so clicks on it hit its edge.
            let positions = labelPositionCache.get(edges);
            if (!positions || positions.length !== edges.length * 2) {
                positions = new Float64Array(edges.length * 2);
                labelPositionCache.set(edges, positions);
            }
            positions.fill(NaN);
            for (const label of labels) {
                positions[label[4] * 2] = label[0] - label[6];
                positions[label[4] * 2 + 1] = label[1] - label[7];
            }
            GraphRenderer._drawLabels(ctx, labels, color, opacity, labelWidths, widths);
        }

        // ── Pass 4: nodes ────────────────────────────────────────────────
        GraphRenderer._drawNodes(ctx, nodes, r, color, ox, oy, opacity, viewport, drawText, strokeWidth, overlay, opts);
        ctx.globalAlpha = 1;
    }

    /** Add one edge to the current path; queue its arrowhead and label. */
    static _traceEdge(ctx, metadata, index, edge, u, v, r, ox, oy, directed,
        arrowLength, viewport, arrows, labels, drawText, selected = false) {
        const isDirected = edge.directed || directed;
        // The pill of a weight that is being typed grows with it and is there before the first character.
        const labelText = !drawText ? '' : labels.editing?.edge === index ? labels.editing.text || ' '
            : labels.texts?.get(index) ?? GraphRenderer._edgeLabelText(edge, metadata.edgeMergedCounts[index]);
        if (edge.u === edge.v) {
            const loop = loopGeometry(metadata, index, u, r);
            const cx = loop.cx + ox, cy = loop.cy + oy;
            if (!intersectsViewport(viewport, cx - loop.loopR - 30, cy - loop.loopR - 30,
                cx + loop.loopR + 30, cy + loop.loopR + 30)) return false;
            const trim = isDirected ? arrowLength * 0.8 / loop.loopR : 0;
            ctx.moveTo(cx + Math.cos(loop.start) * loop.loopR, cy + Math.sin(loop.start) * loop.loopR);
            ctx.arc(cx, cy, loop.loopR, loop.start, loop.end - trim);
            if (isDirected) {
                const tipX = cx + Math.cos(loop.end) * loop.loopR;
                const tipY = cy + Math.sin(loop.end) * loop.loopR;
                // Aim the arrow along the chord of its last stretch of arc.
                const back = loop.end - arrowLength / loop.loopR;
                let dx = tipX - (cx + Math.cos(back) * loop.loopR);
                let dy = tipY - (cy + Math.sin(back) * loop.loopR);
                const length = Math.hypot(dx, dy) || 1;
                arrows.push([tipX, tipY, dx / length, dy / length, arrowLength]);
            }
            if (labelText) labels.push([loop.labelX + ox, loop.labelY + oy, labelText, selected, index, null, ox, oy]);
            return true;
        }
        const path = edgePath(u, v, r, pathOffset(metadata, index, edge, directed));
        const halfLabel = labelText ? labelText.length * 3.4 + 6 : 0;
        if (!intersectsViewport(viewport,
            Math.min(path.sx, path.ex, path.cx ?? path.sx, path.labelX - halfLabel) + ox,
            Math.min(path.sy, path.ey, path.cy ?? path.sy, path.labelY - 10) + oy,
            Math.max(path.sx, path.ex, path.cx ?? path.sx, path.labelX + halfLabel) + ox,
            Math.max(path.sy, path.ey, path.cy ?? path.sy, path.labelY + 10) + oy)) return false;
        let ex = path.ex, ey = path.ey;
        if (isDirected) {
            // Tangent at the end of the (possibly curved) edge.
            const fromX = path.cx === null ? path.sx : path.cx;
            const fromY = path.cy === null ? path.sy : path.cy;
            let dx = path.ex - fromX, dy = path.ey - fromY;
            const length = Math.hypot(dx, dy) || 1;
            dx /= length; dy /= length;
            arrows.push([path.ex + ox, path.ey + oy, dx, dy, arrowLength]);
            // Stop the line inside the arrowhead so its tip stays sharp.
            const visible = Math.hypot(path.ex - path.sx, path.ey - path.sy);
            const pull = Math.min(arrowLength * 0.7, visible * 0.5);
            ex -= dx * pull; ey -= dy * pull;
        }
        ctx.moveTo(path.sx + ox, path.sy + oy);
        if (path.cx === null) ctx.lineTo(ex + ox, ey + oy);
        else ctx.quadraticCurveTo(path.cx + ox, path.cy + oy, ex + ox, ey + oy);
        if (labelText) labels.push([path.labelX + ox, path.labelY + oy, labelText, selected, index, path, ox, oy]);
        return true;
    }

    static _drawNodes(ctx, nodes, r, color, ox, oy, opacity, viewport, drawText, borderWidth = 2, overlay = null, { labelFontSize = null, rangeSizes = null, editing = null } = {}) {
        const visible = [], marked = new Map();
        let selected = null;
        for (const node of nodes.values()) {
            const nx = node.x + ox, ny = node.y + oy;
            if (!intersectsViewport(viewport, nx - r - 4, ny - r - 4, nx + r + 4, ny + r + 22)) continue;
            const mark = overlay ? overlay.nodes.get(node.id)?.color : node.mark;
            if (node.selected) (selected ||= []).push(node);
            else {
                visible.push(node);
                if (mark) addTo(marked, mark, node);
            }
        }
        ctx.save();
        ctx.globalAlpha = opacity;
        const circles = (list, fill, stroke, width) => {
            if (!list.length) return;
            ctx.fillStyle = fill;
            ctx.strokeStyle = stroke;
            ctx.lineWidth = width;
            fillInBatches(ctx, list, node => {
                const nx = node.x + ox, ny = node.y + oy;
                ctx.moveTo(nx + r, ny);
                ctx.arc(nx, ny, r, 0, Math.PI * 2);
            }, () => ctx.stroke());
        };
        circles(visible, NODE_FILL, color, borderWidth);
        for (const [mark, list] of marked) {
            // A tinted disc on the opaque one, so edges below never show through.
            ctx.globalAlpha = opacity * 0.42;
            circles(list, mark, 'transparent', 0.01);
            ctx.globalAlpha = opacity;
            circles(list, 'transparent', mark, borderWidth + 1);
        }
        if (selected) circles(selected, SELECTED_FILL, SELECTED_COLOR, borderWidth + 1);
        if (drawText) {
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            let currentFont = '';
            const drawLabels = (list, fill) => {
                ctx.fillStyle = fill;
                for (const node of list) {
                    const nx = node.x + ox, ny = node.y + oy;
                    const label = String(node.label ?? node.id ?? '');
                    const ranged = splitRangeLabel(label), isEdited = editing?.node === node.id;
                    if (ranged) {
                        const sizes = rangeSizes || rangeLabelSizes([ranged], r);
                        ctx.textBaseline = 'middle';
                        ctx.font = `${sizes.value}px ${NODE_FONT_FAMILY}`;
                        if (!isEdited) ctx.fillText(ranged.value, nx, ny + r * RANGE_ROWS.value);
                        ctx.font = `${sizes.range}px ${NODE_FONT_FAMILY}`;
                        ctx.globalAlpha = opacity * 0.72;
                        ctx.fillText(ranged.range, nx, ny + r * RANGE_ROWS.range);
                        ctx.globalAlpha = opacity;
                        currentFont = '';
                        continue;
                    }
                    if (isEdited) continue;
                    const size = /[\r\n]/.test(label) ? 0 : nodeLabelFontSize(label, r);
                    if (size) {
                        const font = `${size.toFixed(1)}px ${NODE_FONT_FAMILY}`;
                        if (font !== currentFont) { ctx.font = font; currentFont = font; }
                        ctx.fillText(label, nx, ny + size * 0.06);
                    } else {
                        const box = getNodeTextBounds(label, r);
                        drawCanvasCellText(ctx, label, labelFontSize || r * 0.6, box.width, box.height, nx, ny);
                        ctx.textBaseline = 'middle';
                        currentFont = '';
                    }
                }
            };
            drawLabels(marked.size ? visible.filter(node => !(overlay ? overlay.nodes.get(node.id)?.color : node.mark)) : visible, color);
            for (const list of marked.values()) drawLabels(list, '#ffffff');
            if (selected) drawLabels(selected, SELECTED_TEXT);

            // Node weights sit just below their circle.
            ctx.font = '10px Consolas, monospace';
            ctx.textBaseline = 'top';
            ctx.fillStyle = '#9ad4ff';
            for (const list of selected ? [visible, selected] : [visible]) {
                for (const node of list) {
                    if (node.nodeWeight == null || node.nodeWeight === '') continue;
                    ctx.fillText(`w:${node.nodeWeight}`, node.x + ox, node.y + oy + r + 4);
                }
            }
            if (overlay) GraphRenderer._drawNotes(ctx, nodes, overlay.links, visible, r, ox, oy, overlay);
        }
        ctx.restore();
    }

    /** Distances and times of an algorithm: a small tag beside each node, where no edge leaves it. */
    static _drawNotes(ctx, nodes, edges, list, r, ox, oy, overlay) {
        const sides = overlay.noteSides ||= new Map();       // chosen once per step
        if (!sides.size && edges) {
            const angles = new Map();
            const add = (from, to) => {
                if (!angles.has(from.id)) angles.set(from.id, []);
                angles.get(from.id).push(Math.atan2(to.y - from.y, to.x - from.x));
            };
            for (const { u, v } of edges) {
                const a = nodes.get(u), b = nodes.get(v);
                if (a && b && a !== b) { add(a, b); add(b, a); }
            }
            const candidates = [-0.8, -2.34, 0.8, 2.34, -Math.PI / 2, Math.PI / 2];
            const gap = (x, y) => Math.abs(Math.atan2(Math.sin(x - y), Math.cos(x - y)));
            for (const [id, taken] of angles) {
                const room = angle => Math.min(1, ...taken.map(other => gap(angle, other)));
                sides.set(id, candidates.reduce((best, angle) => room(angle) > room(best) + 0.05 ? angle : best));
            }
        }
        ctx.font = NOTE_FONT;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const node of list) {
            const note = overlay.nodes.get(node.id)?.note;
            if (note === undefined || note === '') continue;
            const width = Math.max(18, ctx.measureText(note).width + 10);
            const angle = sides.get(node.id) ?? -0.8;
            const cx = node.x + ox + Math.cos(angle) * (r + 2 + (width / 2) * Math.abs(Math.cos(angle)));
            const x = cx - width / 2, y = node.y + oy + Math.sin(angle) * (r + 6);
            ctx.beginPath();
            addRoundRect(ctx, x, y - 8, width, 16, 8);
            ctx.fillStyle = 'rgba(20, 20, 20, 0.95)';
            ctx.fill();
            ctx.strokeStyle = 'rgba(255, 217, 138, 0.55)';
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.fillStyle = NOTE_COLOR;
            ctx.fillText(note, x + width / 2, y + 0.5);
        }
    }

    /** Label text for an edge: its weight plus a "xN" suffix for a merged lane. */
    static _edgeLabelText(edge, mergedCount = 0) {
        const weight = edge.w != null && edge.w !== '' ? String(edge.w) : '';
        if (!(mergedCount > 1)) return weight;
        return weight ? `${weight} ×${mergedCount}` : `×${mergedCount}`;
    }

    /** Measure a label once per context (digits repeat a lot in contest data). */
    static _labelWidth(ctx, label, widthCache) {
        let textWidth = widthCache?.get(label);
        if (textWidth === undefined) {
            textWidth = ctx.measureText(label).width;
            // Context-local and bounded so unique labels cannot accumulate.
            if (widthCache && widthCache.size < 4096) widthCache.set(label, textWidth);
        }
        return textWidth;
    }

    /** All label pills as one filled path, one border stroke, then the text. */
    static _drawLabels(ctx, labels, color, opacity, widthCache, measured = null) {
        ctx.save();
        ctx.font = EDGE_LABEL_FONT;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const widths = measured || new Float64Array(labels.length);
        let anySelected = false;
        for (let index = 0; index < labels.length; index++) {
            if (!measured) {
                widths[index] = Math.max(LABEL_HEIGHT,
                    GraphRenderer._labelWidth(ctx, labels[index][2], widthCache) + LABEL_PAD_X * 2);
            }
            if (labels[index][3]) anySelected = true;
        }
        const tracePill = (label, index) => {
            addRoundRect(ctx, label[0] - widths[index] / 2, label[1] - LABEL_HEIGHT / 2,
                widths[index], LABEL_HEIGHT, LABEL_HEIGHT / 2);
        };
        ctx.fillStyle = LABEL_BACKGROUND;
        ctx.lineWidth = 1;
        ctx.strokeStyle = color;
        fillInBatches(ctx, labels, tracePill, () => {
            ctx.globalAlpha = opacity * 0.4;
            ctx.stroke();
            ctx.globalAlpha = opacity;
        });
        if (anySelected) {
            ctx.beginPath();
            labels.forEach((label, index) => { if (label[3]) tracePill(label, index); });
            ctx.strokeStyle = SELECTED_COLOR;
            ctx.stroke();
        }
        ctx.globalAlpha = opacity;
        for (let index = 0; index < labels.length; index++) {
            const [x, y, text, selected, edge] = labels[index];
            if (labels.editing && labels.editing.edge === edge) continue;
            ctx.fillStyle = selected ? SELECTED_TEXT : color;
            ctx.fillText(text, x, y + 0.5);
        }
        ctx.restore();
    }

    /** One label pill; expects font/alignment already set by the caller. */
    static _drawLabelPill(ctx, x, y, label, color, widthCache = null) {
        GraphRenderer._drawLabels(ctx, [[x, y, label, false]], color, ctx.globalAlpha ?? 1, widthCache);
    }

    /** Compatibility wrapper for callers that draw a single edge label. */
    static _drawEdgeLabel(ctx, edge, x, y, color, alpha, widthCache = null, labelText = null) {
        const label = labelText ?? (edge.w == null || edge.w === '' ? '' : String(edge.w));
        if (!label) return;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.font = EDGE_LABEL_FONT;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        GraphRenderer._drawLabelPill(ctx, x, y, label, color, widthCache);
        ctx.restore();
    }

    /**
     * Hit test graph nodes.
     * @returns {Object|null} The node hit at (wx, wy).
     */
    static hitTestNode(nodes, wx, wy, opts = {}) {
        const r = opts.nodeRadius || 20;
        const ox = opts.offsetX || 0;
        const oy = opts.offsetY || 0;
        if (r < 0) return null;
        const radiusSquared = r * r;
        // Last drawn is on top: prefer the latest node on overlaps.
        let hit = null;
        for (const node of nodes.values()) {
            const dx = wx - (node.x + ox);
            const dy = wy - (node.y + oy);
            if (dx * dx + dy * dy <= radiusSquared) hit = node;
        }
        return hit;
    }

    /**
     * Hit test graph edges — wider tolerance for easy clicking.
     * Self-loops are hit-tested against their loop circle.
     * @returns {Object|null} The edge hit at (wx, wy).
     */
    static hitTestEdge(nodes, edges, wx, wy, opts = {}) {
        const r = opts.nodeRadius || 20;
        const ox = opts.offsetX || 0;
        const oy = opts.offsetY || 0;
        const tol = opts.tolerance || 12;
        if (tol < 0) return null;
        const directed = opts.directed || false;

        const metadata = getEdgeMetadata(nodes, edges, directed);
        const { sourceNodes, targetNodes } = metadata;
        let closestEdge = null;
        let closestDistance = tol;
        const px = wx - ox, py = wy - oy;
        const placedPositions = labelPositionCache.get(edges);
        const placed = placedPositions?.length === edges.length * 2 ? placedPositions : null;

        for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex++) {
            const e = edges[edgeIndex];
            const u = sourceNodes[edgeIndex];
            const v = targetNodes[edgeIndex];
            if (!u || !v || metadata.edgeHidden[edgeIndex]) continue;

            if (e.u === e.v) {
                const loop = loopGeometry(metadata, edgeIndex, u, r);
                const distance = Math.abs(Math.hypot(px - loop.cx, py - loop.cy) - loop.loopR);
                const labelDistance = GraphRenderer._labelHitDistance(e, metadata, edgeIndex,
                    px - loop.labelX, py - loop.labelY);
                const best = Math.min(distance, labelDistance);
                if (best < closestDistance) {
                    closestEdge = e;
                    closestDistance = best;
                    if (best === 0) return e;
                }
                continue;
            }

            const path = edgePath(u, v, r, pathOffset(metadata, edgeIndex, e, directed));
            const placedX = placed?.[edgeIndex * 2], placedY = placed?.[edgeIndex * 2 + 1];
            const hasPlaced = Number.isFinite(placedX) && Number.isFinite(placedY);
            const labelDistance = GraphRenderer._labelHitDistance(e, metadata, edgeIndex,
                px - (hasPlaced ? placedX : path.labelX), py - (hasPlaced ? placedY : path.labelY));
            if (labelDistance < closestDistance) {
                closestEdge = e;
                closestDistance = labelDistance;
                if (labelDistance === 0) return e;
            }
            const minX = Math.min(path.sx, path.ex, path.cx ?? path.sx) - tol;
            const maxX = Math.max(path.sx, path.ex, path.cx ?? path.sx) + tol;
            const minY = Math.min(path.sy, path.ey, path.cy ?? path.sy) - tol;
            const maxY = Math.max(path.sy, path.ey, path.cy ?? path.sy) + tol;
            if (px < minX || px > maxX || py < minY || py > maxY) continue;
            let distanceSquared;
            if (path.cx === null) {
                distanceSquared = _ptSegDistSquared(px, py, path.sx, path.sy, path.ex, path.ey);
            } else {
                distanceSquared = Infinity;
                const curvature = Math.hypot(path.sx - 2 * path.cx + path.ex, path.sy - 2 * path.cy + path.ey);
                const segments = Math.min(256, Math.max(12, Math.ceil(Math.sqrt(curvature / Math.max(0.1, tol)))));
                let previousX = path.sx, previousY = path.sy;
                for (let step = 1; step <= segments; step++) {
                    const point = pointOnEdge(path, step / segments);
                    distanceSquared = Math.min(distanceSquared,
                        _ptSegDistSquared(px, py, previousX, previousY, point.x, point.y));
                    previousX = point.x; previousY = point.y;
                }
            }
            if (distanceSquared < closestDistance * closestDistance) {
                closestEdge = e;
                closestDistance = Math.sqrt(distanceSquared);
                if (distanceSquared === 0) return e;
            }
        }
        return closestEdge;
    }

    /** 0 inside an edge's label pill, Infinity when it has no label. */
    static _labelHitDistance(edge, metadata, index, dx, dy) {
        const text = GraphRenderer._edgeLabelText(edge, metadata.edgeMergedCounts[index]);
        if (!text) return Infinity;
        const halfWidth = Math.max(LABEL_HEIGHT / 2, text.length * 3.3 + LABEL_PAD_X);
        const outsideX = Math.max(0, Math.abs(dx) - halfWidth);
        const outsideY = Math.max(0, Math.abs(dy) - LABEL_HEIGHT / 2);
        return Math.hypot(outsideX, outsideY);
    }
}

function _ptSegDistSquared(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) {
        const dx = px - x1;
        const dy = py - y1;
        return dx * dx + dy * dy;
    }
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const nearestX = x1 + t * dx;
    const nearestY = y1 + t * dy;
    const offsetX = px - nearestX;
    const offsetY = py - nearestY;
    return offsetX * offsetX + offsetY * offsetY;
}
