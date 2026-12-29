/**
 * The one editor for graphs and trees: paste or type, and the drawing on the board follows.
 *
 * Edges and parents make a GraphElement (shown as a rooted tree or as a graph); a list of values makes a
 * TreeElement (BST, AVL, red-black, level-order binary). The kind follows the input until the user picks
 * one, and the element is replaced by one of the other type, under the same id, when it changes.
 * Segment trees, heaps, Fenwick trees, tries and disjoint sets are GraphElements that remember their input
 * (`source`, see ../graph/StructureGenerators.js).
 * The input of several test cases (see ../graph/TestCases.js) becomes one graph per case.
 * Also here: what can be done to a graph on the canvas itself (drag, rename, weights, root, new edge).
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { isImeKey } from '../core/InputMethod.js';
import { GraphElement } from '../graph/GraphElement.js';
import { EDGE_LABEL_FONT, edgeLabelMetrics, nodeLabelColor, nodeLabelMetrics } from '../graph/GraphRenderer.js';
import {
    DEFAULT_OPTIONS, GENERATED_KINDS, generateStructure, randomSource, replaceArrayItem, splitRangeLabel, structureOptions
} from '../graph/StructureGenerators.js';
import { describeStructure, parseStructure, structureToText } from '../graph/StructureInput.js';
import { MAX_TEST_CASES, splitTestCases } from '../graph/TestCases.js';
import { freeSpot, layInRows } from '../core/FreeSpot.js';
import { TreeElement } from '../tree/TreeElement.js';
import { TreeParser } from '../tree/TreeParser.js';
import { createDataTextArea } from '../ui/DataTextArea.js';
import { h, joinStatus, segments } from './DataEditor.js';

const VALUE_KINDS = { bst: ['bst', 'values'], avl: ['avl', 'values'], rb: ['rb', 'values'], binary: ['binary', 'level'] };
const FORMAT_LABELS = {
    'edge-list': '邊列表', edges: '無標頭邊列表', adjacency: '鄰接列表', parents: '父節點陣列'
};
const GENERATED = {
    segment: { name: '線段樹', example: '5 3 8 1 9 2 7 4' },
    heap: { name: '二元堆積', example: '5 3 8 1 9 2 7 4' },
    bit: { name: '樹狀陣列', example: '5 3 8 1 9 2 7 4' },
    trie: { name: 'Trie', example: 'app\napple\nape\nbat\nbad' },
    dsu: { name: '並查集', example: '8\n1 2\n3 4\n2 3\n5 6\n7 6', hint: '先寫元素個數，再逐行合併：' }
};
const GRAPH_PLACEHOLDER = '貼上題目的輸入，例如：\n5 4\n1 2\n1 3\n3 4\n3 5\n\n節點也可以用名稱：\nA B 3\nA -> C';
const isGenerated = kind => GENERATED_KINDS.includes(kind);
const EXAMPLES = [
    ['樹', '7\n1 2\n1 3\n2 4\n2 5\n3 6\n3 7'],
    ['有向圖', 'A -> B\nA -> C\nB -> D\nC -> D\nD -> E'],
    ['帶權圖', '5 6\n1 2 4\n1 3 2\n2 3 5\n2 4 10\n3 5 3\n4 5 4'],
    ['父節點', '7\n1 1 2 2 3 3'],
    ['BST', '8 3 10 1 6 14 4 7 13'],
    ['多筆測資', '3\n3\n1 2\n2 3\n4\n1 2\n1 3\n1 4\n4\n1 2\n2 3\n3 4']
];
const MAX_WEIGHT = 1_000_000_000;
/** The numbers of the "random" row, as they were left the last time. */
const randomChoice = { n: 8, m: 10, zeroBased: false, weighted: false, minWeight: 1, maxWeight: 20 };
const inRange = (value, min, max, fallback) => Number.isFinite(value) ? Math.max(min, Math.min(max, Math.trunc(value))) : fallback;

/**
 * Values to offer in the "random" row: a connected graph with `m` edges, or a tree. Nodes count from 1, or from 0
 * when `zeroBased`. Weights lie in minWeight…maxWeight.
 */
export function randomStructure({ kind, n, m, zeroBased = false, weighted, minWeight = 1, maxWeight = 20 }, random = Math.random) {
    const [least, most] = [minWeight, maxWeight].sort((a, b) => a - b);
    const pick = limit => Math.floor(random() * limit);
    const count = Math.max(1, Math.min(200, Math.floor(n) || 1));
    const order = Array.from({ length: count }, (_, index) => index + 1);
    for (let index = count - 1; index > 0; index--) {
        const other = pick(index + 1);
        [order[index], order[other]] = [order[other], order[index]];
    }
    if (kind === 'values') return order.join(' ');
    const shift = zeroBased ? 1 : 0;
    const row = (u, v) => `${u - shift} ${v - shift}${weighted ? ` ${least + pick(most - least + 1)}` : ''}`;
    const rows = [], used = new Set();
    for (let v = 2; v <= count; v++) {
        const u = pick(v - 1) + 1;
        used.add(`${u} ${v}`);
        rows.push(row(u, v));
    }
    if (kind === 'tree') return [count, ...rows].join('\n');
    const total = Math.min(Math.floor(m) || 0, count * (count - 1) / 2, 2000);
    while (rows.length < total) {
        const a = pick(count) + 1, b = pick(count) + 1, key = `${Math.min(a, b)} ${Math.max(a, b)}`;
        if (a === b || used.has(key)) continue;
        used.add(key);
        rows.push(row(...key.split(' ')));
    }
    return [`${count} ${rows.length}`, ...rows].join('\n');
}

/** Every node of a tree as [node from the text alone, node as shown, parent from the text]. */
function treeNodesWithSource(tree) {
    const plain = new TreeElement();
    plain.treeType = tree.treeType;
    if (!tree.root || plain.buildFromText(tree.inputText, tree.inputMode, tree.zeroBased)) return [];
    const nodes = [[plain.root, tree.root, null]];
    for (let head = 0; head < nodes.length; head++) {
        const [source, shown] = nodes[head];
        source.children?.forEach((child, index) => {
            if (child && child.value !== null && shown.children[index]) nodes.push([child, shown.children[index], source]);
        });
    }
    return nodes;
}

