/**
 * Marking nodes and edges of a graph with a colour ("visited", "on the path"…). Choosing a colour in the
 * property panel turns clicks on this graph into brush strokes; clicking a marked one again clears it.
 * Marks are stored as `mark` on the node or edge.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { MARK_COLORS } from '../ui/palette.js';

export class GraphMarksModule {
    /** The graph marks apply to: the only selected element, if it is a graph. */
    _markableGraph() {
        const [graph, other] = this.selectionManager.selectedElements;
        return graph?.type === 'graph' && !other && !graph.locked && !this.cloudBoards?.isReadOnly ? graph : null;
    }

    _setMarkColor(color) {
        this._markColor = this._markColor === color ? null : color;
        if (this._markColor && this.toolbar.currentTool !== 'select') this.toolbar.setTool('select');
        this._updateMarkControls();
    }

    /** Called with every panel refresh: marking ends when another object or tool takes over. */
    _updateMarkControls() {
        const row = document.getElementById('graph-marks');
        if (!row) return;
        const graph = this._markableGraph();
        document.getElementById('graph-actions').hidden = !graph;
        if (!graph) this._markColor = null;
        if (!row.childElementCount) this._buildMarkControls(row);
        for (const button of row.querySelectorAll('[data-mark]')) {
            const active = button.dataset.mark === this._markColor;
            button.classList.toggle('selected', active);
            button.setAttribute('aria-pressed', String(active));
        }
        const marked = Boolean(graph && ([...graph.nodes.values()].some(node => node.mark) || graph.edges.some(edge => edge.mark)));
        document.getElementById('clear-graph-marks').hidden = !marked;
        document.getElementById('graph-mark-hint').hidden = !this._markColor;
        this.canvas.classList.toggle('is-marking', Boolean(this._markColor));
    }

    _buildMarkControls(row) {
        for (const { hex, name } of MARK_COLORS) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'color-swatch';
            button.dataset.mark = hex;
            button.style.setProperty('--swatch', hex);
            button.style.setProperty('--swatch-mark', '#1e1e1e');
            button.title = name;
            button.setAttribute('aria-label', name);
            button.addEventListener('click', () => this._setMarkColor(hex));
            row.append(button);
        }
        document.getElementById('clear-graph-marks').addEventListener('click', () => {
            const graph = this._markableGraph();
            if (graph) this._setGraphMarks(graph, {
                nodes: new Map([...graph.nodes.keys()].map(id => [id, undefined])),
                edges: new Map(graph.edges.map((_, index) => [index, undefined]))
            });
        });
        document.getElementById('play-algorithm').addEventListener('click', () => {
            const graph = this._markableGraph();
            if (graph) this.algorithmPlayer.open(graph);
        });
    }

    /** The node or edge that a press at this point colours: { graph, node, edge }, or null. */
    _markTarget(wx, wy) {
        const graph = this._markColor ? this._markableGraph() : null;
        if (!graph) return null;
        const node = graph.hitTestNode(wx, wy), edge = node ? null : graph.hitTestEdge(wx, wy);
        return node || edge ? { graph, node, edge } : null;
    }

    /** A click while marking. Returns true when it hit a node or an edge of the graph. */
    _markAt(wx, wy) {
        const target = this._markTarget(wx, wy);
        if (!target) return false;
        const { graph, node, edge } = target;
        const color = (node || edge).mark === this._markColor ? undefined : this._markColor;
        this._setGraphMarks(graph, node ? { nodes: new Map([[node.id, color]]) } : { edges: new Map([[graph.edges.indexOf(edge), color]]) });
        return true;
    }

    /** Its two clicks have marked something on the way to the editor: take that back, there is nothing to undo. */
    _dropMarksOfDoubleClick(within) {
        const { undoStack } = this.history, pair = undoStack.slice(-2);
        if (pair.length < 2 || pair.some(step => step.description !== 'Mark graph' || Date.now() - step.timestamp >= within)) return;
        for (let i = 0; i < 2; i++) undoStack.pop().undo();
        this._refreshUI();
    }

    /** Set (or with undefined: remove) marks, as one undo step. nodes: id → colour, edges: index → colour. */
    _setGraphMarks(graph, { nodes = new Map(), edges = new Map() }) {
        const collect = () => ({
            nodes: new Map([...nodes.keys()].map(id => [id, graph.nodes.get(id)?.mark])),
            edges: new Map([...edges.keys()].map(index => [index, graph.edges[index]?.mark]))
        });
        const apply = marks => {
            const put = (item, color) => {
                if (!item) return;
                if (color) item.mark = color;
                else delete item.mark;
            };
            for (const [id, color] of marks.nodes) put(graph.nodes.get(id), color);
            for (const [index, color] of marks.edges) put(graph.edges[index], color);
            this._updateMarkControls();
            this.renderer.markDirty();
        };
        const before = collect(), after = { nodes, edges };
        apply(after);
        if (this._joinOpenEdit(graph)) return;
        this.history.push({ description: 'Mark graph', undo: () => apply(before), redo: () => apply(after) });
        this._autosave();
    }
}
