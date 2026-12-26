/**
 * GraphElement — every structure written as edges or parents: graphs and rooted trees alike.
 *
 * `layout` is how it is drawn: 'auto' (a forest hangs from its root, anything else is a graph),
 * 'tree' (always rooted) or 'general'. `rootId` is the root that the user or the text chose, or null for
 * the one that follows from the edges. Node positions belong to the element, so nodes can be dragged; `relayout()` resets them.
 */
import { i18n } from '../ui/I18n.js';
import { Element } from '../core/Element.js';
import { computeRootedLayout } from './GraphAutoLayout.js';
import { GraphLayout } from './GraphLayout.js';
import { GraphRenderer } from './GraphRenderer.js';
import { WORD_END_COLOR, rangeLabelSizes, readStructureSource, rowFontSize, splitRangeLabel } from './StructureGenerators.js';
import { STRUCTURE_FORMATS, describeStructure, parseStructure, structureToText } from './StructureInput.js';

/** Nodes closer than this are at the same place: no one put them there by hand. */
const STACKED_DISTANCE = 1;
export const GRAPH_LAYOUTS = ['auto', 'tree', 'general'];
const MAX_AUTO_ROW = 60;
const NODE_RADIUS = 20;

/** One key per edge: its ends, and how many edges between them come before it. */
function edgeKeys(edges) {
    const count = new Map();
    return edges.map(({ u, v }) => {
        const pair = `${u}\n${v}`, before = count.get(pair) || 0;
        count.set(pair, before + 1);
        return `${pair}\n${before}`;
    });
}

export class GraphElement extends Element {
    constructor(x = 0, y = 0) {
        super('graph', x, y, 400, 350);
        this.directed = false;
        this.zeroBased = false;
        this.inputFormat = 'auto';
        this.layout = 'auto';
        this.rootId = null;
        this.eulerTour = false;
        this.nodes = new Map();   // id → { id, x, y, label, nodeWeight }
        this.edges = [];          // [{ u, v, w?, directed }]
        this.nodeRadius = NODE_RADIUS;
        this.source = null;       // { kind, input, options } while it is a drawing of StructureGenerators.js
        this._layoutBaseWidth = this.width;
        this._layoutBaseHeight = this.height;
        this.inputText = '';
        this.label = 'Graph';
        this._nextNodeId = 1;
        this._facts = null;       // describeStructure() of the current nodes and edges
        this._eulerTimes = null;
        this._names = null;       // name in the source text → node id
        this.overlay = null;      // colours of an algorithm step (AlgorithmPlayer.js); never saved
        this._editedValue = null; // { node } or { edge, text } while that value is being typed on the board
    }

    /** Read `text` (see StructureInput.js) and rebuild. Returns an error message, or null. */
    buildFromText(text, { format = 'auto', directed, zeroBased, layout = this.layout, root = null } = {}) {
        const found = parseStructure(text, { format, directed, zeroBased, root });
        if (found?.error) return found.error;
        if (found?.format === 'values') return '這是一串數值，請改用「由數值建立」。';
        this.setStructure(found, { text, format, layout, root });
        return null;
    }