/** A saved TreeElement written as edges → the same tree as a GraphElement (labels and weights included). */
export function treeToGraph(tree) {
    const pairs = treeNodesWithSource(tree);
    const ids = pairs.map(([source]) => String(source.value));
    if (!ids.length || new Set(ids).size !== ids.length) return null;
    const root = ids[0], format = { parent: 'parents', edge: 'edges' }[tree.inputMode] || 'auto';
    const edges = pairs.slice(1).map(([source, shown, parent]) => ({
        u: String(parent.value), v: String(source.value), w: shown.meta?.edgeWeight ?? null
    }));
    if (ids.every(id => /^\d+$/.test(id))) ids.sort((a, b) => a - b);
    // Keep the rows as they were written, and with them the text; only the weights may have changed since.
    const written = parseStructure(tree.inputText, { format, zeroBased: tree.zeroBased });
    const weights = new Map(edges.flatMap(({ u, v, w }) => [[`${u}\n${v}`, w], [`${v}\n${u}`, w]]));
    const sameTree = written?.edges?.length === edges.length && written.edges.every(({ u, v }) => weights.has(`${u}\n${v}`));
    const rows = sameTree ? written.edges.map(({ u, v }) => ({ u, v, w: weights.get(`${u}\n${v}`) })) : edges;
    const graph = new GraphElement(tree.x, tree.y);
    graph.setStructure({ nodes: ids, edges: rows, directed: false, zeroBased: tree.zeroBased }, {
        text: tree.inputText, layout: 'auto', root: root === ids[0] ? null : root, eulerTour: tree.treeType === 'euler', format
    });
    for (const [source, shown] of pairs) graph.nodes.get(String(source.value)).label = String(shown.value);
    graph._names = null;
    if (!graph.matchesText()) graph.syncText();
    return graph;
}

/** The nodes of a binary tree from left to right → their positions. */
function leftToRight(root) {
    const places = new Map(), stack = [];
    for (let node = root; node || stack.length;) {
        while (node) { stack.push(node); node = node.children[0]; }
        node = stack.pop();
        places.set(node, places.size);
        node = node.children[1];
    }
    return places;
}

/** Every node of a value tree with a key that lasts while the list is edited: its value, and how many equal ones come before it. */
function keyedNodes(tree) {
    const pairs = treeNodesWithSource(tree), seen = new Map();
    if (tree.inputMode !== 'level') {
        // A search tree puts equal values to the right of the earlier ones, whatever it rotates.
        const places = leftToRight(pairs[0]?.[0]);
        pairs.sort(([a], [b]) => places.get(a) - places.get(b));
    }
    return pairs.map(([source, shown]) => {
        const value = String(source.value), before = seen.get(value) || 0;
        seen.set(value, before + 1);
        return { key: `${before} ${value}`, value, shown };
    });
}

/**
 * Values renamed and weights set on the canvas of a value tree. The list of values cannot hold them, so
 * they are remembered by the original value and put back after every rebuild.
 */
function treeOverrides(tree) {
    const overrides = new Map();
    for (const { key, value, shown } of keyedNodes(tree)) {
        const weight = shown.meta?.edgeWeight, renamed = String(shown.value) !== value;
        if (renamed || weight != null) overrides.set(key, { value: renamed ? shown.value : undefined, weight });
    }
    return tree => {
        if (!overrides.size) return;
        for (const { key, shown } of keyedNodes(tree)) {
            const kept = overrides.get(key);
            if (kept?.value !== undefined) tree.setNodeValue(shown, kept.value);
            if (kept?.weight != null) tree.setEdgeWeight(shown, kept.weight);
        }
    };
}

/** What the editor shows for an element: its text and every choice that differs from the detected one. */
export function readStructureState(element) {
    const state = { kind: 'graph', text: element.inputText || '', format: 'auto', directed: null, zeroBased: null,
        layout: 'auto', root: null, euler: false, options: { ...DEFAULT_OPTIONS }, testCase: 'all' };
    if (element.type === 'graph' && element.source) {
        const { kind, input, options } = element.source;
        return { ...state, kind, text: input, options: { ...state.options, [kind]: options } };
    }
    if (element.type === 'tree') {
        // Old saves may leave the mode open. A tree of values has one node for each of them.
        const isValues = element.inputMode === 'values' || element.inputMode === 'level' || (element.inputMode === 'auto' &&
            parseStructure(state.text)?.values?.length === element.getConnectionPorts().length);
        if (isValues) {
            const type = element.treeType === 'red-black' ? 'rb' : element.treeType;
            return { ...state, kind: element.inputMode === 'level' ? 'binary' : VALUE_KINDS[type] && type !== 'binary' ? type : 'bst' };
        }
        element = treeToGraph(element);
        if (!element) return state;
    } else if (element.nodes.size && !element.matchesText()) {
        // Changed on the canvas by an older version, or imported without its source.
        const copy = new GraphElement();
        copy.deserialize(JSON.parse(JSON.stringify(element.serialize())));
        copy.syncText();
        element._names = null;
        element = copy;
    }
    Object.assign(state, { text: element.inputText, format: element.inputFormat, layout: element.layout,
        root: element.rootId === null ? null : element.nameOf(element.rootId), euler: element.eulerTour });
    const found = parseStructure(state.text, { format: state.format });
    if (found?.nodes) {
        if (found.zeroBased !== element.zeroBased && !found.nodes.every(name => element.names.has(name))) state.zeroBased = element.zeroBased;
        if (found.directed !== element.directed) state.directed = element.directed;
        // A root given by the text is no choice of the user: it has to follow the text.
        const { root } = describeStructure(found.nodes, found.edges, found.directed);
        if (state.root === found.root && state.root !== root) state.root = null;
    }
    // It is one graph on the board, so its text was read as one.
    if (splitTestCases(state.text)?.cases.length > 1) state.testCase = 'joined';
    return state;
}

/** "邊列表 · 節點 5 · 邊 6 · 有向" */
const summary = ({ format, nodes, edges, directed, weighted, isTree, components, warning }) => joinStatus([
    FORMAT_LABELS[format], `節點 ${nodes.length}`, `邊 ${edges.length}`, directed && '有向', weighted && '帶權', isTree && '樹',
    components > 1 && !warning?.missing && `連通塊 ${components}`, warning?.message
]);

/** "並查集 · 節點 8 · 集合 3" */
const generatedSummary = (kind, { nodes, count }) => joinStatus([
    GENERATED[kind].name, `節點 ${nodes.length}`, kind === 'trie' && `單字 ${count}`, kind === 'dsu' && `集合 ${count}`
]);

