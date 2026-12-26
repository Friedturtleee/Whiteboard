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
    // "TODO: fix this" is prose. In a list with names, some neighbour has a row of its own.
    if (format === 'adjacency' && found.directed && !found.nodes.every(name => /^\d+$/.test(name))) {
        const heads = new Set([...edges.map(({ u }) => u), ...Array.from(text.matchAll(/^\s*(\S+?)\s*[:：]\s*$/gm), ([, name]) => name)]);
        if (!edges.some(({ v }) => heads.has(v))) return { graph: 0.2, tree: 0 };
    }
    if (format === 'adjacency') return { graph: 0.72, tree: isTree ? 0.4 : 0 };
    // A word on its own is a word, not a vertex.
    if (found.nodes.some(name => !/^\d+$/.test(name)) && !edges.some(({ u, v }) => !/^\d+$/.test(u) || !/^\d+$/.test(v))) return { graph: 0.1, tree: 0 };
    if (format === 'edge-list') {
        if (!edges.length) return { graph: 0.35, tree: 0.3 };
        // "N N-1" is also how many tree problems are written: graph first, tree offered as the alternative.
        return found.header === 1 ? { graph: isTree ? 0.5 : 0.8, tree: isTree ? 0.85 : 0 }
            : { graph: isTree ? 0.8 : 0.86, tree: isTree ? 0.6 : 0 };
    }
    const shared = edges.length > 1 && sharesVertices(edges);
    if (edges.every(({ u, v, w }) => /^\d+$/.test(u) && /^\d+$/.test(v) && (w === null || isNumberToken(w)))) {
        if (edges.length < 2) return { graph: 0.3, tree: 0.29 };
        if (edges.length > 2 && found.nodes.length <= 2) return { graph: 0.3, tree: 0 };       // a table of 0 and 1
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

/* ── Contest input that holds more than a header and edges ─────────────────── */

const isCount = token => /^\d{1,9}$/.test(token);
const joined = rows => rows.map(row => row.join(' ')).join('\n');

/** A header, one value for every vertex, then the edges: from `rows[at]` on, or null. */
function readValued(rows, at, isTree) {
    const head = rows[at];
    if (!(head?.length <= 4) || !head.every(isCount) || (!isTree && head.length < 2)) return null;
    const [n, m] = isTree ? [Number(head[0]), head[0] - 1] : head.map(Number);
    const values = rows[at + 1], edges = rows.slice(at + 2, at + 2 + m), width = edges[0]?.length ?? 2;
    if (n < 1 || values?.length !== n || !values.every(isNumberToken) || edges.length !== m || width < 2 || width > 3) return null;
    if (!edges.every(row => row.length === width && row[0] !== row[1] && row.slice(0, 2).every(id => isCount(id) && Number(id) <= n))) return null;
    // The same pair twice: queries below an array ("l r").
    if (new Set(edges.map(row => row.slice(0, 2).join(' '))).size < m) return null;
    return { text: joined([isTree ? [n] : [n, m], ...edges]), values, width, used: 2 + m };
}

/** One graph with values, maybe with queries below it, or "T" and T of them. */
function readValuedCases(rows) {
    for (const isTree of [false, true]) {
        const one = readValued(rows, 0, isTree), left = one && rows.length - one.used;
        // As many queries as the header says, or their number on a line of its own.
        const isCounted = left && (rows[0].slice(1).some(count => Number(count) === left) || (rows[one.used].length === 1 && Number(rows[one.used][0]) === left - 1));
        if (one?.values.length > 1 && one.values.length !== one.width && (!left || isCounted)) return [one];
        const cases = [];
        let at = 1;
        for (let next; (next = readValued(rows, at, isTree)); at += next.used) cases.push(next);
        if (rows[0].length === 1 && cases.length === Number(rows[0][0]) && cases.length <= MAX_TEST_CASES && at === rows.length &&
            cases.some(({ values }) => values.length > 1)) return cases;
    }
    return null;
}

/** "A B K" + K pairs of two sides that both count from 1: left 1 2 …, right 1' 2' …, or null. */
function readTwoSides(rows, text) {
    const [a, b, k] = rows[0].map(Number), pairs = rows.slice(1), width = pairs[0].length;
    const isSide = (token, size) => isCount(token) && Number(token) >= 1 && Number(token) <= size;
    if (rows[0].length !== 3 || pairs.length !== k || k === b || width < 2 || width > 3 || a + b > 500) return null;
    if (!pairs.every(row => row.length === width && isSide(row[0], a) && isSide(row[1], b))) return null;
    // As wide as the header, it may be a table: only pairs that meet are surely edges, and Excel copies tabs.
    const meet = side => new Set(pairs.map(row => Number(row[side]))).size < k;
    if (width === 3 && (/\t/.test(text) || !(meet(0) || meet(1)))) return null;
    const edges = pairs.map(([u, v, ...w]) => [String(Number(u)), `${Number(v)}'`, ...w]), used = new Set(edges.flatMap(row => row.slice(0, 2)));
    const sides = [Array.from({ length: a }, (_, index) => String(index + 1)), Array.from({ length: b }, (_, index) => `${index + 1}'`)];
    return [{ text: joined([...edges, ...sides.flat().filter(name => !used.has(name)).map(name => [name])]), sides }];
}

/** "N Q", the parents of 2 … N, and Q rows of queries, or null. */
function readParents(rows) {
    const [[n, q], parents] = rows;
    return rows[0].length === 2 && n > 4 && rows.length - 2 === Number(q) && parents.length === n - 1 && parents.every(isCount) &&
        rows.slice(2).every(row => row.length < parents.length)                 // "5 4" + 5 rows of 4 is a matrix
        ? [{ text: joined([[n], parents]), used: 2, format: 'parents' }] : null;
}

/** "N M S T" + M edges, or null. */
function readFlow(rows) {
    const [n, m, s, t] = rows[0].map(Number), edges = rows.slice(1);
    return rows[0].length === 4 && edges.length === m && s !== t && Math.min(s, t) >= 0 && Math.max(s, t) <= n &&
        edges.every(row => (row.length === 2 || row.length === 3) && row.slice(0, 2).every(id => isCount(id) && Number(id) <= n)) ? [{ text: joined([[n, m], ...edges]) }] : null;
}

/**
 * Graphs that StructureInput.js cannot read by itself, because their input has more than edges: values of the
 * vertices, two sides, source and sink, or queries below parents. Result: { cases, isTree, unread } or null; a case
 * is { text, options, found, values?, sides? } with the text of the graph alone, `unread` the line of the first query.
 */
function readContestGraphs(input, ctx) {
    const options = { ...(input.options || {}), ...(ctx?.options || {}) }, text = inputText(input);
    if (options.mode || text.length > IMPORT_LIMITS.maxTextLength || !/^\s*\d[\d \t,]*[\r\n]/.test(text)) return null;
    const lines = [];
    const rows = text.split(/\r\n?|\n/).map((line, index) => {
        const row = line.split(/[\s,]+/).filter(Boolean);
        if (row.length) lines.push(index + 1);
        return row;
    }).filter(row => row.length);
    if (rows.length < 3 || rows[0].length > 4 || !rows[0].every(isCount)) return null;
    for (const readCases of [readValuedCases, readTwoSides, readFlow, readParents]) {
        const cases = readCases(rows, text)?.map(one => ({ ...one, options, found: read(one.text, options) }));
        // Pairs below an array are often queries; edges connect everything.
        if (cases?.every(({ found, values, format }) => found?.nodes && !found.error && !found.warning &&
            (!values || found.components === 1) && (!format || found.format === format))) {
            return { cases, isTree: cases.every(({ found, sides }) => found.isTree && !sides), unread: cases.length === 1 ? lines[cases[0].used] : undefined };
        }
    }
    return null;
}

const SIDE_GAP = 190, VERTEX_GAP = 70;

function buildContestGraphs({ cases, unread }, layoutOf) {
    const elements = cases.map(({ values, sides, ...one }) => {
        const el = buildGraph(one, layoutOf(one.found));
        if (values) one.found.nodes.forEach((id, index) => { el.nodes.get(id).nodeWeight = values[index]; });
        if (sides) {
            const height = Math.max(...sides.map(side => side.length));
            sides.forEach((side, column) => side.forEach((id, row) => Object.assign(el.nodes.get(id),
                { x: column * SIDE_GAP, y: (row + (height - side.length) / 2) * VERTEX_GAP })));
            el.width = el.height = 0;
        }
        el._fitRenderedBounds();
        return el;
    });
    if (elements.length > 1) layInRows(elements);
    return { elements, unread };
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
        const contest = readContestGraphs(input, ctx);
        if (contest) return contest.isTree ? 0.8 : 0.9;
        const resolved = resolve(input, ctx, graphTextFromJson);
        return resolved ? structureConfidence(resolved.found, resolved.text).graph : 0;
    },
    parse(input, ctx) {
        const message = '無法解析為圖：需要「N M」加 M 行邊、鄰接列表，或每行「u v [w]」。';
        const cases = readTestCases(input, ctx);
        if (cases) return buildTestCases(cases, found => found.isForest ? 'general' : 'auto');
        const contest = readContestGraphs(input, ctx);
        if (contest) return buildContestGraphs(contest, found => found.isForest ? 'general' : 'auto');
        const resolved = requireComplete(resolve(input, ctx, graphTextFromJson), message);
        if (resolved.found.format === 'values') throw importError(message);
        return { elements: [buildGraph(resolved, resolved.found.isForest ? 'general' : 'auto')], unread: resolved.found.warning?.line };
    }
};

export const treeImporter = {
    id: 'tree',
    label: '樹',
    detect(input, ctx) {
        const cases = readTestCases(input, ctx);
        if (cases) return cases.every(one => one.found.isTree) ? 0.9 : 0;
        const contest = readContestGraphs(input, ctx);
        if (contest) return contest.isTree ? 0.9 : 0;
        const resolved = resolve(input, ctx, treeTextFromJson);
        return resolved ? structureConfidence(resolved.found, resolved.text).tree : 0;
    },
    parse(input, ctx) {
        const message = '無法解析為樹：需要「N」加 N−1 行邊、父節點陣列或邊列表。';
        const cases = readTestCases(input, ctx);
        if (cases?.every(one => one.found.isTree)) return buildTestCases(cases, () => 'tree');
        const contest = readContestGraphs(input, ctx);
        if (contest?.isTree) return buildContestGraphs(contest, () => 'tree');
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
        return { elements: [buildGraph(resolved, 'tree')], unread: found.warning?.line };
    }
};