    /**
     * Take over a parsed structure (null = empty); names in it, `root` included, are those of the text.
     * Without a `root` the one that the text gives counts (a parent array, "N Q root").
     * A node keeps its id (lines on the board are attached to it) and its label for as long as the text
     * calls it the same, and positions are kept while the shape stays the same.
     *
     * With a `source` the structure is a generated one (StructureGenerators.js): it brings its own labels,
     * marks and node size, and its names are the node ids.
     */
    setStructure(found, { text = this.inputText, format = 'auto', layout = this.layout, root = null, eulerTour = this.eulerTour, source = null } = {}) {
        const generated = Boolean(this.source || source), hadWordEnds = this.source?.kind === 'trie';
        const previous = this.nodes, known = generated ? new Map([...this.nodes.keys()].map(id => [id, id])) : this.names;
        const shape = this._shapeKey(), top = this._topNode(), radius = this.nodeRadius;
        if (generated) this.nodeRadius = found?.nodeRadius ?? NODE_RADIUS;
        this.source = source;
        const names = new Map(), taken = new Set();
        for (const name of found?.nodes || []) if (known.has(name)) { names.set(name, known.get(name)); taken.add(known.get(name)); }
        for (const name of found?.nodes || []) {
            if (names.has(name)) continue;
            let id = name;
            while (taken.has(id)) id += "'";
            names.set(name, id);
            taken.add(id);
        }
        this._resizeInProgress = false;
        Object.assign(this, { inputText: String(text ?? ''), inputFormat: format, layout, rootId: names.get(root) ?? null,
            eulerTour: Boolean(eulerTour), directed: found?.directed ?? this.directed, zeroBased: found?.zeroBased ?? this.zeroBased });
        this.nodes = new Map((found?.nodes || []).map(name => {
            const id = names.get(name), old = previous.get(id);
            const label = generated ? found.labels?.get(name) ?? name : known.has(name) ? old.label : name;
            const mark = found.marks?.get(name) ?? (hadWordEnds && old?.mark === WORD_END_COLOR ? undefined : old?.mark);
            return [id, { id, x: old?.x ?? 0, y: old?.y ?? 0, label, nodeWeight: old?.nodeWeight ?? null, ...(mark && { mark }) }];
        }));
        const previousEdges = this.edges;
        this.edges = (found?.edges || []).map(({ u, v, w }) => ({ u: names.get(u), v: names.get(v), w, directed: this.directed }));
        if (previousEdges.some(edge => edge.mark)) {
            const keys = edgeKeys(previousEdges), marks = new Map(previousEdges.map(({ mark }, index) => [keys[index], mark]));
            edgeKeys(this.edges).forEach((key, index) => { if (marks.get(key)) this.edges[index].mark = marks.get(key); });
        }
        this._names = generated ? null : names;
        this._facts = this._eulerTimes = null;
        const given = names.get(found?.root);
        if (this.rootId === null && given !== undefined && given !== this.facts.root) {
            this.rootId = given;
            this._facts = null;
        }
        this._syncNextNodeId();
        if (source) this._writeText();
        if (!this.nodes.size) return;
        if (shape === this._shapeKey() && radius === this.nodeRadius) this._fitRenderedBounds();
        else this._layoutNodes(top);
    }

    get facts() {
        return this._facts ||= describeStructure([...this.nodes.keys()], this.edges, this.directed, this.rootId);
    }

    /** True when the nodes hang from a root. */
    get isRooted() {
        if (!this.nodes.size || this.layout === 'general') return false;
        if (this.layout === 'tree') return true;
        const { facts } = this;
        return facts.autoRooted ??= (this.directed ? facts.isTree : facts.isForest) && !this._isTooWideForTree();
    }

    /** A star with hundreds of leaves reads better as a graph than as one endless row. */
    _isTooWideForTree() {
        if (this.nodes.size <= MAX_AUTO_ROW) return false;
        const { neighbors, roots } = this._rootedNeighbors();
        const { ys } = computeRootedLayout(neighbors, roots.slice(0, 1), { spacing: 1, levelGap: 1, clearance: 0, aspectRatio: Infinity });
        const rows = new Map();
        for (const y of ys) rows.set(Math.round(y), (rows.get(Math.round(y)) || 0) + 1);
        return Math.max(...rows.values()) > Math.max(MAX_AUTO_ROW, rows.size * 20);
    }

    /**
     * What the source text calls each node: its label. A label that another node already has cannot be
     * written there, so such a node goes by its id and the label stays on the node only.
     */
    get names() {
        if (this._names) return this._names;
        const names = new Map(), rest = [];
        for (const { id, label } of this.nodes.values()) if (String(label ?? id) === id) names.set(id, id);
        for (const { id, label } of this.nodes.values()) {
            const name = String(label ?? id);
            if (name === id) continue;
            if (name.trim() && name.length <= 64 && !name.includes('\n') && !names.has(name)) names.set(name, id);
            else rest.push(id);
        }
        for (const id of rest) {
            let name = id;
            while (names.has(name)) name += "'";
            names.set(name, id);
        }
        return this._names = names;
    }

    nameOf(id) {
        for (const [name, nodeId] of this.names) if (nodeId === id) return name;
        return id;
    }