export class StructureEditorModule {
    /** Create an empty graph around a point and open the editor. */
    _createGraph(wx, wy) {
        const element = new GraphElement(wx - 110, wy - 60);
        element.width = 220;
        element.height = 120;
        this._applyInheritedColor(element);
        element.strokeWidth = this.settings.defaultStrokeWidth || 2;
        this.elements.push(element);
        this.layerManager._reindex();
        this._showGraphDialog(element, true);
    }

    _showGraphDialog(element, isNew = false) {
        const state = readStructureState(element);
        let kindChosen = state.kind !== 'graph';
        let field, controls;
        // First line of the text, once it was a header that matched the rows below it.
        let header = null;
        const firstLine = text => text.trimStart().split('\n', 1)[0].trimEnd();
        const parse = () => {
            const found = parseStructure(state.text, {
                format: state.format, directed: state.directed ?? undefined, zeroBased: state.zeroBased ?? undefined, root: state.root,
                keepHeader: header !== null && header === firstLine(state.text)
            });
            if (found?.header && !found.warning) header = firstLine(state.text);
            return found;
        };
        const elements = { [element.type]: element };
        const restoreOverrides = element.type === 'tree' && state.kind !== 'graph' ? treeOverrides(element) : () => {};

        const elementOf = (edit, type) => {
            if (edit.element.type === type) return edit.element;
            elements[type] ||= type === 'tree' ? new TreeElement()
                : treeToGraph(edit.original) || new GraphElement();
            this._swapEditedElement(edit, elements[type]);
            return edit.element;
        };

        const drawAs = (graph, found, text, format, { layout, root } = state) =>
            graph.setStructure(found, { text, format, layout, root, eulerTour: state.euler });

        const updateGraph = (edit, found, written = state.text, format = state.format, look = state) => {
            const graph = elementOf(edit, 'graph');
            drawAs(graph, found, found.newHeader ? written.replace(firstLine(written), found.newHeader) : written, format, look);
            const { facts } = graph;
            controls.followBase(found);
            controls.directed.setAttribute('aria-pressed', String(graph.directed));
            controls.root.placeholder = facts.root === null ? '' : graph.nameOf(facts.root);
            controls.rootField.hidden = !graph.isRooted;
            controls.layout.set(state.layout);
            return { warning: Boolean(found.warning), status: summary(found) };
        };

        /** The test cases in the text, unless the user wants it read in another way. */
        const testCases = () => state.format === 'auto' && (!kindChosen || state.kind === 'graph') ? splitTestCases(state.text) : null;

        // A root or drawing chosen on the canvas belongs to that one test case, until the panel says something else.
        const looks = new Map(), chosenLook = () => `${state.layout} ${state.root}`;
        const lookOf = index => looks.get(index)?.instead === chosenLook() ? looks.get(index) : state;

        const readCase = ({ text, format }, options) => {
            // Keep "auto" where it reads the case the same way. A single node has no format.
            const one = parseStructure(text, options), isPoint = one?.nodes?.length === 1 && !one.edges?.length;
            return (one?.format === format || isPoint) && !one.warning ? { one, format: 'auto' }
                : { one: parseStructure(text, { ...options, format }), format };
        };

        /** One graph for every test case: the first is the edited element, the others stand beside it. */
        const updateCases = (edit, { cases, announced, zeroBased }) => {
            const all = cases.map((one, index) => ({ ...one, look: lookOf(index) }));
            const chosen = all[state.testCase] ? [all[state.testCase]] : all.slice(0, MAX_TEST_CASES);
            const found = [];
            for (const { text, format, from, to, look } of chosen) {
                const options = { directed: state.directed ?? undefined, zeroBased: state.zeroBased ?? zeroBased, root: look.root };
                const { one, format: written } = readCase({ text, format }, options);
                if (one.error) {
                    // Read it once more where it stands, so that the message names the line of the whole text.
                    const inPlace = '\n'.repeat(from) + state.text.split('\n').slice(from, to).join('\n');
                    const { error = one.error, line = from + 1 } = parseStructure(inPlace, { ...options, format }) || {};
                    return { error, line };
                }
                found.push({ one, text, format: written, look });
            }
            const [first, ...others] = found;
            updateGraph(edit, first.one, first.text, first.format, first.look);
            edit.extras = others.map(({ one, text, format, look }, index) => {
                const graph = edit.extras[index] || new GraphElement();
                for (const key of ['color', 'fillColor', 'opacity', 'saturation', 'strokeWidth']) graph[key] = edit.element[key];
                drawAs(graph, one, text, format, look);
                return graph;
            });
            this._placeTestCases(edit);
            const total = key => found.reduce((sum, { one }) => sum + one[key].length, 0);
            const lacking = announced === null ? 0 : announced - cases.length;
            return {
                warning: Boolean(lacking),
                status: joinStatus([
                    cases.length > 1 && `測資 ${cases.length}`, `節點 ${total('nodes')}`, `邊 ${total('edges')}`,
                    chosen.length === MAX_TEST_CASES && cases.length > MAX_TEST_CASES && `只畫前 ${MAX_TEST_CASES} 筆`,
                    lacking > 0 && `還差 ${lacking} 筆測資`, lacking < 0 && `比第一行多 ${-lacking} 筆測資`
                ])
            };
        };

        /** The input with one case as it is on the canvas now, or null when no input of several cases can say that. */
        const withCase = (split, index, graph) => {
            const { cases, announced, zeroBased } = split, { from, to } = cases[index];
            const holds = (text, isRest) => {
                const now = splitTestCases(text)?.cases;
                return now?.length === cases.length && graph.matchesText(now[index].text) && now.every((one, at) => at === index || isRest(one, cases[at]));
            };
            const lines = state.text.split('\n');
            lines.splice(from, to - from, graph.inputText);
            const text = lines.join('\n');
            if (holds(text, (now, before) => now.text === before.text && now.format === before.format)) return text;
            // All cases of an input are written in one way, so write every one as "N M" and its edges.
            const directed = graph.directed, options = { directed: state.directed ?? undefined, zeroBased: state.zeroBased ?? zeroBased };
            const texts = cases.map((one, at) => {
                const { nodes, edges } = at === index ? graph._namedStructure() : readCase(one, options).one;
                return nodes ? structureToText(nodes, edges, { header: 2, directed }) : '';
            });
            const rewritten = announced === null ? texts.join('\n\n') : [announced, ...texts].join('\n');
            return holds(rewritten, ({ format }) => format === 'edge-list') ? rewritten : null;
        };

        const updateValues = edit => {
            const [treeType, mode] = VALUE_KINDS[state.kind];
            const text = TreeParser.listText(state.text, mode);
            if (!TreeParser.splitValues(text).length) return { empty: true, status: '' };
            // Values that make no tree must leave what is on the board alone, so try them off the board first.
            const trial = new TreeElement();
            trial.treeType = treeType;
            const error = trial.buildFromText(text, mode);
            if (error) return { error, line: 1 };
            const tree = elementOf(edit, 'tree');
            const anchor = tree.root ? tree.getConnectionPorts()[0] : null;
            const center = tree.x + tree.width / 2;
            tree.treeType = treeType;
            tree.buildFromText(text, mode);
            restoreOverrides(tree);
            if (anchor) {
                const now = tree.getConnectionPorts()[0];
                tree.x += anchor.x - now.x;
                tree.y += anchor.y - now.y;
            } else tree.x = center - tree.width / 2;
            return { status: joinStatus([controls.kindLabels[state.kind], `節點 ${tree.getConnectionPorts().length}`]) };
        };

        const updateGenerated = edit => {
            const source = { kind: state.kind, input: state.text, options: structureOptions(state.kind, state.options[state.kind]) };
            const found = generateStructure(source);
            if (!found) return { empty: true, status: '' };
            if (found.error) return found;
            elementOf(edit, 'graph').setStructure(found, { layout: 'tree', root: found.root, eulerTour: false, source });
            if (state.kind === 'dsu') controls.followBase({ nodes: found.nodes, zeroBased: found.nodes.includes('0') });
            return { status: generatedSummary(state.kind, found) };
        };

        const update = edit => {
            state.text = field.value;
            const split = testCases();
            controls.showCases(split?.cases.length ?? 0);
            // "As one graph" can only be taken back while the choice is on the screen.
            if (state.testCase === 'joined' && split?.cases.length === 1) state.testCase = 'all';
            if (split && state.testCase !== 'joined') {
                state.kind = 'graph';
                controls.showKind();
                return updateCases(edit, split);
            }
            const result = updateOne(edit);
            if (!result.error) edit.extras = [];
            return result;
        };

        const updateOne = edit => {
            controls.showKind();
            if (!state.text.trim()) {
                return { empty: true, status: '' };
            }
            const found = kindChosen && state.kind !== 'graph' ? null : parse();
            if (!kindChosen) state.kind = found?.format !== 'values' ? 'graph' : found.levelOrder ? 'binary' : 'bst';
            controls.showKind();
            if (isGenerated(state.kind)) return updateGenerated(edit);
            if (state.kind !== 'graph') return updateValues(edit);
            if (!found) return { empty: true, status: '' };
            if (found.error) return found;
            if (found.format === 'values') return { error: '這是一串數值，請改選 BST、AVL、紅黑樹或二元樹。', line: 1 };
            return updateGraph(edit, found);
        };

        const mount = edit => {
            const { element } = edit;
            field = edit.field = createDataTextArea({
                value: state.text, label: '圖 / 樹內容', onInput: edit.schedule, placeholder: GRAPH_PLACEHOLDER
            });
            controls = this._structureControls(edit, state, field, () => { kindChosen = true; });
            const { body } = edit.panel;
            body.replaceChildren(controls.kind.root, field.root, controls.examples, controls.cases, controls.graphOptions, controls.generatedOptions, controls.more, controls.random);
            if (state.text.trim()) {
                // Describe what is there without rebuilding it.
                controls.showKind();
                if (isGenerated(state.kind)) {
                    const found = generateStructure({ kind: state.kind, input: state.text, options: state.options[state.kind] });
                    if (state.kind === 'dsu' && found?.nodes) controls.followBase({ nodes: found.nodes, zeroBased: found.nodes.includes('0') });
                    edit.panel.setStatus(found?.nodes ? generatedSummary(state.kind, found) : '');
                    return;
                }
                controls.layout.set(state.layout);
                controls.directed.setAttribute('aria-pressed', String(Boolean(element.directed)));
                const graph = element.type === 'graph' ? element : null;
                controls.root.placeholder = graph ? graph.nameOf(graph.facts.root) : String(element.root?.value ?? '');
                controls.rootField.hidden = Boolean(graph && !graph.isRooted);
                const found = state.kind === 'graph' && parse();
                if (found?.nodes) controls.followBase(found);
                controls.showCases(state.kind === 'graph' && testCases()?.cases.length || 0);
                edit.panel.setStatus(found?.nodes ? summary(found)
                    : joinStatus([controls.kindLabels[state.kind], `節點 ${element.getConnectionPorts().length}`]));
            } else update(edit);
        };

        /** After a change on the canvas: show it here too, or the next preview would take it back. Returns false when that is impossible. */
        const reload = edit => {
            if (VALUE_KINDS[state.kind]) return;        // a list of values cannot hold it, see treeOverrides()
            const split = testCases(), now = readStructureState(edit.element);
            if (split && state.testCase !== 'joined') {
                // The element is only one case of the text: write its part again.
                const index = split.cases[state.testCase] ? Number(state.testCase) : 0, text = withCase(split, index, edit.element);
                if (text === null) return false;
                state.text = field.value = text;
                const { layout, root } = now, before = lookOf(index);
                if (layout !== before.layout || root !== before.root) looks.set(index, { layout, root, instead: chosenLook() });
                return;
            }
            if (['kind', 'text', 'layout', 'root'].every(key => now[key] === state[key])) return;
            Object.assign(state, now);
            kindChosen = state.kind !== 'graph';
            header = null;
            const wasTyping = document.activeElement === field.input;
            mount(edit);
            if (wasTyping) field.focus();
        };

        this._openElementEditor(element, {
            title: '圖 / 樹', icon: 'account_tree', isNew, mount, update, reload,
            draft: () => JSON.stringify([state.kind, field.value, state.format, state.directed, state.zeroBased, state.layout, state.root, state.euler, state.options[state.kind], state.testCase])
        });
    }

