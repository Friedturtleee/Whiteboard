/**
 * AlgorithmPlayer — steps through an algorithm on a graph, tree or matrix of the board. The steps come from
 * js/graph/Algorithms.js and GridAlgorithms.js; this card only shows them: colours and notes on the drawing
 * (element.overlay, never saved), one sentence per step, and the queue / stack at that moment. The board
 * stays usable meanwhile.
 */
import { ALGORITHMS, algorithmProblem, runAlgorithm } from '../graph/Algorithms.js';
import { GRID_ALGORITHMS, gridAlgorithmProblem, gridStartName, runGridAlgorithm } from '../graph/GridAlgorithms.js';
import { splitRangeLabel, structureOptions } from '../graph/StructureGenerators.js';
import { i18n } from './I18n.js';

const STATE_COLORS = Object.freeze({
    current: '#f2b84b', look: '#f2b84b', open: '#58a6f5', done: '#69c46d', edge: '#69c46d', no: '#f06a6a',
    wall: '#565b63', path: '#f29a4a',
    group0: '#58a6f5', group1: '#69c46d', group2: '#f29a4a', group3: '#a485f2', group4: '#3fc1b4', group5: '#ee82c3'
});
const SPEEDS = [[2000, '0.5×'], [1000, '1×'], [500, '2×'], [200, '5×']];
const MAX_LIST_ITEMS = 24;
const DOUBLE_CLICK_MS = 500;

const isSegmentTree = graph => graph.source?.kind === 'segment';
const GRAPH_ALGORITHMS = ALGORITHMS.filter(item => !item.isSegment);

/** What the card needs to know about the kind of element it plays on. */
const GRAPH = {
    algorithmsOf: graph => isSegmentTree(graph) ? ALGORITHMS : GRAPH_ALGORITHMS, problemOf: algorithmProblem, run: runAlgorithm,
    storageKeyOf: graph => isSegmentTree(graph) ? 'wb_segment_algorithm' : 'wb_algorithm', keepHint: '把這一步的顏色留在圖上', keptMessage: '顏色已留在圖上，可在右側面板清除。',
    firstStart: graph => graph.isRooted ? graph.nameOf(graph.facts.root) : null,
    /** The graph in the names the user sees. `points` are the choices for the start and the end. */
    input(graph, { start, end, hasChosen, algorithm }) {
        const structure = graph._namedStructure(), { nodes } = structure;
        const input = { ...structure, directed: graph.directed, root: graph.nameOf(graph.facts.root), points: nodes };
        if (isSegmentTree(graph)) {
            const ranges = [...graph.nodes.values()].map(({ label }) => splitRangeLabel(label));
            if (ranges.every(Boolean)) {
                input.ranges = new Map(ranges.map((range, index) => [nodes[index], range]));
                input.op = structureOptions('segment', graph.source.options).op;
                if (algorithm?.points === 'positions') {
                    input.points = ranges.filter(({ l, r }) => l === r).map(({ l }) => l).sort((a, b) => a - b).map(String);
                }
            }
        }
        const { points } = input, isPoint = point => points.includes(point);
        const first = algorithm?.fromBelow ? points.at(-2) ?? points[0] : points[0];
        // The root is a poor first guess where two nodes below it are wanted.
        input.start = isPoint(start) && (hasChosen || !algorithm?.fromBelow) ? start : first;
        input.end = isPoint(end) ? end : points.at(-1);
        return input;
    },
    keyOf: ({ nodes, edges, directed, root, ranges, op }) => JSON.stringify([nodes, edges, directed, root, ranges && [...ranges.values()], op]),
    pick(graph, x, y, algorithm) {
        const node = graph.hitTestNode(x, y);
        return node ? GRAPH.pointOf(graph, node.id, algorithm) : null;
    },
    /** The choice a node stands for, or null: only the nodes at the bottom of a segment tree are positions. */
    pointOf(graph, id, algorithm) {
        if (algorithm.points !== 'positions') return graph.nameOf(id);
        const range = splitRangeLabel(graph.nodes.get(id).label);
        return range && range.l === range.r ? String(range.l) : null;
    },
    overlay(graph, step) {
        const { names } = graph, nodes = new Map(), edges = new Map();
        for (const [name, { state, note }] of step.nodes) nodes.set(names.get(name), { color: STATE_COLORS[state], note });
        for (const [index, state] of step.edges) edges.set(index, STATE_COLORS[state]);
        return { nodes, edges, links: graph.edges, edgeTexts: step.edgeTexts };
    },
    keepColors: (app, graph, overlay) => app._setGraphMarks(graph, {
        nodes: new Map([...graph.nodes.keys()].map(id => [id, overlay.nodes.get(id)?.color])),
        edges: new Map(graph.edges.map((_, index) => [index, overlay.edges.get(index)]))
    })
};