    /** The drawing in the names of the text: { nodes, edges }. */
    _namedStructure() {
        const nameOf = new Map([...this.names].map(([name, id]) => [id, name]));
        return {
            nodes: [...this.nodes.keys()].map(id => nameOf.get(id)),
            edges: this.edges.map(({ u, v, w }) => ({ u: nameOf.get(u), v: nameOf.get(v), w }))
        };
    }

    /** Does `text`, read as `format`, give exactly this drawing? */
    matchesText(text = this.inputText, format = this.inputFormat) {
        const found = parseStructure(text, { format, directed: this.directed, zeroBased: this.zeroBased });
        if (!found?.nodes) return !this.nodes.size && !found;
        const { nodes, edges } = this._namedStructure();
        return found.nodes.length === nodes.length && nodes.every(name => found.nodes.includes(name)) &&
            found.edges.length === edges.length && found.edges.every((edge, index) => edge.u === edges[index].u &&
                edge.v === edges[index].v && String(edge.w ?? '') === String(edges[index].w ?? ''));
    }

    _shapeKey() {
        if (!this.nodes.size) return '';
        const rooted = this.isRooted;
        return JSON.stringify([rooted, rooted && this.facts.root, rooted && this.eulerTour, this.directed,
            [...this.nodes.keys()].sort(), this.edges.map(edge => [edge.u, edge.v])]);
    }

    /** Lay the nodes out again, dropping positions set by hand. */
    relayout() {
        const top = this._topNode();
        this._facts = null;
        if (this.nodes.size) this._layoutNodes(top);
    }

    _topNode() {
        return this.isRooted ? this.nodes.get(this.facts.root) : null;
    }

    setLayout({ layout = this.layout, rootId = this.rootId, eulerTour = this.eulerTour } = {}) {
        const top = this._topNode();
        Object.assign(this, { layout, rootId, eulerTour });
        this._facts = null;
        if (this.nodes.size) this._layoutNodes(top);
    }

    /** `top` is the root of the drawing being replaced: the new root goes there, so the tree stays put. */
    _layoutNodes(top) {
        const rooted = this.isRooted;
        const anchored = Boolean(rooted && top && (top.x || top.y));
        const anchor = anchored ? this._nodeToWorld(top)
            : { x: this.x + this.width / 2, y: this.y + this.height / 2 };
        this._eulerTimes = null;
        if (rooted) this._layoutRooted();
        else {
            for (const node of this.nodes.values()) node.x = node.y = 0;
            const size = GraphLayout.layout(this.nodes, this.edges, {
                width: 1, height: 1, aspectRatio: this._layoutBaseWidth / this._layoutBaseHeight,
                nodeRadius: this.nodeRadius, iterations: 80, directed: this.directed,
                freeTrees: this.layout === 'general'
            });
            this.width = size.width + 40;
            this.height = size.height + 40;
        }
        this._refitFrame();
        const now = anchored ? this._nodeToWorld(this.nodes.get(this.facts.root))
            : { x: this.x + this.width / 2, y: this.y + this.height / 2 };
        this.x += anchor.x - now.x;
        this.y += anchor.y - now.y;
    }

    _rootedNeighbors() {
        const ids = [...this.nodes.keys()];
        const indexOf = new Map(ids.map((id, index) => [id, index]));
        const neighbors = ids.map(() => new Set());
        const incoming = new Uint32Array(ids.length);
        for (const { u, v } of this.edges) {
            const a = indexOf.get(u), b = indexOf.get(v);
            if (a === b || a === undefined || b === undefined) continue;
            neighbors[a].add(b);
            neighbors[b].add(a);
            incoming[b]++;
        }
        // The only child of the last inner node of a heap is a left child: keep the right place free.
        if (this.source?.kind === 'heap' && ids.length % 2 === 0) {
            neighbors[ids.length / 2 - 1].add(ids.length);
            neighbors.push(new Set([ids.length / 2 - 1]));
        }
        const root = indexOf.get(this.facts.root);
        const sources = this.directed ? ids.map((_, index) => index).filter(index => !incoming[index]) : [];
        return { ids, neighbors: neighbors.map(list => [...list].sort((a, b) => a - b)), roots: [root, ...sources] };
    }

