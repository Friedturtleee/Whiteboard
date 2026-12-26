/**
 * StructureGenerators — classic data structures drawn from a short input. Pure (no DOM, no canvas).
 *
 *   generateStructure({ kind, input, options })
 *     → { nodes: ['1', …], labels: Map, marks: Map, edges: [{ u, v, w }], root, nodeRadius, count, … }
 *     → { error, line }      line counts every line of the input, from 1
 *     → null                 empty input
 *
 * The result goes straight into GraphElement.setStructure(): an ordinary graph with a rooted layout. Nodes
 * are listed so that every parent comes before its children and siblings run from left to right.
 * `source` = { kind, input, options } is kept on the element, so the editor can open it again.
 */
export const GENERATED_KINDS = Object.freeze(['segment', 'heap', 'bit', 'trie', 'dsu']);
export const MAX_ARRAY_ITEMS = 128;
export const MAX_WORDS = 60;
export const MAX_WORD_LENGTH = 32;
export const MAX_TRIE_NODES = 400;
export const MAX_DSU_ITEMS = 128;
export const MAX_DSU_UNIONS = 500;
export const MAX_SOURCE_LENGTH = 100_000;
/** Colour of the nodes where a word of a trie ends. */
export const WORD_END_COLOR = '#69c46d';

export const DEFAULT_OPTIONS = Object.freeze({
    segment: { op: 'sum', zeroBased: false },
    heap: { op: 'min' },
    bit: {},
    trie: {},
    dsu: { compress: false }
});

const INTEGER = /^[+-]?\d+$/;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const MAX_VALUE_LENGTH = 24;

class InputError extends Error {
    constructor(message, line) { super(message); this.line = line; }
}
const fail = (message, line) => { throw new InputError(message, line); };

/** Every token as { text, line }; commas and brackets count as spaces. */
function readTokens(input, separators = /[\s,;[\]{}()]+/) {
    return String(input ?? '').split(/\r\n?|\n/).flatMap((row, index) =>
        row.split(separators).filter(Boolean).map(text => ({ text, line: index + 1 })));
}

/** "5" alone above five items is the size line of a contest input. */
function dropSizeLine(tokens) {
    const [first, second] = tokens;
    return second && second.line > first.line && /^\d+$/.test(first.text) && Number(first.text) === tokens.length - 1
        ? tokens.slice(1) : tokens;
}

/** Whole numbers stay exact whatever their size; anything else is a double. */
function readArray(input) {
    const tokens = dropSizeLine(readTokens(input));
    for (const { text, line } of tokens) if (!NUMBER.test(text) || text.length > MAX_VALUE_LENGTH) fail('這裡需要數字。', line);
    if (tokens.length > MAX_ARRAY_ITEMS) fail('陣列最多 128 個數。', tokens[MAX_ARRAY_ITEMS].line);
    const parse = tokens.every(({ text }) => INTEGER.test(text)) ? text => BigInt(text.replace('+', '')) : Number;
    return tokens.map(({ text }) => parse(text));
}

const show = value => typeof value === 'number' ? String(Number(value.toPrecision(12))) : String(value);
const gcd = (a, b) => {
    while (b) [a, b] = [b, a % b];
    return a < 0n ? -a : a;
};
const OPERATIONS = {
    sum: (a, b) => a + b,
    min: (a, b) => b < a ? b : a,
    max: (a, b) => b > a ? b : a,
    gcd,
    xor: (a, b) => a ^ b
};
export const SEGMENT_OPERATIONS = Object.freeze(Object.keys(OPERATIONS));
/** Several values as they are written in a segment tree → the text of their sum, minimum, … */
export function combineValues(op, texts) {
    return texts.length ? show(texts.map(texts.every(text => INTEGER.test(text)) ? BigInt : Number).reduce(OPERATIONS[op])) : '';
}
const WHOLE_NUMBERS_ONLY = ['gcd', 'xor'];

/** The label of a segment tree node as { value, range: '[l,r]', l, r }, or null. Older boards hold the range first. */
export function splitRangeLabel(label) {
    const text = String(label ?? '');
    if (!text.includes('\n')) return null;
    const [first, second, more] = text.split('\n');
    if (more !== undefined) return null;
    for (const [range, value] of [[second, first], [first, second]]) {
        const ends = /^\[(\d+),(\d+)\]$/.exec(range);
        if (ends) return { value, range, l: Number(ends[1]), r: Number(ends[2]) };
    }
    return null;
}

// Where the two rows of such a label sit, measured from the centre in radii, and the room each has in the circle.
export const RANGE_ROWS = Object.freeze({ value: -0.2, range: 0.42 });
const CHARACTER_WIDTH = 0.55;                // of Consolas, in font sizes
const VALUE_ROOM = 1.7, RANGE_ROOM = 1.62;   // width of the circle at that height, in radii

