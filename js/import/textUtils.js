/** Small helpers shared by the text importers. */

const INTEGER = /^-?\d+$/;
const NUMBER = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

export const isIntegerToken = token => INTEGER.test(token);
export const isNumberToken = token => NUMBER.test(token);

/** Text of a text input, or '' (inputs of other kinds). */
export function inputText(input) {
    return input && input.kind === 'text' && typeof input.text === 'string' ? input.text : '';
}

export const splitWhitespace = line => line.split(/\s+/).filter(Boolean);

/** Like trimEnd() and trim(), but U+3000 stays: in matrix data it stands for an empty cell. */
export const trimRowEnd = text => text.replace(/(^|[\S\u3000])[^\S\u3000]+$/, '$1');
export const trimRow = text => trimRowEnd(text.replace(/^[^\S\u3000]+/, ''));

/* ── Samples as they are copied from a problem page ───────────────────────── */

const INPUT_LABEL = /^\s*(?:(?:example|sample|[範范示樣样]例)[ \t]*\d*[ \t]*[:：]?\s*)?(?:input|[輸输]入|入力)(?:[樣样範范]?例)?[ \t]*#?\d*[ \t]*(?:copy|[複复][製制])?[ \t]*(?:[:：][ \t]*(?=[A-Za-z_]\w*[ \t]*=|\[|\n)|(?=\n))/i;
const OUTPUT_LABEL = /^[ \t]*(?:(?:sample|example|expected)[ \t]+|[樣样範范]例)?(?:output|[輸输]出|出力)/im;
const COPY_BUTTON = /^\s*(?:copy|[複复][製制]|コピー)[ \t]*\n/i;

/** "Input … Output …" → the lines between the two labels. */
function withoutLabels(text) {
    const label = INPUT_LABEL.exec(text)?.[0];
    if (!label) return text;
    const rest = text.slice(label.length), end = rest.search(OUTPUT_LABEL);
    const data = (end < 0 ? rest : rest.slice(0, end)).replace(COPY_BUTTON, '').replace(/^\n+/, '');
    return data.trim() && !/^\S+[ \t]*[:：]/.test(data) ? data : text;      // "input:" can also begin an adjacency list
}

function parseJson(text) {
    try { return JSON.parse(text); } catch { return undefined; }
}

/** [1, 2] as JSON, Python or C++ writes it, or undefined. */
const parseList = text => {
    // Strings stay as they are, and so do numbers with more digits than a Number holds.
    const exact = text.replace(/"(?:[^"\\]|\\.)*"|[\w.-]+/g, part => /^-?\d{16,}$/.test(part) ? `"${part}"` : part);
    return parseJson(exact) ?? parseJson(exact.replace(/("(?:[^"\\]|\\.)*")|'((?:[^'\\]|\\.)*)'|[{(]|[})]|\bNone\b/g, (part, string, char) =>
        string ?? (char !== undefined ? JSON.stringify(char.replace(/\\(.)/g, '$1')) : part === 'None' ? 'null' : '{('.includes(part) ? '[' : ']'))
        .replace(/("(?:[^"\\]|\\.)*")|,\s*(?=\])/g, '$1'));
};

/** The end of the list or string that begins at `start`. */
function endOfValue(text, start) {
    let depth = 0, quote = '';
    for (let at = start; at < text.length; at++) {
        const char = text[at];
        if (quote) {
            if (char === '\\') at++;
            else if (char === quote) quote = '';
        } else if (char === '"' || char === "'") quote = char;
        else if ('[{('.includes(char)) depth++;
        else if (']})'.includes(char)) depth--;
        if (!quote && depth <= 0) return at + 1;
    }
    return -1;
}

const MAX_VALUES = 20;

/** `n = 5, edges = [[0,1],[0,2]]`, or the same values below each other without names → [{ name, value }], or null. */
function readAssignments(text) {
    const values = [], source = text.trim().replace(/;$/, '');
    for (let at = 0; at < source.length;) {
        const name = /([\w:<>*& ]{0,60}\s)?([A-Za-z_]\w{0,40})(?:\[\w{0,20}\]){0,3}[ \t]*=\s*/y;
        name.lastIndex = at;
        const named = name.exec(source);
        if (named) at = name.lastIndex;
        const isList = '[{('.includes(source[at]), isText = '"\''.includes(source[at]);
        const end = isList || isText ? endOfValue(source, at) : at + source.slice(at, at + 40).search(/[,;\n]|$/);
        if (end <= at || values.length === MAX_VALUES) return null;
        if (named?.[1]?.trim() && !isList) return null;         // "const int N = 5;": a program
        const raw = source.slice(at, end).trim(), value = isList ? parseList(raw) : raw;
        if (value === undefined || (!isList && !isText && !/^(?:-?[\d.]+|true|false|null)$/i.test(raw))) return null;
        values.push({ name: named?.[2] || '', value });
        const gap = /[ \t]*(?:[,;\n]\s*|$)/y;
        gap.lastIndex = end;
        if (!gap.test(source)) return null;
        at = gap.lastIndex;
    }
    return values;
}