    /** The graphs of an input with several test cases, in reading order and clear of what is on the board. */
    _placeTestCases(edit) {
        const graphs = [edit.element, ...edit.extras];
        if (graphs.length === 1) return;
        layInRows(graphs);
        const right = Math.max(...graphs.map(({ x, width }) => x + width)), bottom = Math.max(...graphs.map(({ y, height }) => y + height));
        const { x, y } = edit.element;
        const others = this.elements.filter(el => el !== edit.element && !el.hidden && !['line', 'arrow'].includes(el.type));
        const { dx, dy } = freeSpot({ x, y, w: right - x, h: bottom - y }, others.map(el => el.getRotatedBounds()));
        for (const graph of graphs) { graph.x += dx; graph.y += dy; }
    }

    _structureControls(edit, state, field, chooseKind) {
        const toggle = (text, pressed, onclick, title = '') => h('button', {
            type: 'button', className: 'editor-toggle', title, 'aria-pressed': String(pressed),
            onclick: event => {
                const next = event.currentTarget.getAttribute('aria-pressed') !== 'true';
                event.currentTarget.setAttribute('aria-pressed', String(next));
                onclick(next);
            }
        }, text);
        const select = (label, choices, value, onchange) => {
            const node = h('select', { 'aria-label': label, onchange: () => onchange(node.value) },
                ...choices.map(([id, text]) => h('option', { value: id }, text)));
            node.value = value;
            return { node, root: h('label', { className: 'editor-field' }, h('span', {}, label), node) };
        };
        const kindLabels = { graph: '圖 / 樹', bst: 'BST', avl: 'AVL', rb: '紅黑樹', binary: '二元樹' };
        const kind = segments('建立方式', [
            ['graph', kindLabels.graph, '由邊或父節點建立'], ['bst', 'BST', '由數值建立'], ['avl', 'AVL', '由數值建立'],
            ['rb', kindLabels.rb, '由數值建立'], ['binary', kindLabels.binary, '層序：3 9 20 null null 15 7']
        ], value => pickKind(value), { wide: true });
        const pickKind = value => { state.kind = value; chooseKind(); edit.preview(); field.input.focus({ preventScroll: true }); };
        // The other structures share one last "button": a list, so that the row still fits on a phone.
        const moreKinds = h('select', { className: 'editor-kind-more', 'aria-label': '更多結構', onchange: () => pickKind(moreKinds.value) },
            h('option', { value: '', hidden: true, disabled: true }, '更多'),
            ...GENERATED_KINDS.map(id => h('option', { value: id }, GENERATED[id].name)));
        kind.root.append(moreKinds);

        const setText = text => { field.value = text; edit.preview(); field.input.focus({ preventScroll: true }); };
        const examples = h('div', { className: 'editor-row' });
        const fillExamples = list => examples.replaceChildren(h('span', { className: 'editor-field' }, '範例'),
            ...list.map(([text, value]) => h('button', { type: 'button', className: 'editor-toggle', onclick: () => setText(value) }, text)));

        // Shown once the text holds several test cases.
        const caseSelect = h('select', { 'aria-label': '測資', onchange: () => { state.testCase = caseSelect.value; edit.preview(); } });
        const cases = h('div', { className: 'editor-row', hidden: true }, h('label', { className: 'editor-field' }, h('span', {}, '測資'), caseSelect));
        let shownCases = 0;
        const showCases = count => {
            cases.hidden = count < 2;
            if (cases.hidden || count === shownCases) return;
            shownCases = count;
            caseSelect.replaceChildren(h('option', { value: 'all' }, `全部 ${count} 筆`),
                ...Array.from({ length: Math.min(count, MAX_TEST_CASES) }, (_, index) => h('option', { value: String(index) }, `第 ${index + 1} 筆`)),
                h('option', { value: 'joined' }, '當成一張圖'));
            if (Number(state.testCase) >= count) state.testCase = 'all';
            caseSelect.value = state.testCase;
        };

        const layout = segments('顯示', [['auto', '自動'], ['tree', '樹'], ['general', '一般圖']],
            value => { state.layout = value; edit.preview(); });
        layout.set(state.layout);
        const directed = toggle('有向', false, value => {
            // Back to the detected value is no choice at all.
            const detected = parseStructure(field.value, { format: state.format })?.directed ?? false;
            state.directed = value === detected ? null : value;
            edit.preview();
        });
        const root = h('input', {
            type: 'text', value: state.root ?? '', maxLength: 64, 'aria-label': '根',
            oninput: () => { state.root = root.value.trim() || null; edit.schedule(); }
        });
        const rootField = h('label', { className: 'editor-field' }, h('span', {}, '根'), root);
        const graphOptions = h('div', { className: 'editor-row' },
            h('span', { className: 'editor-field' }, h('span', {}, '顯示'), layout.root), directed, rootField);

        const format = select('格式', [['auto', '自動'], ...Object.entries(FORMAT_LABELS)], state.format, value => { state.format = value; edit.preview(); });
        const numbering = select('編號', [['auto', '自動'], ['0', '從 0 開始'], ['1', '從 1 開始']], state.zeroBased === null ? 'auto' : state.zeroBased ? '0' : '1',
            value => {
                state.zeroBased = value === 'auto' ? null : value === '0';
                if (state.zeroBased !== null) setBase(state.zeroBased);
                edit.preview();
            });
        const more = h('details', { className: 'editor-more' }, h('summary', {}, '更多選項'), h('div', { className: 'editor-row' },
            format.root, numbering.root,
            toggle('Euler Tour', state.euler, value => { state.euler = value; edit.preview(); }, '顯示進入與離開時間')));

        const generatedOptions = h('div', { className: 'editor-row' });
        const fillGeneratedOptions = () => {
            const { kind } = state, options = structureOptions(kind, state.options[kind]);
            const set = change => { Object.assign(options, change); state.options = { ...state.options, [kind]: { ...options } }; edit.preview(); };
            const operation = choices => {
                const control = segments('節點的值', choices, op => set({ op }));
                control.set(options.op);
                return control.root;
            };
            generatedOptions.replaceChildren(...{
                segment: () => [operation([['sum', '總和'], ['min', '最小值'], ['max', '最大值'], ['gcd', 'GCD', '最大公因數'], ['xor', 'XOR', '位元互斥或']]),
                    toggle('從 0 開始', options.zeroBased, zeroBased => set({ zeroBased }))],
                heap: () => [operation([['min', '最小堆積'], ['max', '最大堆積']])],
                dsu: () => [toggle('路徑壓縮', options.compress, compress => set({ compress }), '尋找根的時候，把沿途的節點直接接到根')]
            }[kind]?.() ?? []);
            generatedOptions.hidden = !generatedOptions.childElementCount;
        };

        const numberInput = (label, key, min, max) => {
            const input = h('input', { type: 'number', min, max, value: randomChoice[key], 'aria-label': label });
            input.onchange = () => { input.value = randomChoice[key] = inRange(input.value === '' ? NaN : Number(input.value), min, max, randomChoice[key]); };
            return input;
        };
        const number = (label, ...rest) => {
            const input = numberInput(label, ...rest);
            return { input, root: h('label', { className: 'editor-field' }, h('span', {}, label), input) };
        };
        const n = number('N', 'n', 1, 200), m = number('M', 'm', 1, 2000);
        let randomKind = 'tree';
        const weight = toggle('帶權', randomChoice.weighted, value => { randomChoice.weighted = value; syncRandom(); });
        const least = numberInput('最小權重', 'minWeight', -MAX_WEIGHT, MAX_WEIGHT), most = numberInput('最大權重', 'maxWeight', -MAX_WEIGHT, MAX_WEIGHT);
        const weights = h('span', { className: 'editor-field' }, h('span', {}, '權重'), least, h('span', {}, '～'), most);
        const base = toggle('從 0 開始', randomChoice.zeroBased, value => { randomChoice.zeroBased = value; }, '隨機產生的節點編號');
        const setBase = zeroBased => { randomChoice.zeroBased = zeroBased; base.setAttribute('aria-pressed', String(zeroBased)); };
        // New random input counts like the text it replaces. Only a change of that counts, or it would undo a click on the button.
        let readBase = null;
        const followBase = ({ nodes, zeroBased }) => {
            if (zeroBased === readBase || !nodes.some(name => /^\d+$/.test(name))) return;
            readBase = zeroBased;
            setBase(zeroBased);
        };
        /** What was chosen for the last text must not get in the way of a random one. */
        const readAsWritten = () => {
            if (!['auto', 'edge-list'].includes(state.format)) state.format = format.node.value = 'auto';
            if (state.zeroBased !== null && state.zeroBased !== randomChoice.zeroBased) { state.zeroBased = null; numbering.node.value = 'auto'; }
        };
        const syncRandom = () => {
            const generated = isGenerated(state.kind);
            shape.root.hidden = generated;
            m.root.hidden = generated || randomKind !== 'graph';
            weight.hidden = generated || randomKind === 'values';
            weights.hidden = weight.hidden || !randomChoice.weighted;
            base.hidden = generated ? state.kind !== 'dsu' : randomKind === 'values';
        };
        const shape = segments('隨機產生', [['tree', '樹'], ['graph', '一般圖'], ['values', '數值']],
            value => { randomKind = value; syncRandom(); });
        shape.set(randomKind);
        const random = h('details', { className: 'editor-more' }, h('summary', {}, '隨機產生'), h('div', { className: 'editor-row' },
            shape.root, n.root, m.root, base, weight, weights, h('button', {
                type: 'button', className: 'editor-toggle',
                onclick: () => {
                    for (const input of [n.input, m.input, least, most]) input.onchange();       // still focused: not taken over yet
                    if (isGenerated(state.kind)) { setText(randomSource(state.kind, randomChoice.n, randomChoice)); return; }
                    if ((randomKind === 'values') !== (state.kind !== 'graph')) state.kind = randomKind === 'values' ? 'bst' : 'graph';
                    chooseKind();
                    readAsWritten();
                    setText(randomStructure({ kind: randomKind, ...randomChoice }));
                }
            }, '產生')));

        /** Show what belongs to the chosen kind. Rebuilt only when the kind changes, so focus stays where it is. */
        let shownKind = null;
        const showKind = () => {
            const generated = isGenerated(state.kind);
            examples.hidden = Boolean(field.value.trim());
            graphOptions.hidden = more.hidden = state.kind !== 'graph';
            if (shownKind === state.kind) return;
            shownKind = state.kind;
            kind.set(state.kind);
            moreKinds.value = generated ? state.kind : '';
            moreKinds.classList.toggle('is-active', generated);
            const { name, example, hint } = GENERATED[state.kind] || {};
            fillExamples(generated ? [[name, example]] : EXAMPLES);
            field.input.placeholder = generated ? (hint ? `${hint}\n${example}` : example) : GRAPH_PLACEHOLDER;
            fillGeneratedOptions();
            syncRandom();
        };
        showKind();
        return { kind, showKind, kindLabels, examples, cases, showCases, followBase, layout, directed, root, rootField, graphOptions, generatedOptions, more, random };
    }