    _layoutRooted() {
        const r = this.nodeRadius;
        const { ids, neighbors, roots } = this._rootedNeighbors();
        const widest = this.edges.reduce((length, { w }) => Math.max(length, w == null ? 0 : Math.min(48, String(w).length)), 0);
        const { xs, ys } = computeRootedLayout(neighbors, roots, {
            // Sibling weights sit half as far apart as the siblings themselves.
            spacing: Math.max(r * 2 + (this.eulerTour ? 44 : 14), widest ? 2 * (widest * 6.7 + 10) : 0),
            levelGap: r * 2 + (widest ? 42 : 34), clearance: r + 15
        });
        ids.forEach((id, index) => { const node = this.nodes.get(id); node.x = xs[index]; node.y = ys[index]; });
        this.width = this.height = 0;
    }

    /** Euler-tour entry/exit times (both count up), following the drawn left-to-right order. */
    get eulerTimes() {
        if (this._eulerTimes) return this._eulerTimes;
        const { ids, neighbors, roots } = this._rootedNeighbors();
        const { childrenOf, rootOrder } = computeRootedLayout(neighbors, roots, { spacing: 1, levelGap: 1, clearance: 0 });
        const times = new Map();
        let clock = 0;
        for (const root of rootOrder) {
            const stack = [[root, 0]];
            while (stack.length) {
                const frame = stack.at(-1), [node] = frame;
                if (frame[1] === 0) times.set(ids[node], [++clock, 0]);
                const child = childrenOf[node][frame[1]++];
                if (child !== undefined) stack.push([child, 0]);
                else { times.get(ids[node])[1] = ++clock; stack.pop(); }
            }
        }
        return this._eulerTimes = times;
    }

    _nodeToWorld(node) {
        return this.toWorldPoint(this.x + 20 + node.x, this.y + 20 + node.y);
    }

    /** Wrap the frame tightly around the drawing without moving anything on the board. */
    _refitFrame() {
        const [first] = this.nodes.values();
        const bounds = first && GraphRenderer.getContentBounds(this.nodes, this.edges, {
            nodeRadius: this.nodeRadius, directed: this.directed
        });
        if (!bounds) return;
        const before = this._nodeToWorld(first);
        const dx = 4 - bounds.minX, dy = 4 - bounds.minY;
        for (const node of this.nodes.values()) { node.x += dx; node.y += dy; }
        this.width = bounds.maxX + dx + 44 + 1e-6 + (this.isRooted && this.eulerTour ? 24 : 0);
        this.height = bounds.maxY + dy + 44 + 1e-6;
        this._layoutBaseWidth = this.width;
        this._layoutBaseHeight = this.height;
        const after = this._nodeToWorld(first);
        this.x += before.x - after.x;
        this.y += before.y - after.y;
    }

    /** Put a node's centre at a world position (dragging). */
    moveNodeTo(id, wx, wy) {
        const node = this.nodes.get(id);
        if (!node) return;
        const point = this.toLocalPoint(wx, wy);
        node.x = point.x - this.x - 20;
        node.y = point.y - this.y - 20;
        this._refitFrame();
    }

    /**
     * Rewrite the source text after an edit made on the canvas, so the editor shows the same thing.
     * A generated drawing changed by hand is an ordinary graph from then on.
     */
    syncText() {
        this.source = null;
        this._writeText();
    }

    _writeText() {
        this._facts = this._eulerTimes = this._names = null;
        const header = /^\s*\d+\s*(?:\n|$)/.test(this.inputText) ? 1 : 2;
        const { nodes, edges } = this._namedStructure();
        this.zeroBased = nodes.includes('0');
        this.inputText = nodes.length ? structureToText(nodes, edges, { header, directed: this.directed }) : '';
        // Rarely the text could mean something else, for example a first edge that looks like a header.
        this.inputFormat = ['auto', 'edge-list'].find(format => this.matchesText(this.inputText, format)) ?? 'edges';
    }

