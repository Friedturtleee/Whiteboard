/**
 * Tree importer — reuses TreeParser. Recognized text:
 *   "N" + N−1 rows "u v [w]"           (contest format)
 *   "N N−1" + N−1 rows                 (graph-style header; header is dropped)
 *   "N" + one row of N−1 parents p2…pN (Codeforces parent line)
 *   "N" + one row of N parents (root marked 0 / −1)
 *   one parent per line                (parent array)
 *   header-less "u v [w]" rows
 *   one row of values                  (built as a BST; low confidence)
 * JSON: { parents: [...] } | { edges: [[u, v, w?]…] } | [values…] (with hint tree).
 */
import { TreeParser, MAX_TREE_NODES } from '../../tree/TreeParser.js';
import { TreeElement } from '../../tree/TreeElement.js?v=2';
import { importError, IMPORT_LIMITS } from '../ImportInput.js';
import { inputText, contentLines, splitWhitespace, isIntegerToken, edgeRows } from '../textUtils.js';

const TREE_TYPES = ['tree', 'binary', 'bst', 'avl', 'rb', 'euler'];
const MODES = ['auto', 'rooted', 'parent', 'edge', 'values'];

function valid(text, mode, zeroBased = false) {
    const lines = contentLines(text);
    let result;
    if (mode === 'parent') result = TreeParser.parseParentFormat(lines);
    else if (mode === 'edge') result = TreeParser.parseEdgeFormat(lines);
    else if (mode === 'rooted') result = TreeParser.parseRootedFormat(lines);
    else if (mode === 'values') return lines.length > 0;
    else result = TreeParser.autoDetectAndParse(lines.join('\n'), 'tree', zeroBased);
    return Boolean(result && !result.error && result.root);
}

function plan(text, mode, confidence, extra = {}) {
    return valid(text, mode, extra.zeroBased) ? { text, mode, confidence, zeroBased: false, ...extra } : null;
}

/** Work out how to read tree text: { text, mode, confidence, treeType? } or null. */
export function analyzeTreeText(source, options = {}) {
    if (typeof source !== 'string' || !source.trim() || source.length > IMPORT_LIMITS.maxTextLength) return null;
    const lines = contentLines(source);
    const text = lines.join('\n');
    if (MODES.includes(options.mode) && options.mode !== 'auto') {
        return plan(text, options.mode, 0.5);
    }
    const header = splitWhitespace(lines[0]);
    const headerN = header.length === 1 && isIntegerToken(header[0]) ? Number(header[0]) : null;

    if (headerN !== null && headerN > 0 && headerN <= MAX_TREE_NODES && lines.length === 2) {
        const values = splitWhitespace(lines[1]);
        if (values.every(isIntegerToken)) {
            // "N" + p2 … pN (one parent per non-root vertex).
            if (values.length === headerN - 1 && headerN > 1) {
                const zero = values.some(value => Number(value) === 0);
                const first = zero ? 1 : 2;
                const edges = values.map((parent, index) => `${parent} ${index + first}`);
                const found = plan(`${headerN}\n${edges.join('\n')}`, 'auto', 0.8);
                if (found) return found;
            }
            // "N" + p1 … pN with the root marked 0 / -1 / itself.
            if (values.length === headerN) {
                const found = plan(values.join('\n'), 'parent', 0.6);
                if (found) return found;
            }
        }
    }
    if (header.length === 2 && header.every(isIntegerToken) &&
        Number(header[1]) === Number(header[0]) - 1 && lines.length === Number(header[0])) {
        const found = plan(`${header[0]}\n${lines.slice(1).join('\n')}`, 'auto', 0.6);
        if (found) return found;
    }
    if (headerN !== null && lines.length > 1 && lines.slice(1).every(line => splitWhitespace(line).length >= 2)) {
        const found = plan(text, 'auto', 0.85);
        if (found) return found;
    }
    if (lines.length >= 2 && lines.every(line => isIntegerToken(line))) {
        const found = plan(text, 'parent', 0.5);
        if (found) return found;
    }
    if (header.length >= 2 && edgeRows(lines)) {
        const found = plan(text, 'edge', lines.length >= 2 ? 0.64 : 0.3);
        if (found) return found;
    }
    if (lines.length === 1 && header.length > 1 && header.length <= MAX_TREE_NODES &&
        header.every(token => /^-?\d+(\.\d+)?$/.test(token))) {
        return { text, mode: 'values', confidence: 0.15, zeroBased: false, treeType: 'bst' };
    }
    return null;
}

/** JSON tree → text (for an explicit tree hint). */
export function treeTextFromJson(json) {
    if (Array.isArray(json)) {
        if (!json.length || json.length > MAX_TREE_NODES || !json.every(value =>
            (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.length <= 64))) return null;
        return { text: json.join(' '), mode: 'values' };
    }
    if (!json || typeof json !== 'object') return null;
    if (Array.isArray(json.parents)) {
        if (json.parents.length > MAX_TREE_NODES || !json.parents.every(value => Number.isSafeInteger(Number(value)))) return null;
        return { text: json.parents.join('\n'), mode: 'parent' };
    }
    if (Array.isArray(json.edges)) {
        if (json.edges.length > MAX_TREE_NODES * 2) return null;
        const rows = [];
        for (const edge of json.edges) {
            const row = Array.isArray(edge) ? edge : [edge?.u, edge?.v, edge?.w].filter(value => value !== undefined && value !== null);
            if (row.length < 2 || row.length > 3 || !row.slice(0, 2).every(value => Number.isSafeInteger(Number(value))) ||
                (row.length === 3 && !Number.isFinite(Number(row[2])))) return null;
            rows.push(row.join(' '));
        }
        if (json.n !== undefined) {
            const n = Number(json.n);
            if (!Number.isSafeInteger(n) || n < 1 || n > MAX_TREE_NODES) return null;
            return { text: `${n}${rows.length ? '\n' : ''}${rows.join('\n')}`, mode: 'auto' };
        }
        return { text: rows.join('\n'), mode: 'edge' };
    }
    return null;
}

function resolve(input, ctx) {
    const options = { ...(input.options || {}), ...(ctx?.options || {}) };
    if (input.kind === 'json') {
        const fromJson = treeTextFromJson(input.json);
        if (!fromJson) return null;
        const found = analyzeTreeText(fromJson.text, { ...options, mode: options.mode || fromJson.mode });
        return found && { plan: found, options };
    }
    const found = analyzeTreeText(inputText(input), options);
    return found && { plan: found, options };
}

export const treeImporter = {
    id: 'tree',
    label: '樹',
    detect(input, ctx) {
        return resolve(input, ctx)?.plan.confidence || 0;
    },
    parse(input, ctx) {
        const resolved = resolve(input, ctx);
        if (!resolved) throw importError('無法解析為樹：需要「N」加 N−1 行邊、父節點陣列或邊列表。');
        const { plan: found, options } = resolved;
        const el = new TreeElement(0, 0);
        const treeType = TREE_TYPES.includes(options.treeType) ? options.treeType : (found.treeType || 'tree');
        el.treeType = treeType;
        const zeroBased = typeof options.zeroBased === 'boolean' ? options.zeroBased : found.zeroBased;
        const error = el.buildFromText(found.text, found.mode, zeroBased);
        if (error) throw importError(error);
        return { elements: [el] };
    }
};