    // ── On the canvas ────────────────────────────────────

    /** Run a change on a graph and record it as one undo step. */
    _changeGraph(graph, description, change) {
        if (this._elementEdit?.element === graph && this._elementEdit.hasError) {
            // The change would have to replace the text that is still being corrected.
            this._toast('先修正輸入的錯誤，才能在畫布上修改這張圖。');
            return;
        }
        const before = JSON.parse(JSON.stringify(graph.serialize()));
        change();
        return this._recordGraphChange(graph, description, before);
    }

    _recordGraphChange(graph, description, before) {
        this._updateConnectedLines([graph.id]);
        this.renderer.markDirty();
        const joined = this._joinOpenEdit(graph);
        if (joined === 'refused') {
            this._restoreElementSnapshot(graph, before, this.elements.indexOf(graph));
            this._refreshUI();
            this._toast('多筆測資的輸入寫不下這個改動，請先按「完成」再改。', 4000);
            return false;
        }
        if (joined) return;
        const after = JSON.parse(JSON.stringify(graph.serialize()));
        if (JSON.stringify(before) === JSON.stringify(after)) return;
        const index = this.elements.indexOf(graph);
        this.history.push({
            description,
            undo: () => this._restoreElementSnapshot(graph, before, index),
            redo: () => this._restoreElementSnapshot(graph, after, index)
        });
        this._refreshUI();
    }

