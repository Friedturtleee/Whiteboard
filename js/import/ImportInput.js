/**
 * ImportInput — normalize anything that can be imported (pasted text, dropped
 * files, extension payloads) into one plain shape importers understand:
 *
 *   { kind: 'text'|'json'|'file'|'image'|'html',
 *     text?, json?, html?, file?, dataUrl?, mime?, name?, hint?, options? }
 *
 * `hint` names an importer id (graph, tree, matrix, ...) and forces it.
 * Every external value is treated as untrusted: types and sizes are checked
 * here, and element data is validated again before it reaches the board.
 */
import { MAX_IMAGE_DATA_URL_LENGTH } from '../elements/ImageElement.js';

export const IMPORT_LIMITS = Object.freeze({
    maxTextLength: 1_000_000,          // graph/tree/matrix/text sources
    maxHtmlLength: 2_000_000,
    maxSvgLength: 2_000_000,
    maxJsonLength: 25 * 1024 * 1024,   // same cap as "匯入 JSON"
    maxFileBytes: 25 * 1024 * 1024,
    maxImageFileBytes: 20 * 1024 * 1024, // large photos are downscaled before storing
    maxImageDataUrlLength: MAX_IMAGE_DATA_URL_LENGTH,
    maxBatchItems: 50,
    maxNameLength: 256,
    maxOptionKeys: 32
});

export const INPUT_KINDS = Object.freeze(['text', 'json', 'file', 'image', 'html']);

/** Payload `kind` values that are content types: they become a hint on a text/json input. */
const CONTENT_KINDS = new Set(['graph', 'tree', 'matrix', 'array', 'stack', 'queue', 'markdown', 'svg', 'mermaid', 'board', 'elements']);
const HINT_ALIASES = Object.freeze({ array: 'matrix', mermaid: 'svg', elements: 'board', json: 'board' });
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function importError(message) {
    const error = new TypeError(message);
    error.importError = true;
    return error;
}

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const isBlob = value => typeof Blob !== 'undefined' && value instanceof Blob;

function checkString(value, max, label) {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') throw importError(`${label}必須是字串。`);
    if (value.length > max) throw importError(`${label}超過大小上限。`);
    return value;
}

/** Keep only primitive option values (booleans, finite numbers, short strings). */
export function sanitizeOptions(options) {
    if (options === undefined || options === null) return {};
    if (!isPlainObject(options)) throw importError('匯入選項格式錯誤。');
    const result = {};
    const entries = Object.entries(options);
    if (entries.length > IMPORT_LIMITS.maxOptionKeys) throw importError('匯入選項過多。');
    for (const [key, value] of entries) {
        if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key)) continue;
        if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) ||
            (typeof value === 'string' && value.length <= 256)) {
            result[key] = value;
        }
    }
    return result;
}

export function normalizeHint(hint) {
    if (hint === undefined || hint === null || hint === '' || hint === 'auto') return undefined;
    if (typeof hint !== 'string') throw importError('匯入類型必須是字串。');
    const value = HINT_ALIASES[hint] || hint;
    if (!ID_PATTERN.test(value)) throw importError('匯入類型格式錯誤。');
    return value;
}

function textInput(text, extra) {
    return { kind: 'text', text: checkString(text, IMPORT_LIMITS.maxJsonLength, '文字內容'), ...extra };
}

/**
 * Turn a user/extension payload into a normalized input. Throws a TypeError
 * (with `importError: true`) for malformed or oversized payloads.
 */
export function normalizeImportInput(raw) {
    if (typeof raw === 'string') return textInput(raw, {});
    if (isBlob(raw)) {
        return { kind: 'file', file: raw, mime: String(raw.type || ''), name: String(raw.name || '').slice(0, IMPORT_LIMITS.maxNameLength) };
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw importError('匯入資料格式錯誤。');

    const rawKind = raw.kind ?? raw.type;
    if (typeof rawKind !== 'string') throw importError('匯入資料缺少 kind。');
    const extra = {
        name: checkString(raw.name, IMPORT_LIMITS.maxNameLength, '名稱'),
        options: sanitizeOptions(raw.options)
    };
    if (raw.hint !== undefined) extra.hint = normalizeHint(raw.hint);
    if (extra.name === undefined) delete extra.name;

    if (CONTENT_KINDS.has(rawKind)) {
        const hint = normalizeHint(rawKind);
        if (rawKind === 'svg' || rawKind === 'mermaid') {
            return { kind: 'text', text: checkString(raw.svg ?? raw.text, IMPORT_LIMITS.maxSvgLength, 'SVG'), ...extra, hint };
        }
        if (hint === 'board') {
            const json = raw.json ?? raw.board ?? (Array.isArray(raw.elements) ? { elements: raw.elements, camera: raw.camera } : undefined);
            if (json !== undefined) return { kind: 'json', json, ...extra, hint };
        }
        if (Array.isArray(raw.items)) return { kind: 'json', json: raw.items, ...extra, hint };
        if (raw.data !== undefined && raw.data !== null && typeof raw.data === 'object') {
            return { kind: 'json', json: raw.data, ...extra, hint };
        }
        const input = textInput(raw.text, { ...extra, hint });
        if (typeof input.text !== 'string') throw importError('匯入資料缺少 text。');
        return input;
    }

    switch (rawKind) {
    case 'text': {
        const input = textInput(raw.text, extra);
        if (typeof input.text !== 'string') throw importError('匯入資料缺少 text。');
        return input;
    }
    case 'json': {
        if (typeof raw.text === 'string') {
            checkString(raw.text, IMPORT_LIMITS.maxJsonLength, 'JSON');
            return { kind: 'text', text: raw.text, ...extra };
        }
        if (raw.json === undefined) throw importError('匯入資料缺少 json。');
        return { kind: 'json', json: raw.json, ...extra };
    }
    case 'html': {
        const html = checkString(raw.html ?? raw.text, IMPORT_LIMITS.maxHtmlLength, 'HTML');
        if (typeof html !== 'string') throw importError('匯入資料缺少 html。');
        return { kind: 'html', html, ...extra };
    }
    case 'image': {
        const dataUrl = checkString(raw.dataUrl ?? raw.src, IMPORT_LIMITS.maxImageDataUrlLength * 3, '圖片');
        if (isBlob(raw.file)) return { kind: 'file', file: raw.file, mime: String(raw.file.type || ''), ...extra };
        if (typeof dataUrl !== 'string') throw importError('圖片缺少 dataUrl。');
        const mime = /^data:([\w/+.-]+)[;,]/.exec(dataUrl)?.[1]?.toLowerCase() || '';
        const input = { kind: 'image', dataUrl, mime, ...extra };
        for (const key of ['width', 'height']) {
            if (Number.isFinite(raw[key]) && raw[key] > 0) input[key] = Math.min(raw[key], 100000);
        }
        return input;
    }
    case 'file':
        if (!isBlob(raw.file)) throw importError('匯入資料缺少檔案。');
        return { kind: 'file', file: raw.file, mime: String(raw.file.type || ''), name: String(raw.file.name || raw.name || '').slice(0, IMPORT_LIMITS.maxNameLength), options: extra.options, hint: extra.hint };
    default:
        throw importError('不支援的匯入類型：' + rawKind.slice(0, 32));
    }
}
