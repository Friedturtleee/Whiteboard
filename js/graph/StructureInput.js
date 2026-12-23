/**
 * StructureInput — reads any common way of writing a graph or a tree. Pure (no DOM, no canvas).
 *
 *   parseStructure(text, { format, directed, zeroBased, root, keepHeader })
 *     → { format, nodes: ['1', …], edges: [{ u, v, w }], root, directed, zeroBased,
 *         weighted, components, isTree, isForest, warning }
 *     → { format: 'values', values: ['5', '2', …] }     a plain list of numbers (BST, …), or with `levelOrder`
 *                                                       one with "null" in it: a binary tree in level order
 *     → { error, line }                                 line counts every line of `text`, from 1
 *     → null                                            empty input
 *
 * Every option is optional; what is left out is detected. Recognised formats (`format`):
 *   edge-list   "N M" + M rows `u v [w]`, or "N" + N−1 rows
 *   edges       rows `u v [w]`, `a -> b`, `a -- b`, `a->b: 5`, or [[0,1],[1,2]]
 *   adjacency   "N" + N rows `degree v1 v2 …`, or rows `a: b c`
 *   parents     one row or column of parents: p1…pN with a root marker, or "N" + p2…pN (or p1…pN)
 *
 * A name or weight that holds spaces, commas, colons or arrows is written in double quotes: "New York" B 3.
 *
 * A header that announces more edges than there are is not an error: the text may still be being
 * typed, so the result carries `warning` instead.
 */
export const STRUCTURE_FORMATS = ['auto', 'edge-list', 'edges', 'adjacency', 'parents'];
export const MAX_INPUT_LENGTH = 1_000_000;
export const MAX_GRAPH_NODES = 500;      // general layouts cost O(N²)
export const MAX_FOREST_NODES = 2000;    // trees are laid out in linear time
export const MAX_GRAPH_EDGES = 100_000;
const MAX_NAME_LENGTH = 64;

const INTEGER = /^\d+$/;
const SIGNED_INTEGER = /^-?\d+$/;
const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const MISSING = /^(?:null|none|nil)$/i;
const CONNECTOR = /<-->|<->|-->|->|=>|→|<--|<-|←|↔|--|—/;
const SPLIT_CONNECTORS = /\s*(<-->|<->|-->|->|=>|→|<--|<-|←|↔|--|—)\s*/;
const REVERSED = new Set(['<--', '<-', '←']);
const UNDIRECTED = new Set(['<-->', '<->', '↔', '--', '—']);

class InputError extends Error {
    constructor(message, line) { super(message); this.line = line; }
}
const fail = (message, line) => { throw new InputError(message, line); };
const failAt = (line, message) => fail(`第 ${line} 行：${message}`, line);

/** "007" and "7" are the same vertex. */
const canonical = token => INTEGER.test(token) && Number.isSafeInteger(Number(token)) ? String(Number(token)) : token;
const isInteger = token => INTEGER.test(token) && Number.isSafeInteger(Number(token));

const PLAIN_TOKEN = /^[^\s,:：;[\]"\uE000\uE001]+$/;
const isPlain = token => PLAIN_TOKEN.test(token) && !CONNECTOR.test(token) && canonical(token) === token;
/** Write one name or weight so that it is read back unchanged. */
const quoteToken = token => isPlain(token) ? token : `"${token.replace(/["\\]/g, '\\$&')}"`;

/**
 * Swap every quoted token for a private-use placeholder, so the line splitting below never looks inside.
 * `restore` turns a placeholder back into the text.
 */
function extractQuoted(text) {
    if (!text.includes('"')) return { source: text, restore: token => token };
    const held = [];
    const source = text.replace(/(^|[\s,[:：>\-→—])"((?:[^"\\\n]|\\.)*)"/gm, (_match, before, raw) => {
        const token = raw.replace(/\\(.)/g, '$1');
        if (!token || isPlain(token)) return before + token;
        const at = held.includes(token) ? held.indexOf(token) : held.push(token) - 1;
        return `${before}\uE000${at}\uE001`;
    });
    return { source, restore: token => token?.replace(/\uE000(\d+)\uE001/g, (match, at) => held[at] ?? match) ?? token };
}