    /** Delete one node with the edges at it, or one edge (by index). The rest stays where it is. */
    _removeFromGraph(graph, { node = null, edge = -1 }) {
        if (node === null ? !graph.edges[edge] : !graph.nodes.has(node)) return;
        this._changeGraph(graph, node === null ? 'Delete graph edge' : 'Delete graph node', () => {
            if (node === null) graph.edges.splice(edge, 1);
            else {
                graph.nodes.delete(node);
                graph.edges = graph.edges.filter(({ u, v }) => u !== node && v !== node);
                if (graph.rootId === node) graph.rootId = null;
            }
            graph.syncText();
            graph._refitFrame();
        });
    }

    /** Start dragging a node of the selected graph. Returns false when the press is not on one. */
    _startNodeDrag(graph, wx, wy) {
        const node = graph.hitTestNode(wx, wy);
        if (!node) return false;
        const { x, y } = graph._nodeToWorld(node);
        this._nodeDrag = { graph, id: node.id, dx: x - wx, dy: y - wy, before: JSON.parse(JSON.stringify(graph.serialize())), started: false };
        this.canvas.style.cursor = 'grabbing';
        return true;
    }

    _moveNodeDrag(wx, wy) {
        const { graph, id, dx, dy } = this._nodeDrag;
        this._nodeDrag.started = true;
        graph.moveNodeTo(id, wx + dx, wy + dy);
        this._updateConnectedLines([graph.id]);
        this.renderer.markDirty();
    }