    _fitRenderedBounds() {
        const bounds = GraphRenderer.getContentBounds(this.nodes, this.edges, {
            nodeRadius: this.nodeRadius, directed: this.directed
        });
        if (!bounds) return;
        const dx = Math.max(0, 4 - bounds.minX), dy = Math.max(0, 4 - bounds.minY);
        if (dx || dy) for (const node of this.nodes.values()) { node.x += dx; node.y += dy; }
        // A hair of slack so float rounding after the shift cannot leave the
        // re-measured content a fraction outside the frame.
        this.width = Math.max(this.width, bounds.maxX + dx + 44 + 1e-6);
        this.height = Math.max(this.height, bounds.maxY + dy + 44 + 1e-6);
    }

    /**
     * Add a new node at position (relative to element).
     */
    addNode(relX, relY) {
        this._syncNextNodeId();
        let nextId = this._nextNodeId;
        const firstId = nextId;
        while (this.nodes.has(String(nextId))) {
            nextId = nextId >= Number.MAX_SAFE_INTEGER ? 1 : nextId + 1;
            if (nextId === firstId) throw new Error('沒有可用的圖節點編號。');
        }
        this._nextNodeId = nextId >= Number.MAX_SAFE_INTEGER ? 1 : nextId + 1;
        const id = String(nextId);
        this.nodes.set(id, { id, x: relX, y: relY, label: id });
        this.source = null;
        this._facts = this._eulerTimes = this._names = null;
        return id;
    }

    _syncNextNodeId() {
        let maxNodeId = -1;
        for (const key of this.nodes.keys()) {
            const id = Number(key);
            if (Number.isSafeInteger(id) && id >= 0 && id > maxNodeId) {
                maxNodeId = id;
            }
        }
        const nextFromNodes = maxNodeId >= Number.MAX_SAFE_INTEGER ? 1 : maxNodeId + 1;
        const savedNextId = Number.isSafeInteger(this._nextNodeId) && this._nextNodeId >= 1
            ? this._nextNodeId
            : 1;
        this._nextNodeId = Math.max(savedNextId, nextFromNodes);
    }

    /** A generated drawing writes all labels of several rows in one size: options for GraphRenderer. */
    get labelSizes() {
        if (!this.source) return {};
        if (this.source.kind !== 'segment') return { labelFontSize: rowFontSize(this.nodes.values(), this.nodeRadius) };
        const labels = [...this.nodes.values()].map(({ label }) => splitRangeLabel(label)).filter(Boolean);
        return { rangeSizes: rangeLabelSizes(labels, this.nodeRadius) };
    }

    draw(ctx, camera) {
        this.applyStyle(ctx);
        ctx.save();
        if (this.rotation) {
            const cx = this.x + this.width / 2, cy = this.y + this.height / 2;
            ctx.translate(cx, cy);
            ctx.rotate(this.rotation);
            ctx.translate(-cx, -cy);
        }

        if (this.nodes.size === 0 && this.edges.length === 0) {
            // Placeholder
            ctx.strokeStyle = this.getEffectiveColor(this.color);
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            ctx.strokeRect(this.x, this.y, this.width, this.height);
            ctx.setLineDash([]);
            ctx.fillStyle = '#666';
            ctx.font = '13px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            if (!this.isEditing) ctx.fillText(i18n.t('雙擊編輯圖資料'), this.x + this.width / 2, this.y + this.height / 2);
            ctx.restore();
            return;
        }

        GraphRenderer.draw(ctx, this.nodes, this.edges, {
            nodeRadius: this.nodeRadius,
            color: this.getEffectiveColor(this.color),
            offsetX: this.x + 20,
            offsetY: this.y + 20,
            opacity: this.opacity,
            directed: this.directed,
            strokeWidth: this.strokeWidth,
            overlay: this.overlay,
            ...this.labelSizes,
            editing: this._editedValue
        });
        if (this.eulerTour && this.isRooted) {
            ctx.globalAlpha = this.opacity;
            ctx.fillStyle = this.getEffectiveColor(this.color);
            ctx.font = `${this.nodeRadius * 0.55}px Consolas, monospace`;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            for (const [id, [enter, leave]] of this.eulerTimes) {
                const node = this.nodes.get(id), x = this.x + 20 + node.x + this.nodeRadius + 4;
                ctx.fillText(String(enter), x, this.y + 20 + node.y - this.nodeRadius * 0.35);
                ctx.fillText(String(leave), x, this.y + 20 + node.y + this.nodeRadius * 0.35);
            }
        }
        ctx.restore();
    }