/** `[[0,1],[1,2]]` or `[1,null,2]` → one row per inner list. */
function bracketRows(text) {
    const source = text.replace(/^\s*[\w ]+=\s*/, '').trim().replace(/;$/, '');
    if (!/^\[[\s\S]*\]$/.test(source)) return null;
    const clean = list => list.split(',').map(token => token.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    if (!/^\[\s*\[/.test(source)) {
        const tokens = clean(source.slice(1, -1));
        return { nested: false, rows: tokens.length ? [{ line: 1, tokens }] : [] };
    }
    return { nested: true, rows: [...source.slice(1, -1).matchAll(/\[([^\[\]]*)\]/g)].map(match => ({ line: 1, tokens: clean(match[1]) })) };
}

function readRows(text) {
    const rows = [];
    text.split(/\r\n?|\n/).forEach((raw, index) => {
        const line = raw.trim();
        if (!line) return;
        const row = { line: index + 1, text: line };
        if (CONNECTOR.test(line)) row.linked = true;
        else row.tokens = line.split(/[\s,]+/).filter(Boolean);
        if (row.linked || row.tokens.length) rows.push(row);
    });
    return rows;
}

/** `a -> b -> c: 5` → its edges; the weight belongs to the last one. */
function linkedEdges(row) {
    const parts = row.text.replace(/;$/, '').split(SPLIT_CONNECTORS);
    const last = parts.length - 1;
    let weight = null;
    const labelled = /^(\S+)\s*[:：]\s*(.*)$/.exec(parts[last]);
    const tail = labelled ? [labelled[1], labelled[2].trim()] : parts[last].split(/\s+/);
    if (tail.length > 2) failAt(row.line, '每行一條邊，權重寫在最後。');
    parts[last] = tail[0];
    if (tail[1]) weight = tail[1];
    const edges = [];
    for (let index = 0; index < last; index += 2) {
        const [from, connector, to] = [parts[index], parts[index + 1], parts[index + 2]];
        if (!from || !to || /\s/.test(from)) failAt(row.line, '箭頭兩側各要有一個節點。');
        const [u, v] = REVERSED.has(connector) ? [to, from] : [from, to];
        edges.push({ u: canonical(u), v: canonical(v), w: index + 2 === last ? weight : null, line: row.line,
            arrow: !UNDIRECTED.has(connector) });
    }
    return edges;
}

function plainEdge(row) {
    const { tokens, line } = row;
    if (tokens.length < 2 || tokens.length > 3) fail(`第 ${line} 行格式錯誤，應為 u v [w]。`, line);
    return { u: canonical(tokens[0]), v: canonical(tokens[1]), w: tokens[2] ?? null, line };
}
const rowEdges = row => row.linked ? linkedEdges(row) : [plainEdge(row)];

const range = (start, count) => Array.from({ length: count }, (_, index) => String(start + index));

/** "N M" / "N" header: numbered vertices are all created, even isolated ones. */
function withHeader(rows, n, m, options) {
    const header = rows[0].line;
    if (n < 1) fail('N 須大於 0。', header);
    checkSize(n, Math.max(m, rows.length - 1), m < n, header);
    const edges = [];
    for (const row of rows.slice(1)) edges.push(...rowEdges(row));
    const names = edges.flatMap(edge => [edge.u, edge.v]);
    // A header above named vertices: "3 2 / A B / B C". A mix of names and numbers is a typo.
    if (names.length && !names.some(isInteger) && new Set(names).size <= n) {
        return { nodes: [...new Set(names)], edges, zeroBased: false };
    }
    const zeroBased = options.zeroBased ?? names.includes('0');
    const start = zeroBased ? 0 : 1;
    for (const { u, v, line } of edges) {
        if ([u, v].some(id => !isInteger(id) || Number(id) < start || Number(id) >= start + n)) {
            fail(`第 ${line} 行節點編號須介於 ${start} 至 ${start + n - 1}。`, line);
        }
    }
    return { nodes: range(start, n), edges, zeroBased };
}

function edgeListFormat(rows, options, edgeCount = null) {
    const [head] = rows;
    const tokens = head.tokens || [];
    if (tokens.length < 1 || tokens.length > 3 || !tokens.every(isInteger)) fail('第一行應為 N M（或只有 N）。', head.line);
    const n = Number(tokens[0]);
    const m = edgeCount ?? (tokens.length > 1 ? Number(tokens[1]) : Math.max(0, n - 1));
    let body = rows, warning = null;
    const count = rows.length - 1;
    if (count > m) {
        // "N" + more than N−1 edges is a graph without M; anything else after the edges is queries.
        const extra = rows.slice(m + 1);
        const allEdges = tokens.length === 1 && extra.every(row => row.tokens?.length >= 2 && row.tokens.length <= 3 &&
            row.tokens.slice(0, 2).every(token => isInteger(token) && Number(token) <= n));
        if (!allEdges) {
            body = rows.slice(0, m + 1);
            warning = { extra: true, line: extra[0].line, message: `已忽略第 ${extra[0].line} 行起的資料` };
        }
    } else if (count < m) {
        warning = { missing: m - count, message: `還差 ${m - count} 條邊` };
    }
    return { format: 'edge-list', header: tokens.length, ...withHeader(body, n, m, options), warning };
}

/**
 * The text had a complete header and rows were then added or removed below it (`options.keepHeader`).
 * Read by itself, "7 6" above seven edges would look like one more edge, so keep it as the header and
 * report what it should say now.
 */
function outgrownHeader(rows, options) {
    const { tokens = [], line } = rows[0];
    const body = rows.slice(1);
    if (!body.length || tokens.length > 2 || !tokens.every(isInteger)) return null;
    if (!body.every(row => row.tokens?.length >= 2 && row.tokens.length <= 3 && row.tokens.slice(0, 2).every(isInteger))) return null;
    const edges = body.flatMap(rowEdges);
    const ids = edges.flatMap(edge => [Number(edge.u), Number(edge.v)]);
    const zeroBased = options.zeroBased ?? ids.includes(0);
    if (!zeroBased && ids.includes(0)) return null;
    const before = Number(tokens[0]);
    const added = edges.length - (tokens.length > 1 ? Number(tokens[1]) : before - 1);
    if (!added) return edgeListFormat(rows, options);           // same number of rows: a wrong ID is a typo
    const n = Math.max(before, ids.reduce((max, id) => Math.max(max, id), 0) + (zeroBased ? 1 : 0));
    if (n > before + 2 * Math.max(0, added)) {
        const last = edges.find(edge => Number(edge.u) >= n - 1 || Number(edge.v) >= n - 1) || edges.at(-1);
        fail(`第 ${last.line} 行節點編號須介於 ${zeroBased ? 0 : 1} 至 ${zeroBased ? before - 1 : before}。`, last.line);
    }
    const header = tokens.length === 1 && edges.length === n - 1 ? `${n}` : `${n} ${edges.length}`;
    checkSize(n, edges.length, edges.length < n, line);
    return {
        format: 'edge-list', header: header.split(' ').length, nodes: range(zeroBased ? 0 : 1, n), edges, zeroBased,
        newHeader: header, warning: { line, message: `第一行會改為 ${header}` }
    };
}

function edgesFormat(rows) {
    const nodes = new Set(), edges = [];
    for (const row of rows) {
        // A name on its own is an isolated vertex.
        if (!row.linked && row.tokens.length === 1) { nodes.add(canonical(row.tokens[0])); continue; }
        for (const edge of rowEdges(row)) { nodes.add(edge.u); nodes.add(edge.v); edges.push(edge); }
    }
    const names = [...nodes];
    if (names.every(isInteger)) names.sort((a, b) => a - b);
    return { format: 'edges', nodes: names, edges, zeroBased: nodes.has('0') };
}

/** Merge both directions of undirected adjacency rows, keeping parallel edges. */
function mergeReciprocal(arcs) {
    const pairs = new Map();
    for (const arc of arcs) {
        const forward = arc.u <= arc.v;
        const key = forward ? `${arc.u}\n${arc.v}` : `${arc.v}\n${arc.u}`;
        const pair = pairs.get(key) || { forward: [], reverse: [] };
        pairs.set(key, pair);
        (forward ? pair.forward : pair.reverse).push(arc);
    }
    return [...pairs.values()].flatMap(({ forward, reverse }) => forward.length >= reverse.length
        ? forward : reverse.map(arc => ({ ...arc, u: arc.v, v: arc.u })));
}

function isSymmetric(arcs) {
    const balance = new Map();
    for (const { u, v } of arcs) {
        if (u === v) continue;
        const key = u < v ? `${u}\n${v}` : `${v}\n${u}`;
        balance.set(key, (balance.get(key) || 0) + (u < v ? 1 : -1));
    }
    return [...balance.values()].every(value => value === 0);
}

function finishAdjacency(nodes, arcs, zeroBased, options) {
    const directed = options.directed ?? !isSymmetric(arcs);
    return { format: 'adjacency', nodes, edges: directed ? arcs : mergeReciprocal(arcs), directed, zeroBased };
}

const NAMED_ROW = /^([^\s:：]+)\s*[:：]\s*(.*)$/;

function adjacencyFormat(rows, options) {
    if (rows.every(row => NAMED_ROW.test(row.text || ''))) {
        const nodes = new Set(), arcs = [];
        for (const row of rows) nodes.add(canonical(NAMED_ROW.exec(row.text)[1]));
        for (const row of rows) {
            const [, name, list] = NAMED_ROW.exec(row.text);
            for (const token of list.split(/[\s,]+/).filter(Boolean)) {
                nodes.add(canonical(token));
                arcs.push({ u: canonical(name), v: canonical(token), w: null, line: row.line });
            }
            if (arcs.length > MAX_GRAPH_EDGES) fail('鄰接列表鄰居總數上限為 100,000。', row.line);
        }
        return finishAdjacency([...nodes], arcs, nodes.has('0'), options);
    }
    const [head, ...body] = rows;
    if (head.tokens?.length !== 1) fail('鄰接列表標頭應為 N。', head.line);
    const n = integerField(head.tokens[0], 'N', head.line);
    if (n < 1) fail('N 須大於 0。', head.line);
    checkSize(n, 0, true, head.line);
    if (body.length !== n) {
        const line = (body[n] || rows.at(-1)).line;
        fail(`鄰接列表須有 ${n} 行非空資料。`, line);
    }
    const neighbours = body.map(({ tokens = [], line }) => {
        const degree = integerField(tokens[0], '鄰居數', line);
        if (degree > MAX_GRAPH_EDGES) fail('鄰接列表鄰居總數上限為 100,000。', line);
        if (tokens.length - 1 !== degree) fail(`第 ${line} 行鄰居數宣告 ${degree}，實際有 ${tokens.length - 1} 個。`, line);
        return tokens.slice(1).map(token => {
            if (!isInteger(token)) fail(`第 ${line} 行鄰居編號須為安全整數。`, line);
            return Number(token);
        });
    });
    if (neighbours.reduce((sum, list) => sum + list.length, 0) > MAX_GRAPH_EDGES) fail('鄰接列表鄰居總數上限為 100,000。', head.line);
    const zeroBased = options.zeroBased ?? neighbours.some(list => list.includes(0));
    const start = zeroBased ? 0 : 1;
    const arcs = [];
    neighbours.forEach((list, index) => {
        const { line } = body[index];
        for (const id of list) {
            if (id < start || id >= start + n) fail(`第 ${line} 行鄰居編號須介於 ${start} 至 ${start + n - 1}。`, line);
            arcs.push({ u: String(start + index), v: String(id), w: null, line });
        }
    });
    return finishAdjacency(range(start, n), arcs, zeroBased, options);
}

function integerField(token, field, line) {
    if (!INTEGER.test(token || '')) failAt(line, `${field} 須為非負整數。`);
    if (!Number.isSafeInteger(Number(token))) failAt(line, `${field} 超出安全範圍。`);
    return Number(token);
}

/**
 * Parents p1…pN (one of them marks the root: 0, −1 or itself), or p2…pN when `skipRoot`.
 * `cells` is [{ value, line }].
 */
function parentsToTree(cells, skipRoot) {
    const values = cells.map(cell => cell.value);
    // −1 as the root marker, or a 0 among p2…pN, means that vertices start at 0.
    const zeroBased = values.includes(0) && (skipRoot || values.includes(-1));
    const start = zeroBased ? 0 : 1;
    const first = start + (skipRoot ? 1 : 0);
    const n = cells.length + (skipRoot ? 1 : 0);
    checkSize(n, 0, true, cells[0]?.line);
    const parent = new Map(), roots = skipRoot ? [String(start)] : [];
    cells.forEach(({ value, line }, index) => {
        const id = first + index;
        if (!skipRoot && (value === -1 || value === id || (value === 0 && !zeroBased))) roots.push(String(id));
        else if (value < start || value >= start + n) fail(`節點 ${id} 的父節點編號超出範圍。`, line);
        else parent.set(String(id), { id: String(value), line });
    });
    if (roots.length !== 1) fail(`父節點陣列須有且僅有一個根節點；目前為 ${roots.length} 個。`, cells[0]?.line);
    const edges = [...parent].map(([v, { id, line }]) => ({ u: id, v, w: null, line }));
    const nodes = range(start, n);
    const { components } = analyse(nodes, edges);
    if (components > 1) fail('父節點陣列含循環，無法構成樹。', cells[0]?.line);
    return { format: 'parents', nodes, edges, zeroBased, root: roots[0], directed: false };
}

const toCells = rows => rows.flatMap(row => (row.tokens || []).map(token => ({
    value: SIGNED_INTEGER.test(token) && Number.isSafeInteger(Number(token)) ? Number(token)
        : failAt(row.line, '父節點編號須為安全整數。'), line: row.line })));

function parentsFormat(rows) {
    const readings = [];
    const all = toCells(rows);
    if (rows[0].tokens?.length === 1 && rows.length > 1) {
        const [{ value: n }, ...cells] = all;
        if (cells.length === n - 1) readings.push(() => parentsToTree(cells, true));
        if (cells.length === n) readings.push(() => parentsToTree(cells, false));
        // A first line that counts the others is their number. It can still be a parent itself in a column, but
        // "5 / 3 / 1 / 2 / 5 / 4" is an array: only 0 or −1 makes such a column a tree.
        const inColumn = rows.every(row => row.tokens?.length === 1);
        const isTree = cells.length !== n || all.some(({ value }) => value < 1);
        if (!readings.length || (inColumn && isTree)) readings.push(() => parentsToTree(all, false));
    } else readings.push(() => parentsToTree(all, false));
    let first;
    for (const read of readings) {
        try { return read(); } catch (error) { first ||= error; }
    }
    throw first;
}

/** A reading that may not apply: its result, or null. */
function attempt(read) {
    try { return read(); } catch (error) {
        if (error instanceof InputError) return null;
        throw error;
    }
}

const isValueList = tokens => tokens.some(token => NUMBER.test(token)) && tokens.every(token => NUMBER.test(token) || MISSING.test(token));
const givenValues = values => values.filter(value => !MISSING.test(value)).length;

/** A list of values as a result. */
export const valueList = values => ({ format: 'values', values, ...(givenValues(values) < values.length && { levelOrder: true }) });

/** `isList`: written as [1, 2, 3], which is never an edge or a header. */
function detectFormat(rows, options, isList) {
    const { tokens } = rows[0];
    const numericHead = tokens?.length <= 3 && tokens.every(isInteger);
    if (rows.some(row => row.linked)) {
        const count = rows.length - 1;
        const announced = tokens?.length === 2 ? Number(tokens[1]) : Number(tokens?.[0]) - 1;
        return numericHead && rows.slice(1).every(row => row.linked) && announced === count
            ? edgeListFormat(rows, options) : edgesFormat(rows);
    }
    if (rows.every(row => NAMED_ROW.test(row.text || ''))) return adjacencyFormat(rows, options);

    if (rows.length === 1) {
        if (tokens.length > 3 || isList || tokens.some(token => MISSING.test(token))) {
            // Every short list of small numbers could be parents: there −1 has to mark the root.
            const parents = (tokens.length > 3 || (tokens.length > 1 && tokens.includes('-1'))) &&
                tokens.every(token => SIGNED_INTEGER.test(token)) && attempt(() => parentsToTree(toCells(rows), false));
            if (parents) return parents;
            if (isValueList(tokens)) return valueList(tokens);
        }
        const [n, m] = tokens.map(Number);
        if (numericHead && (tokens.length === 1 || (tokens.length === 2 && n >= m && m <= n * (n - 1) / 2))) {
            return edgeListFormat(rows, options);
        }
        return edgesFormat(rows);
    }

    const count = rows.length - 1;
    const integers = rows.every(row => row.tokens.every(token => SIGNED_INTEGER.test(token)));
    if (numericHead && tokens.length === 1) {
        const n = Number(tokens[0]);
        const inColumn = rows.every(row => row.tokens.length === 1);
        const values = count === 1 || inColumn ? rows.slice(1).flatMap(row => row.tokens) : [];
        const cells = values.length;
        const asEdges = () => attempt(() => edgeListFormat(rows, options));
        // "2 / 2 1" is the smallest tree, one edge, rather than the parents of two nodes.
        const onlyEdge = n === 2 && count === 1 && cells === 2 && values[0] !== values[1] && asEdges();
        if (onlyEdge) return onlyEdge;
        const parents = integers && cells && (cells === n - 1 || cells === n || cells === count) ? attempt(() => parentsFormat(rows)) : null;
        if (parents?.nodes.length > 1) return parents;
        if (integers && count === n && rows.slice(1).every(row => Number(row.tokens[0]) === row.tokens.length - 1)) {
            return adjacencyFormat(rows, options);
        }
        if (parents) return parents;
        // An array below its size (for a tree in level order, that may be the number of its nodes).
        if ((cells === n || givenValues(values) === n) && isValueList(values) && (inColumn || !asEdges())) return valueList(values);
        if (inColumn && count >= n) return parentsFormat(rows);
        return edgeListFormat(rows, options);
    }
    if (integers && rows.every(row => row.tokens.length === 1)) return parentsFormat(rows);

    if (numericHead && tokens.length >= 2) {
        const n = Number(tokens[0]), m = Number(tokens[1]);
        const reading = attempt(() => edgeListFormat(rows, options));
        const simple = n > 1 && m <= n * (n - 1);
        if (n > 2 && m > 0 && count === n - 1 + m) {
            // "N Q [root]", N−1 tree edges, then Q queries.
            const tree = attempt(() => edgeListFormat(rows, options, n - 1));
            if (tree && describeStructure(tree.nodes, tree.edges, false).isTree) return { ...tree, root: tokens[2] };
        }
        if (reading) {
            const width = rows[1].tokens.length;
            const others = reading.edges.reduce((max, { u, v }) => Math.max(max, Number(u) || 0, Number(v) || 0), 0);
            if (count === m) return reading;
            if (count < m && simple) return reading;
            if (count > m && m > 0 && (m > others || rows.slice(m + 1).some(row => row.tokens.length !== width))) return reading;
        } else if (simple && ((count === m && m >= 3) || rows.at(-1).tokens.length === 1)) {
            return edgeListFormat(rows, options);      // a real header with a typo or an unfinished row below it
        }
    }
    return edgesFormat(rows);
}

function checkSize(nodes, edges, forest, line = 1) {
    if (edges > MAX_GRAPH_EDGES || nodes > (forest ? MAX_FOREST_NODES : MAX_GRAPH_NODES)) {
        fail(forest ? '節點數上限為 2000。' : '圖資料上限為 500 個節點、100,000 條邊。', line);
    }
}

/** Connected components, and whether the edges form a forest. */
function analyse(nodes, edges) {
    const parent = new Map(nodes.map(id => [id, id]));
    const find = id => {
        while (parent.get(id) !== id) { parent.set(id, parent.get(parent.get(id))); id = parent.get(id); }
        return id;
    };
    let components = nodes.length, isForest = true;
    for (const { u, v } of edges) {
        const a = find(u), b = find(v);
        if (a === b) isForest = false;
        else { parent.set(a, b); components--; }
    }
    return { components, isForest };
}

/** The one vertex every other vertex hangs below, or null when the arrows do not form a rooted tree. */
function arrowRoot(nodes, edges) {
    const incoming = new Map(nodes.map(id => [id, 0]));
    for (const { v } of edges) incoming.set(v, incoming.get(v) + 1);
    const sources = nodes.filter(id => incoming.get(id) === 0);
    return sources.length === 1 ? sources[0] : null;
}

/** Facts about a node/edge set that the layout and the editor need. */
export function describeStructure(nodes, edges, directed, root = null) {
    const { components, isForest } = analyse(nodes, edges);
    const source = directed && isForest && components === 1 ? arrowRoot(nodes, edges) : null;
    const isTree = isForest && components === 1 && (!directed || source !== null);
    return {
        components, isForest, isTree,
        weighted: edges.some(edge => edge.w !== null && edge.w !== undefined && edge.w !== ''),
        root: root !== null && nodes.includes(root) ? root : source ?? nodes[0] ?? null
    };
}

export function parseStructure(text, options = {}) {
    const input = String(text ?? '');
    if (!input.trim()) return null;
    if (input.length > MAX_INPUT_LENGTH) return { error: '圖資料不得超過 1 MB。', line: 1 };
    const format = options.format || 'auto';
    if (!STRUCTURE_FORMATS.includes(format)) return { error: '未知的圖輸入格式：' + format, line: 1 };
    try {
        const { source, restore } = extractQuoted(input);
        const brackets = bracketRows(source);
        const rows = brackets?.rows || readRows(source);
        if (!rows.length) return null;
        let found;
        if (brackets?.nested && !rows.every(row => row.tokens.length === 2 || row.tokens.length === 3)) {
            const arcs = rows.flatMap((row, u) => row.tokens.map(v => ({ u: String(u), v: canonical(v), w: null, line: 1 })));
            const nodes = new Set([...range(0, rows.length), ...arcs.map(arc => arc.v)]);
            found = finishAdjacency([...nodes], arcs, true, options);
        } else if (brackets?.nested) found = edgesFormat(rows);
        else if (options.keepHeader && !brackets && (format === 'auto' || format === 'edge-list') &&
            (found = outgrownHeader(rows, options))) { /* found */ }
        else if (format === 'edge-list') found = edgeListFormat(rows, options);
        else if (format === 'edges') found = edgesFormat(rows);
        else if (format === 'adjacency') found = adjacencyFormat(rows, options);
        else if (format === 'parents') found = parentsFormat(rows);
        else found = detectFormat(rows, options, Boolean(brackets));
        if (found.format === 'values') return found;

        const nodes = found.nodes.map(restore);
        const edges = found.edges.map(edge => ({ ...edge, u: restore(edge.u), v: restore(edge.v), w: restore(edge.w) }));
        for (const { u, v, line } of edges) {
            if (u.length > MAX_NAME_LENGTH || v.length > MAX_NAME_LENGTH) failAt(line, '節點名稱最多 64 個字。');
        }
        const directed = options.directed ?? found.directed ?? edges.some(edge => edge.arrow);
        const root = nodes.includes(options.root) ? options.root : found.root ?? null;
        const facts = describeStructure(nodes, edges, directed, root);
        checkSize(nodes.length, edges.length, facts.isForest);
        return {
            format: found.format, header: found.header, nodes,
            edges: edges.map(({ u, v, w }) => ({ u, v, w })),
            directed, zeroBased: found.zeroBased, newHeader: found.newHeader || null, warning: found.warning || null, ...facts
        };
    } catch (error) {
        if (error instanceof InputError) return { error: error.message, line: error.line || 1 };
        throw error;
    }
}

/** Write a structure back as the text that parses to it (used after edits made on the canvas). */
export function structureToText(nodes, edges, { header = 2, directed = false } = {}) {
    const line = joint => ({ u, v, w }) => [quoteToken(u), quoteToken(v)].join(joint) + (w == null || w === '' ? '' : ` ${quoteToken(String(w))}`);
    const names = nodes.every(isInteger) ? [...nodes].sort((a, b) => a - b) : nodes;
    const start = Number(names[0] === '0' ? 0 : 1);
    if (names.every((name, index) => name === String(start + index))) {
        const head = header === 1 && edges.length === names.length - 1 ? `${names.length}` : `${names.length} ${edges.length}`;
        return [head, ...edges.map(line(' '))].join('\n');
    }
    const used = new Set(edges.flatMap(({ u, v }) => [u, v]));
    return [...names.filter(name => !used.has(name)).map(quoteToken), ...edges.map(line(directed ? ' -> ' : ' '))].join('\n');
}
