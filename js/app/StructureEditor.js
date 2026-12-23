/**
 * The one editor for graphs and trees: paste or type, and the drawing on the board follows.
 *
 * Edges and parents make a GraphElement (shown as a rooted tree or as a graph); a list of values makes a
 * TreeElement (BST, AVL, red-black, level-order binary). The kind follows the input until the user picks
 * one, and the element is replaced by one of the other type, under the same id, when it changes.
 * Segment trees, heaps, Fenwick trees, tries and disjoint sets are GraphElements that remember their input
 * (`source`, see ../graph/StructureGenerators.js).
 * Also here: what can be done to a graph on the canvas itself (drag, rename, weights, root, new edge).
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { isImeKey } from '../core/InputMethod.js';
import { GraphElement } from '../graph/GraphElement.js';
import { DEFAULT_OPTIONS, GENERATED_KINDS, generateStructure, randomSource, structureOptions } from '../graph/StructureGenerators.js';
import { describeStructure, parseStructure } from '../graph/StructureInput.js';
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
    ['BST', '8 3 10 1 6 14 4 7 13']
];

/** Values to offer in the "random" row: a connected graph with `m` edges, or a tree. */
export function randomStructure({ kind, n, m, weighted }, random = Math.random) {
    const pick = limit => Math.floor(random() * limit);
    const count = Math.max(1, Math.min(200, Math.floor(n) || 1));
    const order = Array.from({ length: count }, (_, index) => index + 1);
    for (let index = count - 1; index > 0; index--) {
        const other = pick(index + 1);
        [order[index], order[other]] = [order[other], order[index]];
    }
    if (kind === 'values') return order.join(' ');
    const row = (u, v) => weighted ? `${u} ${v} ${pick(20) + 1}` : `${u} ${v}`;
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
        layout: 'auto', root: null, euler: false, options: { ...DEFAULT_OPTIONS } };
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

        const updateGraph = (edit, found) => {
            const graph = elementOf(edit, 'graph');
            const text = found.newHeader ? state.text.replace(firstLine(state.text), found.newHeader) : state.text;
            graph.setStructure(found, { text, format: state.format, layout: state.layout, root: state.root, eulerTour: state.euler });
            const { facts } = graph;
            controls.directed.setAttribute('aria-pressed', String(graph.directed));
            controls.root.placeholder = facts.root === null ? '' : graph.nameOf(facts.root);
            controls.rootField.hidden = !graph.isRooted;
            controls.layout.set(state.layout);
            return { warning: Boolean(found.warning), status: summary(found) };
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
            return { status: generatedSummary(state.kind, found) };
        };

        const update = edit => {
            state.text = field.value;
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
            body.replaceChildren(controls.kind.root, field.root, controls.examples, controls.graphOptions, controls.generatedOptions, controls.more, controls.random);
            if (state.text.trim()) {
                // Describe what is there without rebuilding it.
                controls.showKind();
                if (isGenerated(state.kind)) {
                    const found = generateStructure({ kind: state.kind, input: state.text, options: state.options[state.kind] });
                    edit.panel.setStatus(found?.nodes ? generatedSummary(state.kind, found) : '');
                    return;
                }
                controls.layout.set(state.layout);
                controls.directed.setAttribute('aria-pressed', String(Boolean(element.directed)));
                const graph = element.type === 'graph' ? element : null;
                controls.root.placeholder = graph ? graph.nameOf(graph.facts.root) : String(element.root?.value ?? '');
                controls.rootField.hidden = Boolean(graph && !graph.isRooted);
                const found = state.kind === 'graph' && parse();
                edit.panel.setStatus(found?.nodes ? summary(found)
                    : joinStatus([controls.kindLabels[state.kind], `節點 ${element.getConnectionPorts().length}`]));
            } else update(edit);
        };

        /** After a change on the canvas: show it here too, or the next preview would take it back. */
        const reload = edit => {
            if (VALUE_KINDS[state.kind]) return;        // a list of values cannot hold it, see treeOverrides()
            const now = readStructureState(edit.element);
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
            draft: () => JSON.stringify([state.kind, field.value, state.format, state.directed, state.zeroBased, state.layout, state.root, state.euler, state.options[state.kind]])
        });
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
            return h('label', { className: 'editor-field' }, h('span', {}, label), node);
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

        const more = h('details', { className: 'editor-more' }, h('summary', {}, '更多選項'), h('div', { className: 'editor-row' },
            select('格式', [['auto', '自動'], ...Object.entries(FORMAT_LABELS)], state.format, value => { state.format = value; edit.preview(); }),
            select('編號', [['auto', '自動'], ['0', '從 0 開始'], ['1', '從 1 開始']], state.zeroBased === null ? 'auto' : state.zeroBased ? '0' : '1',
                value => { state.zeroBased = value === 'auto' ? null : value === '0'; edit.preview(); }),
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
                segment: () => [operation([['sum', '總和'], ['min', '最小值'], ['max', '最大值']]),
                    toggle('從 0 開始', options.zeroBased, zeroBased => set({ zeroBased }))],
                heap: () => [operation([['min', '最小堆積'], ['max', '最大堆積']])],
                dsu: () => [toggle('路徑壓縮', options.compress, compress => set({ compress }), '尋找根的時候，把沿途的節點直接接到根')]
            }[kind]?.() ?? []);
            generatedOptions.hidden = !generatedOptions.childElementCount;
        };

        const number = (label, value, max) => {
            const input = h('input', { type: 'number', min: 1, max, value, 'aria-label': label });
            return { input, root: h('label', { className: 'editor-field' }, h('span', {}, label), input) };
        };
        const n = number('N', 8, 200), m = number('M', 10, 2000);
        let weighted = false, randomKind = 'tree';
        const weight = toggle('帶權', false, value => { weighted = value; });
        const syncRandom = () => {
            const generated = isGenerated(state.kind);
            shape.root.hidden = generated;
            m.root.hidden = generated || randomKind !== 'graph';
            weight.hidden = generated || randomKind === 'values';
        };
        const shape = segments('隨機產生', [['tree', '樹'], ['graph', '一般圖'], ['values', '數值']],
            value => { randomKind = value; syncRandom(); });
        shape.set(randomKind);
        const random = h('details', { className: 'editor-more' }, h('summary', {}, '隨機產生'), h('div', { className: 'editor-row' },
            shape.root, n.root, m.root, weight, h('button', {
                type: 'button', className: 'editor-toggle',
                onclick: () => {
                    if (isGenerated(state.kind)) { setText(randomSource(state.kind, Number(n.input.value))); return; }
                    if ((randomKind === 'values') !== (state.kind !== 'graph')) state.kind = randomKind === 'values' ? 'bst' : 'graph';
                    chooseKind();
                    setText(randomStructure({ kind: randomKind, n: Number(n.input.value), m: Number(m.input.value), weighted }));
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
        return { kind, showKind, kindLabels, examples, layout, directed, root, rootField, graphOptions, generatedOptions, more, random };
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
        this._recordGraphChange(graph, description, before);
    }

    _recordGraphChange(graph, description, before) {
        this._updateConnectedLines([graph.id]);
        this.renderer.markDirty();
        if (this._joinOpenEdit(graph)) return;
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

    /** Double-click: rename a node, or set an edge's weight. Returns false when neither was hit. */
    _editGraphAt(graph, wx, wy) {
        const node = graph.hitTestNode(wx, wy);
        const edge = !node && graph.hitTestEdge(wx, wy);
        if (node) this._editGraphNode(graph, node.id);
        else if (edge) this._editGraphEdge(graph, graph.edges.indexOf(edge), wx, wy);
        return Boolean(node || edge);
    }

    _editGraphNode(graph, id) {
        const node = graph.nodes.get(id);
        if (!node) return;
        this._openGraphInput(graph, graph._nodeToWorld(node), String(node.label ?? id), graph.nodeRadius * 2, value => {
            if (value) this._changeGraph(graph, 'Rename graph node', () => {
                graph.nodes.get(id).label = value;
                graph.syncText();
            });
        }, () => this._editGraphNode(graph, id));
    }

    _editGraphEdge(graph, index, wx, wy) {
        const edge = graph.edges[index];
        const [u, v] = [graph.nodes.get(edge.u), graph.nodes.get(edge.v)].map(end => graph._nodeToWorld(end));
        const at = edge.u === edge.v ? { x: wx, y: wy } : { x: (u.x + v.x) / 2, y: (u.y + v.y) / 2 };
        this._openGraphInput(graph, at, String(edge.w ?? ''), 44, value => {
            this._changeGraph(graph, 'Edit edge weight', () => {
                graph.edges[index].w = value || null;
                graph.syncText();
                graph._refitFrame();
            });
        }, () => {
            const now = graph.edges[index];
            if (now?.u === edge.u && now.v === edge.v) this._editGraphEdge(graph, index, wx, wy);
        });
    }

    /** A small text box over the board. Enter or a click elsewhere saves, Esc discards. */
    _openGraphInput(graph, at, value, worldWidth, save, reopen) {
        this._inlineEdit?.finish();
        const overlay = document.getElementById('text-edit-overlay');
        if (!overlay) return;
        const { x, y } = this.camera.worldToScreen(at.x, at.y);
        const canvas = this.canvas.getBoundingClientRect();
        const rows = value.split('\n').length;       // nodes of a segment tree have two
        const width = Math.max(64, worldWidth * this.camera.zoom), height = 2 + rows * 30;
        overlay.className = 'graph-inline-input';
        overlay.style.cssText = `display:block;left:${canvas.left + x - width / 2}px;top:${canvas.top + y - height / 2}px;width:${width}px;height:${height}px;`;
        overlay.maxLength = 64;
        overlay.value = value;
        overlay.focus({ preventScroll: true });
        overlay.select();
        let done = false;
        const close = keep => {
            if (done) return;
            done = true;
            this._inlineEdit = null;
            overlay.onblur = overlay.onkeydown = overlay.oninput = null;
            overlay.className = '';
            overlay.style.cssText = 'display:none';
            const lines = rows > 1 ? overlay.value.trim().split(/\s*\n\s*/) : [overlay.value.trim()];
            const text = lines.map(line => line.replace(/\s+/g, ' ')).join('\n');
            if (document.activeElement === overlay) this.canvas.focus({ preventScroll: true });
            if (keep && text !== value) save(text);
        };
        this._inlineEdit = { element: graph, overlay, value, finish: () => close(true), cancel: () => close(false), reopen };
        overlay.oninput = null;
        overlay.onblur = () => close(true);
        overlay.onkeydown = event => {
            if (isImeKey(event)) return;
            if (event.key === 'Enter') { event.preventDefault(); close(true); }
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(false); }
        };
    }

    /** Fill in the graph items of the context menu for a right-click at a point. */
    _updateGraphMenu(hit, wx, wy) {
        const graph = hit?.type === 'graph' && !hit.locked ? hit : null;
        this._ctxNode = graph?.hitTestNode(wx, wy)?.id ?? null;
        const show = (id, visible) => { const item = document.getElementById(id); if (item) item.style.display = visible ? '' : 'none'; };
        show('ctx-edit-data', ['graph', 'tree', 'matrix', 'stack', 'queue', 'markdown'].includes(hit?.type) && !hit.locked);
        show('ctx-graph-root', this._ctxNode !== null);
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
        bind('ctx-graph-relayout', graph => this._changeGraph(graph, 'Reset layout', () => graph.relayout()));
    }

    /** Open the right editor for any element that holds data. */
    _editElementData(element) {
        if (element.type === 'tree' || element.type === 'graph') this._showGraphDialog(element);
        else if (element.type === 'markdown') this._showMarkdownDialog(element);
        else if (['matrix', 'stack', 'queue'].includes(element.type)) this._showDataStructureDialog(element);
    }
}