    containsPoint(wx, wy, camera) {
        // Most pointer-move checks land inside the graph's selection box.
        // The base hit test is sufficient there and avoids scanning every
        // node and edge on large contest graphs just to return `true`.
        if (super.containsPoint(wx, wy, camera)) return true;

        const point = this.toLocalPoint(wx, wy);
        // Check node hit first
        if (this.nodes.size > 0) {
            const hitNode = GraphRenderer.hitTestNode(this.nodes, point.x, point.y, {
                nodeRadius: this.nodeRadius,
                offsetX: this.x + 20,
                offsetY: this.y + 20
            });
            if (hitNode) return true;

            const hitEdge = GraphRenderer.hitTestEdge(this.nodes, this.edges, point.x, point.y, {
                nodeRadius: this.nodeRadius,
                directed: this.directed,
                offsetX: this.x + 20,
                offsetY: this.y + 20,
                tolerance: 8
            });
            if (hitEdge) return true;
        }
        return false;
    }

    hitTestNode(wx, wy) {
        const point = this.toLocalPoint(wx, wy);
        return GraphRenderer.hitTestNode(this.nodes, point.x, point.y, {
            nodeRadius: this.nodeRadius,
            offsetX: this.x + 20,
            offsetY: this.y + 20
        });
    }

    hitTestEdge(wx, wy) {
        const point = this.toLocalPoint(wx, wy);
        return GraphRenderer.hitTestEdge(this.nodes, this.edges, point.x, point.y, {
            nodeRadius: this.nodeRadius,
            directed: this.directed,
            offsetX: this.x + 20,
            offsetY: this.y + 20,
            tolerance: 8
        });
    }

    /**
     * Connection ports = the actual graph nodes in world coordinates.
     */
    getConnectionPorts() {
        if (this.nodes.size === 0) return super.getConnectionPorts();
        const ports = [];
        for (const [id, node] of this.nodes) {
            const point = this.toWorldPoint(this.x + 20 + node.x, this.y + 20 + node.y);
            ports.push({
                id: `node_${id}`,
                x: point.x,
                y: point.y
            });
        }
        return ports;
    }

    findNearestConnectionPort(wx, wy, maxDistance = Infinity) {
        if (this.nodes.size === 0) {
            return super.findNearestConnectionPort(wx, wy, maxDistance);
        }
        const maxDistanceSquared = maxDistance * maxDistance;
        let nearest = null;
        let nearestDistanceSquared = maxDistanceSquared;
        const rotation = this.rotation || 0;
        const cos = rotation ? Math.cos(rotation) : 1;
        const sin = rotation ? Math.sin(rotation) : 0;
        const centerX = this.x + this.width / 2;
        const centerY = this.y + this.height / 2;
        for (const [id, node] of this.nodes) {
            const localX = this.x + 20 + node.x;
            const localY = this.y + 20 + node.y;
            const dxFromCenter = localX - centerX;
            const dyFromCenter = localY - centerY;
            const x = rotation
                ? centerX + dxFromCenter * cos - dyFromCenter * sin
                : localX;
            const y = rotation
                ? centerY + dxFromCenter * sin + dyFromCenter * cos
                : localY;
            const dx = wx - x;
            const dy = wy - y;
            const distanceSquared = dx * dx + dy * dy;
            if (distanceSquared < nearestDistanceSquared) {
                nearestDistanceSquared = distanceSquared;
                nearest = { id: `node_${id}`, x, y };
            }
        }
        return nearest
            ? { ...nearest, distance: Math.sqrt(nearestDistanceSquared) }
            : null;
    }

    /**
     * Snapshot node positions before a resize drag begins.
     */
    onResizeStart({ interactive = false } = {}) {
        this._resizeInProgress = interactive;
        this._didResize = false;
        this._origResizeW = this.width;
        this._origResizeH = this.height;
        this._origNodePos = new Map();
        for (const [id, node] of this.nodes) {
            this._origNodePos.set(id, { x: node.x, y: node.y });
        }
    }