const GRID = {
    algorithmsOf: () => GRID_ALGORITHMS, problemOf: gridAlgorithmProblem, run: runGridAlgorithm,
    storageKeyOf: () => 'wb_grid_algorithm', keepHint: '把這一步的顏色留在矩陣上', keptMessage: '顏色已留在矩陣上，可在右側面板清除。',
    firstStart: () => null,         // each algorithm knows where to begin until the user clicks a cell
    startName: gridStartName,
    input: (matrix, { start, near }) => ({ data: matrix.data, start, near, base: matrix.indexBase ?? 1 }),
    keyOf: ({ data, base }) => JSON.stringify([data, base]),
    pick(matrix, x, y) {
        const cell = matrix.hitTestCell(x, y);
        return cell ? `${cell.row},${cell.col}` : null;
    },
    overlay: (_, step) => ({ cells: new Map([...step.cells].map(([key, { state, note }]) => [key, { color: STATE_COLORS[state], note }])) }),
    keepColors(app, matrix, overlay) {
        const colors = {};
        for (const [key, { color }] of overlay.cells) if (color) colors[key] = color;
        app._setMatrixMarks(matrix, colors);
    }
};
const kindOf = element => ({ graph: GRAPH, matrix: GRID })[element?.type];

function make(tag, className, attributes = {}, ...children) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    element.append(...children);
    return element;
}

export class AlgorithmPlayer {
    constructor(app) {
        this.app = app;
        this.elementId = null;
        this.kind = GRAPH;
        this.steps = [];
        this.at = 0;
        this.timer = null;
        this.interval = 1000;
        this.root = null;
        // Before the app's own handler: a click on a node or cell of this element chooses the start.
        app.canvas.addEventListener('pointerdown', event => this._pickStart(event), true);
        document.addEventListener('keydown', event => this._onKey(event), true);
        document.getElementById('settings-language')?.addEventListener('change', () => { if (this.isOpen) setTimeout(() => this._rebuild()); });
    }

    get isOpen() { return this.elementId !== null; }

    get element() {
        return this.app.elements.find(element => element.id === this.elementId && kindOf(element) === this.kind) || null;
    }

    get _algorithm() { return this.kind.algorithmsOf(this.element).find(item => item.id === this.algorithm); }

    /** The algorithms that suit `element`, for the command palette: [{ id, zh, en }]. */
    algorithmsFor(element) {
        const kind = kindOf(element), input = kind.input(element, {});
        return kind.algorithmsOf(element).filter(item => !kind.problemOf(item, input));
    }

    /** `near`: a cell ('r,c') to begin with when a matrix does not say where to start. */
    open(element, { near = null, algorithm = null } = {}) {
        if (this.isOpen) this.close();
        this.elementId = element.id;
        this.kind = kindOf(element);
        this.near = near;
        this._forgetChoice();
        this.picksEnd = false;
        this._chooseAlgorithm();
        if (algorithm) this._remember(algorithm);
        this.app._clearAllCellSelections();
        this.app.selectionManager.clear();
        this.app.toolbar.setTool('select');
        this._build();
        this._run();
        this.app._updatePanels();
        this.app._fitView([element], { reveal: true });
    }

    _forgetChoice() {
        this.start = this.kind.firstStart(this.element);
        this.end = null;
        this.hasChosen = false;          // the user picked a start or an end
    }