/** Font sizes { value, range } for these labels: one for all, so that a drawing does not mix sizes. */
export function rangeLabelSizes(labels, radius) {
    let longestValue = 1, longestRange = 1;
    for (const { value, range } of labels) {
        longestValue = Math.max(longestValue, value.length);
        longestRange = Math.max(longestRange, range.length);
    }
    return {
        value: Math.min(radius * 0.66, (radius * VALUE_ROOM - 4) / (longestValue * CHARACTER_WIDTH)),
        range: Math.min(radius * 0.38, (radius * RANGE_ROOM - 4) / (longestRange * CHARACTER_WIDTH))
    };
}

/** A circle in which the range stays readable and the value clearly larger. */
function radiusForRanges(labels) {
    let values = 1, ranges = 1;
    for (const label of labels) {
        const { value, range } = splitRangeLabel(label);
        values = Math.max(values, value.length);
        ranges = Math.max(ranges, range.length);
    }
    const needed = Math.max((9 * CHARACTER_WIDTH * ranges + 4) / RANGE_ROOM, (13 * CHARACTER_WIDTH * values + 4) / VALUE_ROOM);
    return Math.max(24, Math.min(48, Math.ceil(needed / 4) * 4));
}

/** One size for every two-line label of a drawing, instead of each filling its own circle. null: no such labels. */
export function rowFontSize(nodes, radius) {
    let longest = 0, rows = 1;
    for (const { label } of nodes) {
        const lines = String(label).split('\n');
        if (lines.length === 1) continue;
        rows = Math.max(rows, lines.length);
        for (const line of lines) longest = Math.max(longest, line.length);
    }
    const side = radius * Math.SQRT2 - 2;
    return longest ? Math.min(radius * 0.5, side / (longest * 0.55), side / (rows * 1.2)) : null;
}

/** A circle wide enough for its longest line at a readable size. Steps of 4, so typing rarely changes it. */
function radiusFor(labels) {
    let longest = 1, rows = 1;
    for (const label of labels.values()) {
        const lines = label.split('\n');
        rows = Math.max(rows, lines.length);
        for (const line of lines) longest = Math.max(longest, line.length);
    }
    if (rows === 1) return longest <= 4 ? 20 : 24;
    return Math.max(24, Math.min(48, Math.ceil((Math.max(longest * 6.05, rows * 13.2) + 4) / Math.SQRT2 / 4) * 4));
}

const drawing = (nodes, labels, edges, more = {}) => ({
    nodes, labels, marks: new Map(), edges, root: nodes[0], directed: false, zeroBased: false, nodeRadius: radiusFor(labels), ...more
});

/** Node k covers [l, r]; its children are 2k and 2k + 1, as in the usual recursive build. */
function segmentTree(values, { op, zeroBased }) {
    const combine = OPERATIONS[op], base = zeroBased ? 0 : 1;
    const nodes = [], labels = new Map(), edges = [];
    const build = (k, l, r) => {
        nodes.push(String(k));
        let value = values[l];
        if (l < r) {
            const middle = (l + r) >> 1;
            for (const child of [2 * k, 2 * k + 1]) edges.push({ u: String(k), v: String(child), w: null });
            value = combine(build(2 * k, l, middle), build(2 * k + 1, middle + 1, r));
        }
        labels.set(String(k), `${show(value)}\n[${l + base},${r + base}]`);
        return value;
    };
    build(1, 0, values.length - 1);
    return drawing(nodes, labels, edges, { nodeRadius: radiusForRanges(labels.values()) });
}

/** The input of an array with one item (from 0) written differently; everything around it stays. */
export function replaceArrayItem(input, index, text) {
    const tokens = readTokens(input), items = dropSizeLine(tokens);
    let at = index + tokens.length - items.length;
    const written = String(input).replace(/[^\s,;[\]{}()]+/g, token => at-- === 0 ? text : token);
    if (dropSizeLine(readTokens(written)).length === items.length) return written;
    // One number per line, and the first happens to count the others: say how many there are.
    return `${items.length}\n${items.map((item, place) => place === index ? text : item.text).join('\n')}`;
}

/** Array order after a bottom-up heapify; node i has the children 2i and 2i + 1. */
export function heapify(values, op = 'min') {
    const heap = [...values], before = op === 'max' ? (a, b) => a > b : (a, b) => a < b;
    for (let start = (heap.length >> 1) - 1; start >= 0; start--) {
        for (let at = start; ;) {
            let best = at;
            for (const child of [2 * at + 1, 2 * at + 2]) if (child < heap.length && before(heap[child], heap[best])) best = child;
            if (best === at) break;
            [heap[at], heap[best]] = [heap[best], heap[at]];
            at = best;
        }
    }
    return heap;
}