    captureResizeState() {
        const state = [...this.nodes.values()].map(node => ({
            id: String(node.id), x: node.x, y: node.y
        }));
        Object.defineProperty(state, 'layoutBaseSize', {
            value: { width: this._layoutBaseWidth, height: this._layoutBaseHeight }
        });
        return state;
    }

    restoreResizeState(state) {
        if (!state) return;
        this._resizeInProgress = false;
        if (state.layoutBaseSize) {
            this._layoutBaseWidth = state.layoutBaseSize.width;
            this._layoutBaseHeight = state.layoutBaseSize.height;
        }
        for (const { id, node, x, y } of state) {
            const currentNode = id !== undefined ? this.nodes.get(String(id)) : node;
            if (!currentNode) continue;
            currentNode.x = x;
            currentNode.y = y;
        }
    }

    /**
     * Scale node positions proportionally when the element bounding box is resized.
     */
    onResize(newW, newH) {
        this._didResize = true;
        this._layoutBaseWidth = Number.isFinite(newW)
            ? Math.max(40, newW)
            : this.width;
        this._layoutBaseHeight = Number.isFinite(newH)
            ? Math.max(40, newH)
            : this.height;
        const origW = this._origResizeW;
        const origH = this._origResizeH;
        if (origW && origH && this._origNodePos) {
            // Interior area = element minus 20px padding on each side.
            const scaleAxis = (nextSize, originalSize) => {
                if (!Number.isFinite(nextSize) || !Number.isFinite(originalSize) || originalSize <= 0) return 1;
                const ratio = originalSize > 40
                    ? (nextSize - 40) / (originalSize - 40)
                    : nextSize / originalSize;
                return Number.isFinite(ratio) ? Math.max(0.1, ratio) : 1;
            };
            const sx = scaleAxis(newW, origW);
            const sy = scaleAxis(newH, origH);
            for (const [id, node] of this.nodes) {
                const orig = this._origNodePos.get(id);
                if (orig) {
                    node.x = orig.x * sx;
                    node.y = orig.y * sy;
                }
            }
        }

        // Resizing can compress fixed-size node circles into one another.
        // Reflow them and let the element grow if the requested frame is too
        // small to hold the graph at its minimum node spacing.
        if (this.nodes.size > 0) {
            const layoutSize = GraphLayout.layout(this.nodes, this.edges, {
                width: this._layoutBaseWidth - 40,
                height: this._layoutBaseHeight - 40,
                aspectRatio: this._layoutBaseWidth / this._layoutBaseHeight,
                nodeRadius: this.nodeRadius,
                iterations: 0,
                // The collision scan exits after one pass when scaled
                // positions stay clear. If they overlap, bound pointer-move
                // repair work and let the grid fallback separate any remaining nodes.
                maxCollisionPasses: 40,
                avoidNodeEdges: !this._resizeInProgress
            });
            this.width = layoutSize.width + 40;
            this.height = layoutSize.height + 40;
            this._fitRenderedBounds();
        }
    }

    onResizeEnd() {
        if (!this._resizeInProgress) return;
        this._resizeInProgress = false;
        if (!this._didResize || !this.nodes.size) return;
        const size = GraphLayout.layout(this.nodes, this.edges, {
            width: this.width - 40, height: this.height - 40,
            aspectRatio: this._layoutBaseWidth / this._layoutBaseHeight,
            nodeRadius: this.nodeRadius, iterations: 0,
            maxCollisionPasses: 40, preservePositions: true
        });
        this.width = Math.max(this.width, size.width + 40);
        this.height = Math.max(this.height, size.height + 40);
        this._fitRenderedBounds();
    }

    serialize() {
        const nodesArr = [];
        for (const node of this.nodes.values()) {
            nodesArr.push({ ...node });
        }
        return {
            ...super.serialize(),
            directed: this.directed,
            zeroBased: this.zeroBased,
            inputFormat: this.inputFormat,
            layout: this.layout,
            rootId: this.rootId,
            eulerTour: this.eulerTour,
            graphNodes: nodesArr,
            edges: this.edges,
            nodeRadius: this.nodeRadius,
            _layoutBaseWidth: this._layoutBaseWidth,
            _layoutBaseHeight: this._layoutBaseHeight,
            inputText: this.inputText,
            _nextNodeId: this._nextNodeId,
            ...(this.source && { source: this.source })
        };
    }