    /** The one that was used last, if it suits the element. */
    _chooseAlgorithm() {
        this.algorithm = null;
        const { element } = this;
        let saved = null;
        try { saved = localStorage.getItem(this.kind.storageKeyOf(element)); } catch { /* private mode */ }
        const algorithms = this.kind.algorithmsOf(element), { problemOf } = this.kind, input = this._input();
        const usable = algorithms.filter(item => !problemOf(item, input));
        // Any matrix can be flood filled, but that is rarely what a table of numbers is for.
        this.algorithm = (usable.find(item => item.id === saved) || usable.find(item => item.id !== 'flood') || usable[0] || algorithms[0]).id;
    }

    _remember(algorithm) {
        this.algorithm = algorithm;
        try { localStorage.setItem(this.kind.storageKeyOf(this.element), algorithm); } catch { /* private mode */ }
    }

    close() {
        if (!this.isOpen) return;
        this.pause();
        const { element } = this;
        if (element) element.overlay = null;
        this.elementId = null;
        this.steps = [];
        this.root?.remove();
        this.root = null;
        this.app.renderer.markDirty();
    }

    /** The board changed: follow the element, or leave when it is gone. */
    refresh() {
        if (!this.isOpen) return;
        const { element } = this;
        if (!element) { this.close(); return; }
        if (element.overlay !== this.overlay) element.overlay = this.overlay;     // replaced by undo or a collaborator
        if (this._key() !== this.key) this._rebuild();
    }

    _rebuild() {
        let { at } = this;
        if (!this._algorithm) {              // a segment tree that was changed by hand is an ordinary graph from then on
            this._chooseAlgorithm();
            at = 0;
        }
        // A chosen node that got another name is still the chosen node.
        const { element } = this, renamed = (name, id) => element.nodes?.has(id) && !element.names.has(name) ? element.nameOf(id) : name;
        this.start = renamed(this.start, this.startId);
        this.end = renamed(this.end, this.endId);
        if (!this.hasChosen) this._forgetChoice();      // the root may be another one now
        this._build();
        this._run(at);
    }

    _input() { return this.kind.input(this.element, { start: this.start, end: this.end, hasChosen: this.hasChosen, near: this.near, algorithm: this._algorithm }); }

    _key() { return this.kind.keyOf(this._input()); }

    _run(at = 0) {
        this.pause();
        this.key = this._key();
        const input = this._input(), { element } = this;
        if (this.kind === GRAPH) {
            const { needsStart, needsEnd } = this._algorithm;
            if (needsStart) this.start = this.startField.value = input.start;
            if (needsEnd) this.end = this.endField.value = input.end;
            this.startField.parentElement.classList.toggle('is-next', Boolean(needsEnd && !this.picksEnd));
            this.endField.parentElement.classList.toggle('is-next', Boolean(needsEnd && this.picksEnd));
        } else {
            const name = this.kind.startName(this.algorithm, input);
            this.startField.textContent = name;
            this.startField.parentElement.hidden = !name;
        }
        [this.startId, this.endId] = [this.start, this.end].map(name => this.kind === GRAPH ? element.names.get(name) : undefined);
        const result = this.kind.run(this.algorithm, input);
        this.problem = result.error || null;
        this.steps = result.steps || [];
        this.range.max = String(Math.max(0, this.steps.length - 1));
        this._reserveList();
        this.show(Math.min(at, this.steps.length - 1));
    }

    /** Keep room for the longest list, so that the card does not grow over the drawing while playing. */
    _reserveList() {
        const room = this.root.clientWidth - 90;
        const widthOf = items => items.slice(0, MAX_LIST_ITEMS).reduce((sum, item) => sum + item.length * 7 + 22, 0);
        const wraps = this.steps.some(({ list }) => list && widthOf(list.items) > room);
        this.list.classList.toggle('is-tall', wraps);
    }

    // ── The card ─────────────────────────────────────────────────────────