    _finishNodeDrag({ cancel = false } = {}) {
        const drag = this._nodeDrag;
        this._nodeDrag = null;
        this.canvas.style.cursor = '';
        if (!drag?.started) return;
        if (cancel) this._restoreElementSnapshot(drag.graph, drag.before, this.elements.indexOf(drag.graph));
        else this._recordGraphChange(drag.graph, 'Move graph node', drag.before);
    }

    /** Double-click: change a node's value or an edge's weight right there. Returns false when neither was hit. */
    _editGraphAt(graph, wx, wy) {
        const edge = !graph.hitTestNode(wx, wy) && graph.hitTestEdge(wx, wy);
        const node = edge ? null : graph.hitTestNode(wx, wy) || this._nodeNear(graph, wx, wy);
        if (node) this._editGraphNode(graph, node.id);
        else if (edge) this._editGraphEdge(graph, graph.edges.indexOf(edge), wx, wy);
        return Boolean(node || edge);
    }

    /** The node a double-click just missed. */
    _nodeNear(graph, wx, wy) {
        let nearest = null, distance = graph.nodeRadius + 10 / this.camera.zoom;
        for (const node of graph.nodes.values()) {
            const { x, y } = graph._nodeToWorld(node), away = Math.hypot(wx - x, wy - y);
            if (away <= distance) { nearest = node; distance = away; }
        }
        return nearest;
    }

    _editGraphNode(graph, id) {
        const node = graph.nodes.get(id);
        if (!node) return;
        const label = String(node.label ?? id), range = graph.source?.kind === 'segment' ? splitRangeLabel(label) : null;
        if (range && range.l !== range.r) {
            this._toast('這個值是由下面的節點算出來的，請改最底層的節點。', 3500);
            return;
        }
        this._openGraphInput(graph, {
            name: '節點的值', value: range?.value ?? label, edited: () => ({ node: id }),
            look: text => {
                const now = graph.nodes.get(id) || node, side = graph.nodeRadius * 2;
                const { fontSize, lineHeight, height, dy } = nodeLabelMetrics(this.ctx, text, graph.nodeRadius, { ...graph.labelSizes, rangeOf: range?.range });
                return {
                    ...graph.toWorldPoint(graph.x + 20 + now.x, graph.y + 20 + now.y + dy), width: side, height: range ? height : side,
                    angle: graph.rotation, fontSize, lineHeight, textHeight: height,
                    color: nodeLabelColor(now, graph.getEffectiveColor(graph.color), graph.overlay)
                };
            },
            save: value => {
                if (!value) return;
                if (range) return this._setArrayItem(graph, range.l, value);
                return this._changeGraph(graph, 'Rename graph node', () => {
                    graph.nodes.get(id).label = value;
                    graph.syncText();
                });
            },
            next: step => {
                const isInput = ({ label }) => { const part = range && splitRangeLabel(label); return !part || part.l === part.r; };
                const ids = [...graph.nodes.values()].filter(isInput).map(node => node.id), to = graph.nodes.get(ids[ids.indexOf(id) + step]);
                if (!to) return;
                this._bringIntoView(graph._nodeToWorld(to));
                this._editGraphNode(graph, to.id);
            },
            reopen: ({ graphNodes }) => {
                // With other nodes in the graph the same id may stand for another value.
                const now = graph.nodes.get(id);
                if (now && (graph.nodes.size === graphNodes.length || String(now.label ?? id) === label)) this._editGraphNode(graph, id);
            }
        });
    }

    /** Move the board when a point of it lies outside the window or close to its edge. */
    _bringIntoView({ x, y }) {
        const { camera, canvas } = this, { clientWidth: width, clientHeight: height } = canvas, margin = 70;
        const at = camera.worldToScreen(x, y);
        if (at.x >= margin && at.x <= width - margin && at.y >= margin && at.y <= height - margin) return;
        this._cancelCameraAnimation();
        camera.pan(width / 2 - at.x, height / 2 - at.y);
        this._showCameraMove();
        this._autosave({ camera: true });
    }

    /** Change one number of the array below a segment tree; every node above it is worked out again. False when it is no number. */
    _setArrayItem(graph, position, value) {
        const { kind, input, options } = graph.source;
        const source = { kind, options, input: replaceArrayItem(input, position - (options.zeroBased ? 0 : 1), value) };
        const found = generateStructure(source);
        if (found?.nodes?.length !== graph.nodes.size) {
            this._toast(found?.error || '這裡需要數字。', 'error');
            return false;
        }
        return this._changeGraph(graph, 'Edit array value', () => {
            graph.setStructure(found, { layout: 'tree', root: found.root, eulerTour: false, source });
        });
    }