function binaryHeap(values, { op }) {
    const heap = heapify(values, op);
    const nodes = heap.map((_, index) => String(index + 1));
    return drawing(nodes, new Map(heap.map((value, index) => [nodes[index], show(value)])),
        nodes.slice(1).map((v, index) => ({ u: String((index + 2) >> 1), v, w: null })));
}

/** List `childrenOf` from each root on, parents first. */
function depthFirst(roots, childrenOf) {
    const order = [], stack = [...roots].reverse();
    while (stack.length) {
        const node = stack.pop();
        order.push(node);
        stack.push(...[...childrenOf(node)].reverse());
    }
    return order;
}

/** Node i holds the sum of the lowbit(i) values ending at i and hangs below i + lowbit(i). */
function fenwickTree(values) {
    const n = values.length, sums = [null, ...values], children = Array.from({ length: n + 1 }, () => []), roots = [];
    const labels = new Map();
    for (let i = 1; i <= n; i++) {
        const parent = i + (i & -i);
        if (parent <= n) { sums[parent] += sums[i]; children[parent].push(i); }
        else roots.push(i);
        labels.set(String(i), `${i}\n[${i - (i & -i) + 1},${i}]\n${show(sums[i])}`);
    }
    const nodes = depthFirst(roots, i => children[i]);
    const edges = nodes.flatMap(u => children[u].map(v => ({ u: String(u), v: String(v), w: null })));
    return drawing(nodes.map(String), labels, edges);
}