    _build() {
        this.root?.remove();
        const english = i18n.locale !== 'zh-TW';
        const text = item => english ? item.en : item.zh;
        const input = this._input();
        const button = (icon, label, run, className = '') => {
            const element = make('button', `algo-btn ${className}`, { type: 'button', 'aria-label': label, 'data-tooltip': label },
                make('span', 'material-symbols-outlined', { 'aria-hidden': 'true' }, icon));
            element.addEventListener('click', run);
            return element;
        };
        const select = (label, options, value, run) => {
            const element = make('select', '', { 'aria-label': label });
            for (const [key, name, problem] of options) {
                const option = make('option', '', { value: key, 'data-no-i18n': '' }, name);
                option.disabled = Boolean(problem);
                if (problem) option.title = text(problem);
                element.append(option);
            }
            element.value = value;
            element.addEventListener('change', () => run(element.value));
            return element;
        };
        const algorithms = this.kind.algorithmsOf(this.element), { problemOf, keepHint } = this.kind;
        const algorithm = this._algorithm, startName = algorithm.startLabel || '起點', endName = algorithm.endLabel || '終點';
        // Nodes have names to choose from; a cell is simply clicked.
        const points = input.points?.slice(0, 300).map(name => [name, name]);
        this.startField = this.kind === GRAPH
            ? select(startName, points, input.start, value => { this.start = value; this.hasChosen = true; this._run(); })
            : make('output', 'algo-cell whiteboard-user-content');
        this.endField = this.kind === GRAPH ? select(endName, points, input.end, value => { this.end = value; this.hasChosen = true; this._run(); }) : make('output');
        const field = (name, element) => make('label', 'algo-start', this.kind === GRAPH ? { 'data-tooltip': '也可以直接點圖上的節點' } : {}, make('span', '', {}, name), element);
        const startLabel = field(startName, this.startField), endLabel = field(endName, this.endField);
        startLabel.hidden = !algorithm.needsStart;
        endLabel.hidden = !algorithm.needsEnd;
        this.counter = make('span', 'algo-counter', { 'data-no-i18n': '' });
        this.text = make('p', 'algo-text whiteboard-user-content', { role: 'status', 'aria-live': 'polite' });
        this.list = make('div', 'algo-list whiteboard-user-content');
        this.range = make('input', 'algo-range', { type: 'range', min: '0', max: '0', step: '1', 'aria-label': '步驟' });
        this.range.addEventListener('input', () => { this.pause(); this.show(Number(this.range.value)); });
        this.playButton = button('play_arrow', '播放', () => this.timer ? this.pause() : this.play(), 'algo-play');
        const keep = make('button', 'algo-keep', { type: 'button', 'data-tooltip': keepHint }, '留下顏色');
        keep.hidden = Boolean(this.app.cloudBoards?.isReadOnly);
        keep.addEventListener('click', () => this._keepColors());
        this.root = make('section', '', { id: 'algorithm-player', role: 'region', 'aria-label': '演算法逐步示範' },
            make('div', 'algo-head', {},
                select('演算法', algorithms.map(item => [item.id, text(item), problemOf(item, input)]), this.algorithm, value => {
                    const { points } = this._algorithm;
                    this._remember(value);
                    this.picksEnd = false;
                    // Position 5 of an array is not node 5, and a first guess suits one algorithm only.
                    if (!this.hasChosen || this._algorithm.points !== points) this._forgetChoice();
                    this._build();
                    this._run();
                }),
                startLabel, endLabel, this.counter, button('close', '結束示範', () => this.close())),
            this.text, this.list,
            make('div', 'algo-controls', {},
                button('first_page', '回到開頭', () => { this.pause(); this.show(0); }),
                button('chevron_left', '上一步', () => { this.pause(); this.show(this.at - 1); }),
                this.playButton,
                button('chevron_right', '下一步', () => { this.pause(); this.show(this.at + 1); }),
                this.range,
                select('播放速度', SPEEDS.map(([value, name]) => [String(value), name]), String(this.interval), value => {
                    this.interval = Number(value);
                    if (this.timer) this.play();
                }),
                keep));
        document.body.append(this.root);
    }