    deserialize(data) {
        super.deserialize(data);
        this._origResizeW = undefined;
        this._origResizeH = undefined;
        this._origNodePos = null;
        this._resizeInProgress = false;
        this.directed = data.directed || false;
        this.zeroBased = data.zeroBased || false;
        // Boards saved before `layout` existed keep the drawing they were saved with.
        this.layout = GRAPH_LAYOUTS.includes(data.layout) ? data.layout : 'general';
        this.inputFormat = STRUCTURE_FORMATS.includes(data.inputFormat) ? data.inputFormat
            : data.graphMode === 'adj-list' ? 'adjacency' : 'auto';
        this.rootId = typeof data.rootId === 'string' ? data.rootId : null;
        this.eulerTour = data.eulerTour === true;
        this._facts = this._eulerTimes = this._names = null;
        this.nodeRadius = Number.isFinite(data.nodeRadius)
            ? Math.max(1, Math.min(200, data.nodeRadius))
            : NODE_RADIUS;
        const savedBaseWidth = Number(data._layoutBaseWidth);
        const savedBaseHeight = Number(data._layoutBaseHeight);
        this._layoutBaseWidth = Number.isFinite(savedBaseWidth) && savedBaseWidth >= 40 && savedBaseWidth <= 1e7
            ? savedBaseWidth
            : this.width;
        this._layoutBaseHeight = Number.isFinite(savedBaseHeight) && savedBaseHeight >= 40 && savedBaseHeight <= 1e7
            ? savedBaseHeight
            : this.height;
        this.inputText = data.inputText || '';
        this.source = readStructureSource(data.source);
        this._nextNodeId = Number.isSafeInteger(data._nextNodeId) && data._nextNodeId >= 1
            ? data._nextNodeId
            : 1;
        this.nodes = new Map();
        if (data.graphNodes) {
            for (const n of data.graphNodes) {
                const id = String(n.id);
                this.nodes.set(id, { ...n, id });
            }
        }
        this.edges = (data.edges || []).map(edge => ({
            ...edge,
            u: String(edge.u),
            v: String(edge.v)
        }));
        this._syncNextNodeId();

        // Older or externally authored boards may contain nodes at the same
        // coordinates. Repair only those layouts so valid saved positions
        // remain untouched during import.
        const nodeList = [...this.nodes.values()];
        const padding = this.nodeRadius + 4;
        const contentWidth = this.width - 40;
        const contentHeight = this.height - 40;
        // Only stacked nodes or nodes outside the frame count as broken. A
        // node that merely sits near an edge is a valid (often user-made)
        // placement: re-repairing it on every load made large saved graphs
        // drift each time the board was opened.
        // Nodes dragged onto each other by hand stay there; only those at one and the same place are repaired.
        const hasOverlaps = GraphLayout.hasOverlaps(nodeList, STACKED_DISTANCE);
        // Half-pixel slack: layouts place edge nodes exactly on the margin and
        // float rounding must not count that as "outside".
        const slack = 0.5;
        const hasNodesOutsideFrame = nodeList.some(node =>
            node.x < padding - slack || node.y < padding - slack ||
            node.x > contentWidth - padding + slack || node.y > contentHeight - padding + slack
        );
        if (hasOverlaps || hasNodesOutsideFrame) {
            const layoutSize = GraphLayout.layout(this.nodes, this.edges, {
                width: Math.max(1, this.width - 40),
                height: Math.max(1, this.height - 40),
                aspectRatio: this._layoutBaseWidth / this._layoutBaseHeight,
                nodeRadius: this.nodeRadius,
                iterations: 0,
                // Imported overlaps are often fully collapsed nodes. Bound
                // the repair work and use the spaced grid fallback if 40
                // local passes cannot separate the imported positions.
                maxCollisionPasses: 40,
                preservePositions: true
            });
            this.width = Math.max(this.width, layoutSize.width + 40);
            this.height = Math.max(this.height, layoutSize.height + 40);
        }
        this._fitRenderedBounds();
        return this;
    }

    static fromData(data) {
        return new GraphElement(data.x, data.y);
    }
}
