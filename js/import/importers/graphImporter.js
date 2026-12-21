/**
 * Graph importer — reuses GraphParser formats:
 *   edge list   "N M" + M rows "u v [w]"
 *   adjacency   "N" + N rows "deg v1 … vdeg"
 *   header-less "u v [w]" rows (N and M are inferred)
 * JSON: [[u, v, w?], …] or { n, edges: [[u, v, w?] | {u, v, w}], directed?, zeroBased? }.
 */
import { GraphParser } from '../../graph/GraphParser.js';
import { GraphElement } from '../../graph/GraphElement.js';
import { importError, IMPORT_LIMITS } from '../ImportInput.js';
import { inputText, contentLines, splitWhitespace, isIntegerToken, edgeRows, boolOption } from '../textUtils.js';

const MAX_NODES = 500;
const MAX_EDGES = 100000;

function parses(text, zeroBased, mode) {
    const result = GraphParser.parse(text, false, zeroBased, mode);
    return Boolean(result && !result.error);
}

/** Pick 1-based numbering unless only 0-based parses (or 0 appears). */
function numbering(text, mode, forced) {
    if (typeof forced === 'boolean') return parses(text, forced, mode) ? forced : null;
    if (parses(text, false, mode)) return false;
    if (parses(text, true, mode)) return true;
    return null;
}

function headerlessText(rows) {
    let min = Infinity, max = -Infinity;
    for (const [u, v] of rows) {
        min = Math.min(min, Number(u), Number(v));
        max = Math.max(max, Number(u), Number(v));
    }
    if (!Number.isSafeInteger(min) || min < 0) return null;
    const zeroBased = min === 0;
    const n = zeroBased ? max + 1 : max;
    if (n < 1 || n > MAX_NODES || rows.length > MAX_EDGES) return null;
    return { text: `${n} ${rows.length}\n${rows.map(row => row.join(' ')).join('\n')}`, zeroBased };
}

/**
 * Work out how to read graph text. Returns
 * { text, mode, zeroBased, confidence } or null.
 */
export function analyzeGraphText(source, options = {}) {
    if (typeof source !== 'string' || !source.trim() || source.length > IMPORT_LIMITS.maxTextLength) return null;
    const lines = contentLines(source);
    const text = lines.join('\n');
    const header = splitWhitespace(lines[0]);
    const forcedMode = options.mode === 'adj-list' || options.mode === 'edge-list' ? options.mode : null;
    const forcedZero = typeof options.zeroBased === 'boolean' ? options.zeroBased : undefined;

    if ((!forcedMode || forcedMode === 'edge-list') && header.length === 2 && header.every(isIntegerToken)) {
        const n = Number(header[0]), m = Number(header[1]);
        if (n > 0 && lines.length - 1 === m) {
            const zeroBased = numbering(text, 'edge-list', forcedZero);
            if (zeroBased !== null) {
                // "N N-1" is also how many tree problems are written; graph stays the
                // best guess, the tree importer offers the alternative.
                const confidence = m === 0 ? 0.35 : m === n - 1 ? 0.8 : 0.86;
                return { text, mode: 'edge-list', zeroBased, confidence };
            }
            // When the user picked "graph" explicitly, a well-formed "N M" header with
            // bad rows is reported instead of being re-read as header-less edges.
            if (options.strictHeader) return null;
        }
    }
    if ((!forcedMode || forcedMode === 'adj-list') && header.length === 1 && isIntegerToken(header[0])) {
        const zeroBased = numbering(text, 'adj-list', forcedZero);
        if (zeroBased !== null && lines.length > 1) return { text, mode: 'adj-list', zeroBased, confidence: 0.72 };
    }
    if (!forcedMode || forcedMode === 'edge-list') {
        const rows = edgeRows(lines);
        if (rows && header.length >= 2) {
            const built = headerlessText(rows);
            if (built) {
                const zeroBased = numbering(built.text, 'edge-list', forcedZero ?? built.zeroBased);
                if (zeroBased !== null) {
                    // Real edge lists share vertices; disjoint pairs look more like a table.
                    const seen = new Set();
                    const shared = rows.some(([u, v]) => { const hit = seen.has(u) || seen.has(v); seen.add(u); seen.add(v); return hit; });
                    const confidence = rows.length < 2 ? 0.3 : shared ? 0.62 : 0.35;
                    return { text: built.text, mode: 'edge-list', zeroBased, confidence };
                }
            }
        }
    }
    return null;
}

function edgeFromJson(edge) {
    if (Array.isArray(edge)) return edge.slice(0, 3);
    if (edge && typeof edge === 'object') return [edge.u ?? edge.from ?? edge.source, edge.v ?? edge.to ?? edge.target, edge.w ?? edge.weight].filter(value => value !== undefined && value !== null);
    return null;
}

/** JSON graph → { text, options } or null. */
export function graphTextFromJson(json) {
    const edges = Array.isArray(json) ? json : Array.isArray(json?.edges) ? json.edges : null;
    if (!edges || edges.length > MAX_EDGES) return null;
    const rows = [];
    for (const edge of edges) {
        const row = edgeFromJson(edge);
        if (!row || row.length < 2 || !row.slice(0, 2).every(value => Number.isSafeInteger(Number(value)) && String(value).trim() !== '') ||
            (row.length === 3 && !Number.isFinite(Number(row[2])))) return null;
        rows.push(row.map(value => String(value).trim()));
    }
    const options = {};
    if (typeof json?.directed === 'boolean') options.directed = json.directed;
    if (typeof json?.zeroBased === 'boolean') options.zeroBased = json.zeroBased;
    if (!Array.isArray(json) && json?.n !== undefined) {
        const n = Number(json.n);
        if (!Number.isSafeInteger(n) || n < 1 || n > MAX_NODES) return null;
        return { text: `${n} ${rows.length}${rows.length ? '\n' : ''}${rows.map(row => row.join(' ')).join('\n')}`, options };
    }
    if (!rows.length) return null;
    const built = headerlessText(rows);
    if (!built) return null;
    if (options.zeroBased === undefined) options.zeroBased = built.zeroBased;
    return { text: built.text, options };
}

function resolve(input, ctx) {
    const options = { ...(input.options || {}), ...(ctx?.options || {}), strictHeader: ctx?.forced === true };
    if (input.kind === 'json') {
        const fromJson = graphTextFromJson(input.json);
        if (!fromJson) return null;
        Object.assign(options, { ...fromJson.options, ...options });
        const plan = analyzeGraphText(fromJson.text, options);
        return plan && { plan, options };
    }
    const plan = analyzeGraphText(inputText(input), options);
    return plan && { plan, options };
}

export const graphImporter = {
    id: 'graph',
    label: '圖論',
    detect(input, ctx) {
        return resolve(input, ctx)?.plan.confidence || 0;
    },
    parse(input, ctx) {
        const resolved = resolve(input, ctx);
        if (!resolved) {
            const detail = input.kind === 'text' ? GraphParser.parse(contentLines(input.text).join('\n'))?.error : null;
            throw importError(detail || '無法解析為圖：需要「N M」加 M 行邊、鄰接列表，或每行「u v [w]」。');
        }
        const { plan, options } = resolved;
        const el = new GraphElement(0, 0);
        const error = el.buildFromText(plan.text, boolOption(options, 'directed', false), plan.zeroBased, plan.mode);
        if (error) throw importError(error);
        return { elements: [el] };
    }
};