/** Nodes are numbered in the order they are created; siblings are drawn in alphabetical order. */
function trie(input) {
    const words = dropSizeLine(readTokens(input, /[\s,;"'[\]{}()]+/));
    if (words.length > MAX_WORDS) fail('最多 60 個單字。', words[MAX_WORDS].line);
    const next = [new Map()], ends = new Set();
    for (const { text, line } of words) {
        if ([...text].length > MAX_WORD_LENGTH) fail('每個單字最多 32 個字元。', line);
        let node = 0;
        for (const letter of text) {
            if (!next[node].has(letter)) {
                if (next.length >= MAX_TRIE_NODES) fail('Trie 最多 400 個節點。', line);
                next[node].set(letter, next.length);
                next.push(new Map());
            }
            node = next[node].get(letter);
        }
        ends.add(String(node));
    }
    const sorted = next.map(children => [...children].sort(([a], [b]) => a < b ? -1 : 1));
    const nodes = depthFirst([0], node => sorted[node].map(([, child]) => child)).map(String);
    const edges = nodes.flatMap(u => sorted[u].map(([w, v]) => ({ u, v: String(v), w })));
    return drawing(nodes, new Map(nodes.map(name => [name, name])), edges, {
        marks: new Map([...ends].map(name => [name, WORD_END_COLOR])), zeroBased: true, count: ends.size
    });
}

/**
 * One union "a b" per line. A first line "N" or "N M" (with M lines below it) gives the elements 1…N;
 * otherwise the elements are the ones that are mentioned.
 */
function readUnions(input) {
    const rows = [];
    for (const token of readTokens(input, /[\s,;]+/)) {
        if (rows.at(-1)?.[0].line === token.line) rows.at(-1).push(token);
        else rows.push([token]);
    }
    const isNumber = ({ text }) => /^\d{1,9}$/.test(text);
    const [first] = rows;
    let size = 0;
    if (first?.every(isNumber)) {
        const rest = rows.slice(1), n = Number(first[0].text);
        const fits = rest.every(row => row.every(token => isNumber(token) && Number(token.text) <= n));
        if (first.length === 1 || (first.length === 2 && rest.length && Number(first[1].text) === rest.length && fits)) {
            size = n;
            rows.shift();
            if (size > MAX_DSU_ITEMS) fail('並查集最多 128 個元素。', first[0].line);
        }
    }
    for (const row of rows) {
        if (row.length !== 2) fail('每行要有兩個元素，例如 1 2。', row[0].line);
        for (const { text, line } of row) if (text.length > 24) fail('元素名稱最多 24 個字。', line);
    }
    if (rows.length > MAX_DSU_UNIONS) fail('最多 500 次合併。', rows[MAX_DSU_UNIONS][0].line);
    const base = rows.some(row => row.some(({ text }) => text === '0')) ? 0 : 1;
    const names = new Set(Array.from({ length: size }, (_, index) => String(index + base)));
    for (const row of rows) for (const { text, line } of row) {
        names.add(text);
        if (names.size > MAX_DSU_ITEMS) fail('並查集最多 128 個元素。', line);
    }
    const items = [...names];
    if (items.every(name => /^\d+$/.test(name))) items.sort((a, b) => a - b);
    return { items, unions: rows.map(row => row.map(({ text }) => text)) };
}

/** Union by size (on a tie the first one stays the root), optionally with path compression in find. */
function disjointSets(input, { compress }) {
    const { items, unions } = readUnions(input);
    if (!items.length) return null;
    const parent = new Map(items.map(item => [item, item])), size = new Map(items.map(item => [item, 1]));
    const find = item => {
        let root = item;
        while (parent.get(root) !== root) root = parent.get(root);
        while (compress && item !== root) {
            const up = parent.get(item);
            parent.set(item, root);
            item = up;
        }
        return root;
    };
    for (const [a, b] of unions) {
        let big = find(a), small = find(b);
        if (big === small) continue;
        if (size.get(big) < size.get(small)) [big, small] = [small, big];
        parent.set(small, big);
        size.set(big, size.get(big) + size.get(small));
    }
    const children = new Map(items.map(item => [item, []])), roots = [];
    for (const item of items) (parent.get(item) === item ? roots : children.get(parent.get(item))).push(item);
    const nodes = depthFirst(roots, item => children.get(item));
    return drawing(nodes, new Map(nodes.map(item => [item, item])),
        nodes.flatMap(u => children.get(u).map(v => ({ u, v, w: null }))), { count: roots.length });
}

const GENERATORS = {
    segment: (input, options) => {
        const values = readArray(input), broken = values.findIndex(value => typeof value === 'number');
        if (broken >= 0 && WHOLE_NUMBERS_ONLY.includes(options.op)) {
            fail('GCD 和 XOR 只能用整數。', dropSizeLine(readTokens(input)).find(({ text }) => !INTEGER.test(text)).line);
        }
        return values.length ? segmentTree(values, options) : null;
    },
    heap: (input, options) => { const values = readArray(input); return values.length ? binaryHeap(values, options) : null; },
    bit: input => { const values = readArray(input); return values.length ? fenwickTree(values) : null; },
    trie: input => readTokens(input, /[\s,;"'[\]{}()]+/).length ? trie(input) : null,
    dsu: disjointSets
};

export function generateStructure({ kind, input, options }) {
    try {
        if (String(input ?? '').length > MAX_SOURCE_LENGTH) fail('輸入太長。', 1);
        return GENERATORS[kind](input, structureOptions(kind, options));
    } catch (error) {
        if (!(error instanceof InputError)) throw error;
        return { error: error.message, line: error.line };
    }
}

/** The options of a kind, with the default wherever a value is missing or unknown; {} for other kinds. */
export function structureOptions(kind, options) {
    const defaults = DEFAULT_OPTIONS[kind], operations = kind === 'segment' ? SEGMENT_OPERATIONS : ['min', 'max'];
    return Object.fromEntries(Object.entries(defaults || {}).map(([key, value]) => {
        const given = options?.[key];
        return [key, key === 'op' ? (operations.includes(given) ? given : value) : typeof given === 'boolean' ? given : value];
    }));
}

/** A saved `source` as the editor needs it, or null when there is none. */
export function readStructureSource(source) {
    if (!source || !GENERATED_KINDS.includes(source.kind) || typeof source.input !== 'string') return null;
    return { kind: source.kind, input: source.input, options: structureOptions(source.kind, source.options) };
}

const LETTERS = 'abcde';
/** Input for the "random" button, with `n` items. */
export function randomSource(kind, n, { zeroBased = false, random = Math.random } = {}) {
    const pick = limit => Math.floor(random() * limit);
    const count = limit => Math.max(1, Math.min(limit, Math.floor(n) || 1));
    if (kind === 'trie') {
        const words = new Set(), wanted = count(MAX_WORDS);
        for (let tries = 0; words.size < wanted && tries < 2000; tries++) {
            words.add(Array.from({ length: 2 + pick(3) }, () => LETTERS[pick(LETTERS.length)]).join(''));
        }
        return [...words].join('\n');
    }
    if (kind === 'dsu') {
        const size = Math.max(2, count(MAX_DSU_ITEMS));
        const rows = Array.from({ length: Math.max(1, Math.round(size * 0.7)) }, () => {
            const a = pick(size), b = pick(size - 1);
            return [a, b < a ? b : b + 1];
        });
        // Counting from 0 shows only where a 0 is written.
        if (zeroBased && !rows.flat().includes(0)) rows[0] = [0, Math.max(...rows[0])];
        for (const [index, row] of rows.entries()) rows[index] = row.map(id => zeroBased ? id : id + 1).join(' ');
        return [size, ...rows].join('\n');
    }
    return Array.from({ length: count(MAX_ARRAY_ITEMS) }, () => pick(20) + 1).join(' ');
}