    show(at) {
        if (!this.element) { this.close(); return; }        // another board, or deleted by somebody else
        this.at = Math.max(0, Math.min(at, this.steps.length - 1));
        const step = this.steps[this.at], { element } = this;
        const english = i18n.locale !== 'zh-TW';
        const say = value => english ? value.en : value.zh;
        this.root.classList.toggle('has-problem', Boolean(this.problem));
        this.text.textContent = say(this.problem || step.text);
        this.counter.textContent = step ? `${this.at + 1} / ${this.steps.length}` : '';
        this.range.value = String(this.at);
        this.range.disabled = !step;
        this.list.replaceChildren();
        this.list.hidden = !this.steps.some(item => item.list);
        if (step?.list) {
            const items = step.list.items.slice(0, MAX_LIST_ITEMS).map(item => make('span', 'algo-item', {}, item));
            if (step.list.items.length > MAX_LIST_ITEMS) items.push(make('span', 'algo-more', {}, `+${step.list.items.length - MAX_LIST_ITEMS}`));
            if (!items.length) items.push(make('span', 'algo-more', {}, english ? 'empty' : '空'));
            this.list.append(make('span', 'algo-list-name', {}, say(step.list)), ...items);
        }
        this.overlay = step ? this.kind.overlay(element, step) : null;
        element.overlay = this.overlay;
        this.app.renderer.invalidateLiveCache?.();
        this.app.renderer.markDirty();
    }

    // ── Playing ──────────────────────────────────────────────────────────

    play() {
        if (!this.steps.length) return;
        if (this.at >= this.steps.length - 1) this.show(0);
        clearInterval(this.timer);
        this.timer = setInterval(() => {
            if (this.at >= this.steps.length - 1) this.pause();
            else this.show(this.at + 1);
        }, this.interval);
        this._syncPlay();
    }

    pause() {
        clearInterval(this.timer);
        this.timer = null;
        this._syncPlay();
    }

    _syncPlay() {
        if (!this.playButton) return;
        const label = i18n.t(this.timer ? '暫停' : '播放');
        this.playButton.firstChild.textContent = this.timer ? 'pause' : 'play_arrow';
        this.playButton.setAttribute('aria-label', label);
        this.playButton.dataset.tooltip = label;
    }

    _pickStart(event) {
        if (!this.isOpen || event.button !== 0 || this.app.toolbar.currentTool !== 'select') return;
        const { element } = this;
        if (!element || !this._algorithm.needsStart) return;
        const { x, y } = this.app._worldPos(event);
        const point = this.kind.pick(element, x, y, this._algorithm);
        if (point === null) return;
        event.stopImmediatePropagation();
        this._startFrom(point);
    }

    /** Begin at a node of the graph. */
    startAt(nodeId) {
        const point = this.kind.pointOf(this.element, nodeId, this._algorithm);
        if (point !== null) this._startFrom(point);
    }

    /** Where two points are needed, clicks set them in turn. */
    _startFrom(point) {
        const { start, end, hasChosen, picksEnd } = this, now = Date.now(), last = this._lastPick;
        this._lastPick = null;
        if (this._algorithm.needsEnd && last?.point === point && now - last.time < DOUBLE_CLICK_MS) {
            Object.assign(this, last.before);       // a double-click renames the node and picks nothing
            this._run();
            return;
        }
        this._lastPick = { point, time: now, before: { start, end, hasChosen, picksEnd } };
        if (this._algorithm.needsEnd && this.picksEnd) this.end = point;
        else this.start = point;
        this.hasChosen = true;
        this.picksEnd = Boolean(this._algorithm.needsEnd) && !this.picksEnd;
        this._run();
    }

    _onKey(event) {
        if (!this.isOpen || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
        // The card's own fields too: after choosing the start there, left and right step (up and down still choose).
        if (!this.root.contains(event.target) &&
            event.target.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], .side-panel')) return;
        const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (move === undefined && event.key !== 'Escape') return;
        // Arrows move another selected object, or the selected cell. The object that is played stays where it is.
        if (this.app.selectionManager.selectedElements.some(other => other !== this.element || other.selectedCells?.size)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') this.close();
        else { this.pause(); this.show(this.at + move); }
    }

    /** Turn the colours of this step into marks of the element (one undo step). */
    _keepColors() {
        const { element, overlay } = this;
        if (!element || !overlay || this.app.cloudBoards?.isReadOnly) return;
        this.kind.keepColors(this.app, element, overlay);
        this.app._toast(this.kind.keptMessage, 2500);
    }
}
