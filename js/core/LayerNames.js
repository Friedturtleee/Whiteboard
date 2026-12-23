/**
 * Names and rows of the layer list, without any DOM.
 *
 * A layer is called, in this order: the name the user gave it (`element.label`), the first words of a text
 * or Markdown element, or its type plus a running number (矩形 2). Ids never show up in a name, unless the user
 * typed something like one (`element.labelIsCustom`, set since names are typed in the layer list).
 *
 * Type names carry both languages here because the interface translator skips layer names (they may be the
 * user's own words).
 */
export const LAYER_TYPES = Object.freeze({
    rectangle: { name: '矩形', en: 'Rectangle', icon: 'rectangle' },
    circle: { name: '圓形', en: 'Circle', icon: 'circle' },
    ellipse: { name: '橢圓', en: 'Ellipse', icon: 'circle' },
    line: { name: '線段', en: 'Line', icon: 'pen_size_2' },
    arrow: { name: '箭頭', en: 'Arrow', icon: 'north_east' },
    text: { name: '文字', en: 'Text', icon: 'title' },
    markdown: { name: 'Markdown', en: 'Markdown', icon: 'markdown' },
    pen: { name: '筆跡', en: 'Stroke', icon: 'draw' },
    matrix: { name: '矩陣', en: 'Matrix', icon: 'grid_on' },
    stack: { name: '堆疊', en: 'Stack', icon: 'table_rows' },
    queue: { name: '佇列', en: 'Queue', icon: 'view_week' },
    tree: { name: '樹', en: 'Tree', icon: 'account_tree' },
    graph: { name: '圖', en: 'Graph', icon: 'hub' },
    image: { name: '圖片', en: 'Image', icon: 'image' },
    mermaid: { name: '向量圖', en: 'SVG', icon: 'schema' }
});
/** Graphs made by js/graph/StructureGenerators.js are named after what they show. */
const GENERATED_TYPES = Object.freeze({
    segment: { name: '線段樹', en: 'Segment tree', icon: 'account_tree' },
    heap: { name: '二元堆積', en: 'Binary heap', icon: 'account_tree' },
    bit: { name: '樹狀陣列', en: 'Fenwick tree', icon: 'account_tree' },
    trie: { name: 'Trie', en: 'Trie', icon: 'account_tree' },
    dsu: { name: '並查集', en: 'Disjoint sets', icon: 'account_tree' }
});
const FALLBACK_TYPE = Object.freeze({ name: '物件', en: 'Object', icon: 'category' });
const SNIPPET_LENGTH = 24;

const kindOf = el => el.type === 'graph' && GENERATED_TYPES[el.source?.kind] ? el.source.kind
    : LAYER_TYPES[el.shapeType] ? el.shapeType : el.type;
export const layerType = el => LAYER_TYPES[kindOf(el)] || GENERATED_TYPES[kindOf(el)] || FALLBACK_TYPE;

/** `label` starts out as the English type name (or the importer's 'SVG'); that is not a user's name. */
const DEFAULT_LABELS = new Set([...Object.keys(LAYER_TYPES), 'svg']);
/** Older versions and file imports left ids and hashes in `label`: "Rectangle #1f0c…", "9b2e…-….png". */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i;
const MACHINE_NAME = /^(?:image|unnamed|clipboard|blob|[0-9a-f]{12,}|(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{24,})(?:\.[a-z0-9]{2,5})?$/i;
const TYPE_AND_ID = /^[a-z]+\s*#\s*[0-9a-f-]{4,}$/i;

/** The name a user gave this element, or ''. */
export function customLayerName(el) {
    if (typeof el.label !== 'string') return '';
    const label = el.label.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff\ufffd]+/g, ' ').trim();
    if (el.labelIsCustom) return label;
    if (DEFAULT_LABELS.has(label.toLowerCase())) return '';
    return UUID.test(label) || MACHINE_NAME.test(label) || TYPE_AND_ID.test(label) ? '' : label;
}

/** First non-empty line of a text / Markdown element, without the Markdown marks around it. */
function contentName(el) {
    const raw = el.type === 'text' ? el.text : el.type === 'markdown' ? el.markdownText : '';
    if (typeof raw !== 'string') return '';
    for (const line of raw.slice(0, 2000).split(/\r?\n/)) {
        let text = line.trim();
        if (el.type === 'markdown') text = text.replace(/^(?:[-*_]{3,}|#{1,6}|>|[*+-]|\d+\.|```\w*)\s*/, '').replace(/[*_`$]+/g, '');
        text = text.replace(/\s+/g, ' ').trim();
        if (text) return [...text].length > SNIPPET_LENGTH ? `${[...text].slice(0, SNIPPET_LENGTH).join('')}…` : text;
    }
    return '';
}

/**
 * Running numbers per type. A number belongs to an element id for the whole session, so deleting 矩形 1
 * does not rename 矩形 2, and undo brings the old number back. An element that turns into something else
 * (圖 → 線段樹 in the editor) is counted among its new kind.
 */
export class LayerNumbers {
    constructor() { this._reset(); }

    _reset() {
        this._numbers = new Map();     // element id → { kind, number }
        this._last = new Map();
    }

    /** Number the elements that have none yet, from back to front. A different board starts at 1 again. */
    sync(elements) {
        let known = 0;
        for (const el of elements) if (this._numbers.has(el.id)) { known++; this.of(el); }
        if (known === elements.length) return;
        if (known === 0) this._reset();
        for (const el of elements) if (!this._numbers.has(el.id)) this._assign(el);
    }

    of(el) {
        const known = this._numbers.get(el.id);
        if (known && known.kind !== kindOf(el) && this._last.get(known.kind) === known.number) this._last.set(known.kind, known.number - 1);
        if (known?.kind !== kindOf(el)) this._assign(el);
        return this._numbers.get(el.id).number;
    }

    _assign(el) {
        const kind = kindOf(el);
        const number = (this._last.get(kind) || 0) + 1;
        this._last.set(kind, number);
        this._numbers.set(el.id, { kind, number });
    }
}

const typeName = (type, locale) => locale === 'en' ? type.en : type.name;

export function layerName(el, number, locale = 'zh-TW') {
    return customLayerName(el) || contentName(el) || `${typeName(layerType(el), locale)} ${number}`;
}

/** Name of a row of neighbouring strokes: 筆跡 ×12 */
export const strokeGroupName = (count, locale = 'zh-TW') => `${locale === 'en' ? 'Strokes' : LAYER_TYPES.pen.name} ×${count}`;

/**
 * Rows from front to back. Two or more neighbouring strokes become one group row, followed by its strokes
 * when `isExpanded(strokes)` says so.
 *   { key, level: 1 | 2, els: [element, …], group: boolean, expanded: boolean }
 */
export function buildLayerRows(frontToBack, isExpanded = () => false) {
    const rows = [];
    const single = (el, level) => ({ key: el.id, level, els: [el], group: false, expanded: false });
    for (let start = 0; start < frontToBack.length;) {
        let end = start + 1;
        if (frontToBack[start].type === 'pen') while (frontToBack[end]?.type === 'pen') end++;
        if (end - start === 1) rows.push(single(frontToBack[start], 1));
        else {
            const els = frontToBack.slice(start, end);
            const expanded = Boolean(isExpanded(els));
            // Keyed by the oldest stroke: writing more on top keeps the same row.
            rows.push({ key: `group-${els.at(-1).id}`, level: 1, els, group: true, expanded });
            if (expanded) for (const el of els) rows.push(single(el, 2));
        }
        start = end;
    }
    return rows;
}
