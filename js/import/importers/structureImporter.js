/**
 * Graph and tree importers. Both read text with graph/StructureInput.js and build a GraphElement: "圖論" draws
 * it as a graph, "樹" as a rooted tree. A row of numbers imported as a tree becomes a BST (TreeElement).
 *
 * JSON: [[u, v, w?], …] or { n?, edges: [[u, v, w?] | {u, v, w}], directed?, zeroBased? }; for a tree also
 * { parents: [...] } or [values…].
 */
import { GraphElement } from '../../graph/GraphElement.js';
import { MAX_GRAPH_EDGES, parseStructure } from '../../graph/StructureInput.js';
import { TreeElement } from '../../tree/TreeElement.js?v=2';
import { importError, IMPORT_LIMITS } from '../ImportInput.js';
import { inputText, isNumberToken, boolOption } from '../textUtils.js';

// Option names used by importer callers → StructureInput formats.
const FORMATS = {
    'edge-list': 'edge-list', 'adj-list': 'adjacency', adjacency: 'adjacency', rooted: 'edge-list',
    parent: 'parents', parents: 'parents', edge: 'edges', edges: 'edges'
};
const VALUE_TREES = ['bst', 'avl', 'rb'];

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
    if (!found || found.error || found.format === 'values') return { graph: 0, tree: found?.format === 'values' ? 0.15 : 0 };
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
    if (Array.isArray(json) && json.length && json.every(isValue)) return { text: json.join(' '), options: { mode: 'values' } };
    if (Array.isArray(json?.parents) && json.parents.every(value => Number.isSafeInteger(Number(value)))) {
        return { text: json.parents.join('\n'), options: { mode: 'parents' } };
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
    const found = options.mode === 'values' ? { format: 'values' } : read(text, options);
    return found && { text, options, found };
}

function buildGraph({ text, options, found }, layout) {
    const el = new GraphElement(0, 0);
    el.setStructure(found, {
        text, layout, format: FORMATS[options.mode] || 'auto', eulerTour: options.treeType === 'euler',
        root: found.root === found.nodes[0] ? null : found.root
    });
    return el;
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
        const resolved = resolve(input, ctx, graphTextFromJson);
        return resolved ? structureConfidence(resolved.found, resolved.text).graph : 0;
    },
    parse(input, ctx) {
        const message = '無法解析為圖：需要「N M」加 M 行邊、鄰接列表，或每行「u v [w]」。';
        const resolved = requireComplete(resolve(input, ctx, graphTextFromJson), message);
        if (resolved.found.format === 'values') throw importError(message);
        return { elements: [buildGraph(resolved, resolved.found.isForest ? 'general' : 'auto')] };
    }
};

export const treeImporter = {
    id: 'tree',
    label: '樹',
    detect(input, ctx) {
        const resolved = resolve(input, ctx, treeTextFromJson);
        return resolved ? structureConfidence(resolved.found, resolved.text).tree : 0;
    },
    parse(input, ctx) {
        const message = '無法解析為樹：需要「N」加 N−1 行邊、父節點陣列或邊列表。';
        const resolved = requireComplete(resolve(input, ctx, treeTextFromJson), message);
        const { text, options, found } = resolved;
        if (found.format === 'values') {
            const el = new TreeElement(0, 0);
            const levelOrder = options.treeType === 'binary';
            el.treeType = levelOrder || VALUE_TREES.includes(options.treeType) ? options.treeType : 'bst';
            const error = el.buildFromText(text, levelOrder ? 'level' : 'values');
            if (error) throw importError(error);
            return { elements: [el] };
        }
        if (!found.isForest || found.components > 1) throw importError(message);
        return { elements: [buildGraph(resolved, 'tree')] };
    }
};
