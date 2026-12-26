/**
 * Graph and tree importers. Both read text with graph/StructureInput.js and build a GraphElement: "圖論" draws
 * it as a graph, "樹" as a rooted tree. A row of numbers imported as a tree becomes a BST (TreeElement).
 *
 * JSON: [[u, v, w?], …] or { n?, edges: [[u, v, w?] | {u, v, w}], directed?, zeroBased? }; for a tree also
 * { parents: [...] } or [values…], where null is a missing child (level order).
 */
import { GraphElement } from '../../graph/GraphElement.js';
import { MAX_GRAPH_EDGES, parseStructure, valueList } from '../../graph/StructureInput.js';
import { MAX_TEST_CASES, splitTestCases } from '../../graph/TestCases.js';
import { layInRows } from '../../core/FreeSpot.js';
import { TreeElement } from '../../tree/TreeElement.js';
import { TreeParser } from '../../tree/TreeParser.js';
import { importError, IMPORT_LIMITS } from '../ImportInput.js';
import { inputText, isNumberToken, boolOption } from '../textUtils.js';

// Option names used by importer callers → StructureInput formats.
const FORMATS = {
    'edge-list': 'edge-list', 'adj-list': 'adjacency', adjacency: 'adjacency', rooted: 'edge-list',
    parent: 'parents', parents: 'parents', edge: 'edges', edges: 'edges'
};
const VALUE_TREES = ['bst', 'avl', 'rb', 'binary'];

function read(text, options = {}) {
    if (typeof text !== 'string' || !text.trim() || text.length > IMPORT_LIMITS.maxTextLength) return null;
    const parsed = {
        format: FORMATS[options.mode] || 'auto', root: options.root === undefined ? null : String(options.root),
        directed: boolOption(options, 'directed', undefined), zeroBased: boolOption(options, 'zeroBased', undefined)
    };
    // "rooted" rows are parent child: the one node without a parent is the root.
    if (options.mode === 'rooted' && parsed.root === null) parsed.root = parseStructure(text, { ...parsed, directed: true })?.root ?? null;
    return parseStructure(text, parsed);
}

/** Real edge lists share vertices; disjoint pairs look more like a table or prose. */
function sharesVertices(edges) {
    const seen = new Set();
    return edges.some(({ u, v }) => {
        const hit = seen.has(u) || seen.has(v);
        seen.add(u); seen.add(v);
        return hit;
    });
}

/** How sure we are that `text`, read as `found`, was meant as a graph / as a tree. */
export function structureConfidence(found, text) {
    if (!found || found.error) return { graph: 0, tree: 0 };
    if (found.format === 'values') {
        // Nothing but a tree in level order is written with "null" in it.
        return { graph: 0, tree: found.levelOrder && !TreeParser.buildLevelOrder(found.values).error ? 0.75 : 0.15 };
    }
    const { format, edges, isTree } = found;
    if (found.warning?.missing) return { graph: edges.length ? 0.3 : 0.1, tree: 0 };
    if (format === 'parents') return { graph: 0.2, tree: /\n/.test(text.trim()) && !/[ \t,]/.test(text.trim()) ? 0.5 : 0.8 };
    if (format === 'adjacency') return { graph: 0.72, tree: isTree ? 0.4 : 0 };
    if (format === 'edge-list') {
        if (!edges.length) return { graph: 0.35, tree: 0.3 };
        // "N N-1" is also how many tree problems are written: graph first, tree offered as the alternative.
        return found.header === 1 ? { graph: isTree ? 0.5 : 0.8, tree: isTree ? 0.85 : 0 }
            : { graph: isTree ? 0.8 : 0.86, tree: isTree ? 0.6 : 0 };
    }
    const shared = edges.length > 1 && sharesVertices(edges);
    if (edges.every(({ u, v, w }) => /^\d+$/.test(u) && /^\d+$/.test(v) && (w === null || isNumberToken(w)))) {
        if (edges.length < 2) return { graph: 0.3, tree: 0.29 };
        return { graph: shared ? 0.62 : 0.35, tree: isTree ? 0.64 : 0 };
    }
    // Named vertices: only arrows, or a weight on every row, tell them apart from prose.
    const rows = text.trim().split(/\r?\n/);
    const linked = rows.every(row => /->|=>|→|<-|--/.test(row));
    if (!shared || !(linked || edges.every(({ w }) => w !== null && isNumberToken(w)))) return { graph: 0.05, tree: 0 };
    return { graph: 0.75, tree: isTree ? 0.5 : 0 };
}

function edgeRow(edge) {
    const row = Array.isArray(edge) ? edge.slice(0, 3) : edge && typeof edge === 'object'
        ? [edge.u ?? edge.from ?? edge.source, edge.v ?? edge.to ?? edge.target, edge.w ?? edge.weight].filter(value => value != null) : [];
    const valid = row.length >= 2 && row.slice(0, 2).every(value => String(value).trim() !== '' && Number.isSafeInteger(Number(value))) &&
        (row.length < 3 || Number.isFinite(Number(row[2])));
    return valid ? row.map(value => String(value).trim()).join(' ') : null;
}

/** JSON graph → { text, options } or null. */
export function graphTextFromJson(json) {
    const edges = Array.isArray(json) ? json : json?.edges;
    if (!Array.isArray(edges) || edges.length > MAX_GRAPH_EDGES) return null;
    const rows = edges.map(edgeRow);
    if (rows.includes(null)) return null;
    const options = {};
    if (typeof json.directed === 'boolean') options.directed = json.directed;
    if (typeof json.zeroBased === 'boolean') options.zeroBased = json.zeroBased;
    if (json.n === undefined) return rows.length ? { text: rows.join('\n'), options: { ...options, mode: 'edges' } } : null;
    const n = Number(json.n);
    return Number.isSafeInteger(n) && n > 0 ? { text: [`${n} ${rows.length}`, ...rows].join('\n'), options } : null;
}