    _editGraphEdge(graph, index, wx, wy) {
        const edge = graph.edges[index], value = String(edge.w ?? '');
        this._openGraphInput(graph, {
            name: '權重', value, edited: text => ({ edge: index, text }),
            look: text => {
                const { place, fontSize, lineHeight, height, dy } = edgeLabelMetrics(this.ctx, graph.edges, index);
                // Until its first frame an edge without a weight has no place for one yet.
                const at = place ? graph.toWorldPoint(graph.x + 20 + place.x, graph.y + 20 + place.y + dy) : { x: wx, y: wy };
                return {
                    ...at, width: this._textWidth(text, EDGE_LABEL_FONT) + fontSize * 2.2, height, angle: graph.rotation, fontSize, lineHeight, textHeight: height,
                    color: nodeLabelColor({ selected: graph.edges[index]?.selected }, graph.getEffectiveColor(graph.color), null)
                };
            },
            save: weight => this._changeGraph(graph, 'Edit edge weight', () => {
                graph.edges[index].w = weight || null;
                graph.syncText();
                graph._refitFrame();
            }),
            next: step => {
                const to = graph.edges[index + step];
                if (!to) return;
                const [a, b] = [to.u, to.v].map(id => graph._nodeToWorld(graph.nodes.get(id))), middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
                this._bringIntoView(middle);
                this._editGraphEdge(graph, index + step, middle.x, middle.y);
            },
            reopen: () => {
                const isSame = ({ u, v }) => u === edge.u && v === edge.v, now = graph.edges[index];
                const to = now && isSame(now) ? index : graph.edges.findIndex(isSame);
                if (to >= 0) this._editGraphEdge(graph, to, wx, wy);
            }
        });
    }

    /**
     * Type over a value of a graph where it stands (see _standInForValue). Enter or a click elsewhere saves, Tab
     * saves and goes on with the next value (`next(±1)`), Esc discards. `save` returns false for a value it refused. `edited(text)` tells the drawing which value the text box stands in for.
     */
    _openGraphInput(graph, { name, value, edited, look, save, next, reopen }) {
        this._inlineEdit?.finish();
        const overlay = document.getElementById('text-edit-overlay');
        if (!overlay) return;
        const rows = value.split('\n').length;       // labels of several rows, for example in a Fenwick tree
        overlay.maxLength = 64;
        overlay.value = value;
        const place = this._standInForValue(overlay, graph, look);
        overlay.setAttribute('aria-label', name);
        overlay.title = 'Enter 完成 · Tab 下一個 · Esc 取消';
        const show = () => {
            graph._editedValue = edited(overlay.value);
            this.renderer.markDirty();
            place();
        };
        graph.isEditingNode = true;                 // hides the handles
        show();
        overlay.focus({ preventScroll: true });
        overlay.select();
        let done = false;
        const close = keep => {
            if (done) return;
            done = true;
            this._inlineEdit = graph._editedValue = null;
            graph.isEditingNode = false;
            const lines = rows > 1 ? overlay.value.trim().split(/\s*\n\s*/) : [overlay.value.trim()];
            const text = lines.map(line => line.replace(/\s+/g, ' ')).join('\n');
            if (document.activeElement === overlay) {
                overlay.onblur = null;
                this.canvas.focus({ preventScroll: true });
            }
            this._closeValueEditor(overlay);
            this.renderer.markDirty();
            return keep && text !== value ? save(text) : undefined;
        };
        this._inlineEdit = { element: graph, overlay, place, value, finish: () => close(true), cancel: () => close(false), reopen };
        overlay.oninput = show;
        overlay.onblur = () => close(true);
        overlay.onkeydown = event => {
            if (isImeKey(event)) return;
            if (event.key === 'Enter') { event.preventDefault(); close(true); }
            if (event.key === 'Tab') { event.preventDefault(); if (close(true) !== false) next(event.shiftKey ? -1 : 1); }
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(false); }
        };
    }

    _textWidth(text, font) {
        const { ctx } = this;
        ctx.save();
        ctx.font = font;
        const { width } = ctx.measureText(text);
        ctx.restore();
        return width;
    }

    /** Fill in the graph items of the context menu for a right-click at a point. */
    _updateGraphMenu(hit, wx, wy) {
        const graph = hit?.type === 'graph' && !hit.locked ? hit : null;
        this._ctxNode = graph?.hitTestNode(wx, wy)?.id ?? null;
        const show = (id, visible) => { const item = document.getElementById(id); if (item) item.style.display = visible ? '' : 'none'; };
        show('ctx-edit-data', ['graph', 'tree', 'matrix', 'stack', 'queue', 'markdown'].includes(hit?.type) && !hit.locked);
        this._ctxEdge = graph && this._ctxNode === null ? graph.edges.indexOf(graph.hitTestEdge(wx, wy)) : -1;
        show('ctx-graph-root', this._ctxNode !== null);
        // A segment tree, a trie… is computed from its input as a whole.
        show('ctx-graph-remove-node', this._ctxNode !== null && !graph.source && graph.nodes.size > 1);
        show('ctx-graph-remove-edge', this._ctxEdge >= 0 && !graph.source);
        show('ctx-graph-relayout', graph);
        const matrix = hit?.type === 'matrix' && !hit.locked && hit.rows ? hit : null;
        const cell = matrix?.hitTestCell(wx, wy);
        this._ctxCell = cell ? `${cell.row},${cell.col}` : null;
        show('ctx-graph-play', graph?.nodes.size || matrix);
    }

    _bindGraphMenu() {
        const bind = (id, run) => document.getElementById(id)?.addEventListener('click', () => {
            const element = this._ctxTarget, node = this._ctxNode;
            this._hideContextMenu();
            if (element && !element.locked) run(element, node);
        });
        bind('ctx-edit-data', element => this._editElementData(element));
        bind('ctx-graph-play', (element, node) => {
            this.algorithmPlayer.open(element, { near: this._ctxCell });
            if (node !== null) this.algorithmPlayer.startAt(node);
        });
        bind('ctx-graph-root', (graph, node) => this._changeGraph(graph, 'Set root', () => {
            // Asking for a root means wanting to see it as one.
            graph.setLayout({ rootId: node, layout: graph.layout === 'general' || !graph.facts.isForest ? 'tree' : graph.layout });
        }));
        bind('ctx-graph-remove-node', (graph, node) => this._removeFromGraph(graph, { node }));
        bind('ctx-graph-remove-edge', graph => this._removeFromGraph(graph, { edge: this._ctxEdge }));
        bind('ctx-graph-relayout', graph => this._changeGraph(graph, 'Reset layout', () => graph.relayout()));
    }

    /** Open the right editor for any element that holds data. */
    _editElementData(element) {
        if (element.type === 'tree' || element.type === 'graph') this._showGraphDialog(element);
        else if (element.type === 'markdown') this._showMarkdownDialog(element);
        else if (['matrix', 'stack', 'queue'].includes(element.type)) this._showDataStructureDialog(element);
    }
}