const TREE_NAME = /^(?:root|tree)\d*$/i;
const ADJACENCY_NAME = /^(?:adj\w*|graph)$/i;
const EDGES_NAME = /edges$|^(?:roads|connections|times|flights|prerequisites|relations)$/i;
const TABLE_NAME = /^(?:grid|matrix|mat|board|image|maze|map|heights?|rooms|intervals?|meetings|points|coordinates|isConnected)$/i;
const COUNT_NAME = /^(?:n|v|numCourses|)$/i;

/** The one list among `values` that makes a picture, and the importer it is for if its name tells. */
function mainValue(values) {
    const lists = values.filter(({ value }) => Array.isArray(value) && value.length);
    const trees = lists.filter(({ name }) => TREE_NAME.test(name)), tables = lists.filter(({ value }) => value.every(Array.isArray));
    if (!lists.length || trees.length + tables.length > 1) return null;      // rather all of the text than a part of it
    if (trees.length) return { json: trees[0].value, prefer: 'tree', options: { treeType: 'binary' } };
    if (!tables.length) {
        if (lists.length > 1) return { json: lists.map(({ value }) => value), prefer: 'matrix' };
        const [{ name, value }] = lists;
        const isGrid = value.every(row => typeof row === 'string' && row.length > 1 && row.length === value[0].length) &&
            (TABLE_NAME.test(name) || value.some(row => /[^\p{L}\p{N}\s]/u.test(row)));
        return { json: isGrid ? value.map(row => [...row]) : value, prefer: name || isGrid ? 'matrix' : undefined };
    }
    const [{ name, value }] = tables, size = value.length;
    if (ADJACENCY_NAME.test(name)) {
        if (value.every(row => row.length === size && row.every(cell => cell === 0 || cell === 1))) return { json: value, prefer: 'matrix' };
        const ids = value.flat(), start = ids.includes(0) || !ids.includes(size) ? 0 : 1;
        return { text: value.map((row, index) => `${index + start}: ${row.join(' ')}`).join('\n'), prefer: 'graph' };
    }
    const isEdges = value.every(row => row.length === 2 || row.length === 3);
    if (!isEdges || TABLE_NAME.test(name)) return { json: value, prefer: TABLE_NAME.test(name) ? 'matrix' : undefined };
    const n = Number(values.find(one => COUNT_NAME.test(one.name) && /^\d+$/.test(one.value))?.value), ids = value.flatMap(row => row.slice(0, 2));
    const isCount = n > 0 && n <= 500 && ids.every(id => Number.isInteger(id) && id >= 0 && id < n + (ids.includes(0) ? 0 : 1));
    const prefer = EDGES_NAME.test(name) ? 'graph' : undefined;
    return isCount ? { json: { n, edges: value }, prefer: 'graph' } : { json: value, prefer };
}

/**
 * The data in a sample that brings more than its data: the labels around it ("Input", "Output" …) or names
 * ("n = 5, edges = [[0,1],[0,2]]"). Result: { text } or { json }, with the importer it is for as `prefer` and
 * options for it, or null when `text` is not such a sample.
 */
export function readSample(text) {
    const source = text.replace(/\r\n?/g, '\n'), data = withoutLabels(source);
    if (data === source && parseJson(source) !== undefined) return null;
    // `int dp[105] = {0};` declares an array and shows none.
    const values = /[[{(]/.test(data) && !/=\s*\{\s*-?\w*\s*\}/.test(data) ? readAssignments(data) : null;
    const main = values?.length ? mainValue(values) : null;
    return main || (data === source ? null : { text: data });
}

/** Options helper: a boolean option or the fallback. */
export function boolOption(options, key, fallback) {
    return typeof options?.[key] === 'boolean' ? options[key] : fallback;
}