/** JSON tree → { text, options } or null. */
export function treeTextFromJson(json) {
    const isValue = value => (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.length <= 64);
    if (Array.isArray(json) && json.length && json.every(value => value === null || isValue(value))) {
        return { text: json.map(String).join(' '), options: { mode: 'values' } };
    }
    if (Array.isArray(json?.parents) && json.parents.every(value => Number.isSafeInteger(Number(value)))) {
        return { text: json.parents.join(' '), options: { mode: 'parents' } };       // one row: the first is no header
    }
    return Array.isArray(json?.edges) ? graphTextFromJson(json) : null;
}

/** The input as text plus options, and what it was read as. */
function resolve(input, ctx, fromJson) {
    let text = inputText(input), options = { ...(input.options || {}), ...(ctx?.options || {}) };
    if (input.kind === 'json') {
        const converted = fromJson(input.json);
        if (!converted) return null;
        text = converted.text;
        options = { ...converted.options, ...options };
    }
    const found = options.mode === 'values' ? valueList(TreeParser.splitValues(text)) : read(text, options);
    return found && { text, options, found };
}

function buildGraph({ text, options, found }, layout) {
    const el = new GraphElement(0, 0);
    el.setStructure(found, { text, layout, format: FORMATS[options.mode] || 'auto', eulerTour: options.treeType === 'euler' });
    return el;
}

/** The input of a problem with several test cases, read one by one, or null. */
function readTestCases(input, ctx) {
    const options = { ...(input.options || {}), ...(ctx?.options || {}) };
    const text = input.kind === 'json' || options.mode ? null : inputText(input);
    const split = typeof text === 'string' && text.length <= IMPORT_LIMITS.maxTextLength ? splitTestCases(text) : null;
    if (!split) return null;
    const { cases, announced } = split, asWritten = { ...options, zeroBased: options.zeroBased ?? split.zeroBased };
    const found = cases.slice(0, MAX_TEST_CASES).map(({ text, format }) => {
        const plain = read(text, asWritten), isPoint = plain?.nodes?.length === 1 && !plain.edges?.length;
        return { text, options, found: isPoint ? plain : read(text, { ...asWritten, mode: format }) };
    });
    return found.every(one => one.found?.nodes) ? Object.assign(found, { total: cases.length, announced: announced ?? cases.length }) : null;
}

function buildTestCases(cases, layoutOf) {
    // Better nothing than a part of it that looks complete.
    if (cases.announced > cases.total) throw importError(`還差 ${cases.announced - cases.total} 筆測資`);
    if (cases.total > MAX_TEST_CASES) throw importError(`一次最多匯入 ${MAX_TEST_CASES} 筆測資，這裡有 ${cases.total} 筆。`);
    const elements = cases.map(one => buildGraph({ ...one, options: { ...one.options, mode: undefined } }, layoutOf(one.found)));
    layInRows(elements);
    return { elements };
}

function requireComplete(resolved, message) {
    const { found } = resolved || {};
    if (!found) throw importError(message);
    if (found.error) throw importError(found.error);
    if (found.warning?.missing) throw importError(found.warning.message);
    return resolved;
}

export const graphImporter = {
    id: 'graph',
    label: '圖論',
    detect(input, ctx) {
        const cases = readTestCases(input, ctx);
        if (cases) return cases.every(one => one.found.isTree) ? 0.8 : 0.9;
        const resolved = resolve(input, ctx, graphTextFromJson);
        return resolved ? structureConfidence(resolved.found, resolved.text).graph : 0;
    },
    parse(input, ctx) {
        const message = '無法解析為圖：需要「N M」加 M 行邊、鄰接列表，或每行「u v [w]」。';
        const cases = readTestCases(input, ctx);
        if (cases) return buildTestCases(cases, found => found.isForest ? 'general' : 'auto');
        const resolved = requireComplete(resolve(input, ctx, graphTextFromJson), message);
        if (resolved.found.format === 'values') throw importError(message);
        return { elements: [buildGraph(resolved, resolved.found.isForest ? 'general' : 'auto')] };
    }
};

export const treeImporter = {
    id: 'tree',
    label: '樹',
    detect(input, ctx) {
        const cases = readTestCases(input, ctx);
        if (cases) return cases.every(one => one.found.isTree) ? 0.9 : 0;
        const resolved = resolve(input, ctx, treeTextFromJson);
        return resolved ? structureConfidence(resolved.found, resolved.text).tree : 0;
    },
    parse(input, ctx) {
        const message = '無法解析為樹：需要「N」加 N−1 行邊、父節點陣列或邊列表。';
        const cases = readTestCases(input, ctx);
        if (cases?.every(one => one.found.isTree)) return buildTestCases(cases, () => 'tree');
        const resolved = requireComplete(resolve(input, ctx, treeTextFromJson), message);
        const { text, options, found } = resolved;
        if (found.format === 'values') {
            const el = new TreeElement(0, 0);
            el.treeType = VALUE_TREES.includes(options.treeType) ? options.treeType : found.levelOrder ? 'binary' : 'bst';
            const mode = el.treeType === 'binary' ? 'level' : 'values';
            const error = el.buildFromText(TreeParser.listText(text, mode), mode);
            if (error) throw importError(error);
            return { elements: [el] };
        }
        if (!found.isForest || found.components > 1) throw importError(message);
        return { elements: [buildGraph(resolved, 'tree')] };
    }
};
