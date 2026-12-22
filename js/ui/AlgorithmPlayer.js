/**
 * AlgorithmPlayer — steps through an algorithm on a graph, tree or matrix of the board. The steps come from
 * js/graph/Algorithms.js and GridAlgorithms.js; this card only shows them: colours and notes on the drawing
 * (element.overlay, never saved), one sentence per step, and the queue / stack at that moment. The board
 * stays usable meanwhile.
 */
import { ALGORITHMS, algorithmProblem, runAlgorithm } from '../graph/Algorithms.js';
import { GRID_ALGORITHMS, gridAlgorithmProblem, gridStartName, runGridAlgorithm } from '../graph/GridAlgorithms.js';
import { i18n } from './I18n.js';

const STATE_COLORS = Object.freeze({
    current: '#f2b84b', look: '#f2b84b', open: '#58a6f5', done: '#69c46d', edge: '#69c46d', no: '#f06a6a',
    wall: '#565b63', path: '#f29a4a',
    group0: '#58a6f5', group1: '#69c46d', group2: '#f29a4a', group3: '#a485f2', group4: '#3fc1b4', group5: '#ee82c3'
});
const SPEEDS = [[2000, '0.5×'], [1000, '1×'], [500, '2×'], [200, '5×']];
const MAX_LIST_ITEMS = 24;

/** What the card needs to know about the kind of element it plays on. */
const GRAPH = {
    algorithms: ALGORITHMS, problemOf: algorithmProblem, run: runAlgorithm,
    storageKey: 'wb_algorithm', keepHint: '把這一步的顏色留在圖上', keptMessage: '顏色已留在圖上，可在右側面板清除。',
    firstStart: graph => graph.isRooted ? graph.nameOf(graph.facts.root) : null,
    /** The graph in the names the user sees. */
    input(graph, start) {
        const structure = graph._namedStructure();
        return { ...structure, directed: graph.directed, start: structure.nodes.includes(start) ? start : structure.nodes[0] };
    },
    keyOf: ({ nodes, edges, directed }) => JSON.stringify([nodes, edges, directed]),
    pick(graph, x, y) {
        const node = graph.hitTestNode(x, y);
        return node ? graph.nameOf(node.id) : null;
    },
    overlay(graph, step) {
        const { names } = graph, nodes = new Map(), edges = new Map();
        for (const [name, { state, note }] of step.nodes) nodes.set(names.get(name), { color: STATE_COLORS[state], note });
        for (const [index, state] of step.edges) edges.set(index, STATE_COLORS[state]);
        return { nodes, edges, links: graph.edges };
    },
    keepColors: (app, graph, overlay) => app._setGraphMarks(graph, {
        nodes: new Map([...graph.nodes.keys()].map(id => [id, overlay.nodes.get(id)?.color])),
        edges: new Map(graph.edges.map((_, index) => [index, overlay.edges.get(index)]))
    })
};

const GRID = {
    algorithms: GRID_ALGORITHMS, problemOf: gridAlgorithmProblem, run: runGridAlgorithm,
    storageKey: 'wb_grid_algorithm', keepHint: '把這一步的顏色留在矩陣上', keptMessage: '顏色已留在矩陣上，可在右側面板清除。',
    firstStart: () => null,         // each algorithm knows where to begin until the user clicks a cell
    startName: gridStartName,
    input: (matrix, start, near) => ({ data: matrix.data, start, near }),
    keyOf: ({ data }) => JSON.stringify(data),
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

    get _algorithm() { return this.kind.algorithms.find(item => item.id === this.algorithm); }

    /** `near`: a cell ('r,c') to begin with when a matrix does not say where to start. */
    open(element, { near = null } = {}) {
        if (this.isOpen) this.close();
        this.elementId = element.id;
        this.kind = kindOf(element);
        this.near = near;
        this.start = this.kind.firstStart(element);
        let saved = null;
        try { saved = localStorage.getItem(this.kind.storageKey); } catch { /* private mode */ }
        const { algorithms, problemOf } = this.kind, input = this._input();
        const usable = algorithms.filter(item => !problemOf(item, input));
        // Any matrix can be flood filled, but that is rarely what a table of numbers is for.
        this.algorithm = (usable.find(item => item.id === saved) || usable.find(item => item.id !== 'flood') || usable[0] || algorithms[0]).id;
        this.app._clearAllCellSelections();
        this.app.selectionManager.clear();
        this.app.toolbar.setTool('select');
        this._build();
        this._run();
        this.app._updatePanels();
        this.app._fitView([element], { reveal: true });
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
        const { at } = this;
        this._build();
        this._run(at);
    }

    _input() { return this.kind.input(this.element, this.start, this.near); }

    _key() { return this.kind.keyOf(this._input()); }

    _run(at = 0) {
        this.pause();
        this.key = this._key();
        const input = this._input();
        if (this.kind === GRAPH) this.start = this.startField.value = input.start;
        else {
            const name = this.kind.startName(this.algorithm, input);
            this.startField.textContent = name;
            this.startField.parentElement.hidden = !name;
        }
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
        const { algorithms, problemOf, keepHint } = this.kind, algorithm = this._algorithm, startName = algorithm.startLabel || '起點';
        // Nodes have names to choose from; a cell is simply clicked.
        this.startField = this.kind === GRAPH
            ? select(startName, input.nodes.slice(0, 300).map(name => [name, name]), input.start, value => { this.start = value; this._run(); })
            : make('output', 'algo-cell whiteboard-user-content');
        const startLabel = make('label', 'algo-start', {}, make('span', '', {}, startName), this.startField);
        startLabel.hidden = !algorithm.needsStart;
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
                    this.algorithm = value;
                    try { localStorage.setItem(this.kind.storageKey, value); } catch { /* private mode */ }
                    this._build();
                    this._run();
                }),
                startLabel, this.counter, button('close', '結束示範', () => this.close())),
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
        const start = this.kind.pick(element, x, y);
        if (start === null) return;
        event.stopImmediatePropagation();
        this._startFrom(start);
    }

    /** Begin at a node of the graph. */
    startAt(nodeId) { this._startFrom(this.element.nameOf(nodeId)); }

    _startFrom(start) {
        this.start = start;
        this._run();
    }

    _onKey(event) {
        if (!this.isOpen || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.target.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], .side-panel')) return;
        const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (move === undefined && event.key !== 'Escape') return;
        if (this.app.selectionManager.selectedElements.length) return;       // arrows move the selected object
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
