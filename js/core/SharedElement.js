/**
 * How an element is stored in the shared document (written by js/network/BoardCollaboration.js, read and checked by
 * server/src/index.js too).
 *
 * An element is a map. Yjs merges a map key by key, and of two people who set the same key at the same moment one wins.
 * So everything that has to agree shares the key `content`: a matrix never gets the rows of one person and the cells of
 * another. Only a field that is valid whatever the others hold may have a key of its own; a field that is not listed
 * here is part of `content`.
 */
import { MAX_WORLD_COORDINATE } from './WhiteboardElementValidation.js';

const LOOK = ['color', 'fillColor', 'opacity', 'saturation', 'strokeWidth', 'zIndex', 'hidden', 'locked', 'label'];
const PLACE = ['x', 'y', 'rotation'];
const DEFAULT_FIELDS = [...PLACE, ...LOOK];
const SHAPE_FIELDS = [...DEFAULT_FIELDS, 'drawStyle'];
const LINE_FIELDS = [...LOOK, 'drawStyle'];                   // where its ends are is one thing
const CELL_FIELDS = [...DEFAULT_FIELDS, 'highlights'];
const FIELDS = {
    rectangle: SHAPE_FIELDS, circle: SHAPE_FIELDS, ellipse: SHAPE_FIELDS, line: LINE_FIELDS, arrow: LINE_FIELDS,
    pen: ['rotation', ...LOOK],                              // its position follows from its points
    matrix: CELL_FIELDS, stack: CELL_FIELDS, queue: CELL_FIELDS,
    text: [...DEFAULT_FIELDS, 'text', 'fontSize', 'fontFamily', 'textAlign', 'isBold', 'isItalic', 'isUnderline'],
    markdown: [...DEFAULT_FIELDS, 'markdownText', 'fontSize'],
    // Large, and not sent again for every move or resize.
    image: [...DEFAULT_FIELDS, 'src', 'name'], mermaid: [...DEFAULT_FIELDS, 'svgString']
};

const LETTER_FIELDS = new Set(['text', 'markdownText']);
/** Letters of several people add up, so a longer text is replaced as a whole: ten at once stay below the 1,000,000 limit. */
const MAX_LETTERS = 100_000;

/** Whether this text is merged letter by letter (Y.Text) instead of being replaced as a whole. */
export const mergesLetters = (key, value) =>
    LETTER_FIELDS.has(key) && typeof value === 'string' && value.length <= MAX_LETTERS;

const JSON_VALUE_PREFIX = '\u0000cpwb-array-v1:';

/** Objects and lists become one string, which Yjs can only replace as a whole. */
export const encodeValue = value => (value && typeof value === 'object') ||
    (typeof value === 'string' && value.startsWith(JSON_VALUE_PREFIX)) ? JSON_VALUE_PREFIX + JSON.stringify(value) : value;

export const decodeValue = value => typeof value === 'string' && value.startsWith(JSON_VALUE_PREFIX)
    ? JSON.parse(value.slice(JSON_VALUE_PREFIX.length)) : value;

/** The value of every key for a serialized element. */
export function splitElement(data) {
    const own = FIELDS[data.type] || DEFAULT_FIELDS;
    const fields = {}, content = {};
    for (const [key, value] of Object.entries(data)) {
        if (value !== undefined) (own.includes(key) ? fields : content)[key] = value;
    }
    return { ...fields, content };
}

/** The serialized element for the values of all keys. `null` is a field that no longer has a value. */
export function joinElement({ content, ...fields }) {
    const data = { ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null)), ...content };
    // Moved by one person and enlarged by another, it could reach beyond the edge of the board.
    for (const [start, size] of [['x', 'width'], ['y', 'height']]) {
        if (data[start] + data[size] > MAX_WORLD_COORDINATE) data[start] = Math.floor(MAX_WORLD_COORDINATE - data[size]);
    }
    return data;
}
