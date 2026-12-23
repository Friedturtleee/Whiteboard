/**
 * Browser helpers for files, images and HTML. Every function degrades to a
 * plain (DOM-free) path so the importers stay testable under Node.
 */
import { isSafeImageDataUrl, MAX_IMAGE_DATA_URL_LENGTH } from '../elements/ImageElement.js';
import { trimRowEnd } from './textUtils.js';

const MAX_STORED_DIMENSION = 2048;          // bigger bitmaps are downscaled before storing
const REENCODE_ABOVE_LENGTH = 1_500_000;    // ≈ 1.1 MB: keep autosave (localStorage) usable

export function readFileAsText(file) {
    if (typeof file?.text === 'function') return file.text();
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error || new Error('無法讀取檔案。'));
        reader.readAsText(file);
    });
}

export function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error || new Error('無法讀取檔案。'));
        reader.readAsDataURL(file);
    });
}

/** Decode a data URL into an Image (browser only). */
export function decodeImage(dataUrl) {
    return new Promise((resolve, reject) => {
        if (typeof Image === 'undefined') { reject(new Error('無法解碼圖片。')); return; }
        const image = new Image();
        image.decoding = 'async';
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('圖片無法解碼，檔案可能已損毀。'));
        image.src = dataUrl;
    });
}

/**
 * Make a raster data URL safe to store: decode it (proves it is an image),
 * downscale anything larger than 2048 px and re-encode big files so one
 * screenshot does not exhaust the autosave quota.
 * Returns { dataUrl, width, height }.
 */
export async function prepareRasterImage(dataUrl) {
    const image = await decodeImage(dataUrl);
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) throw new Error('圖片尺寸無效。');
    const scale = Math.min(1, MAX_STORED_DIMENSION / Math.max(width, height));
    const animatedGif = dataUrl.startsWith('data:image/gif');
    if (scale === 1 && (dataUrl.length <= REENCODE_ABOVE_LENGTH || animatedGif) && isSafeImageDataUrl(dataUrl)) {
        return { dataUrl, width, height };
    }
    if (typeof document === 'undefined') return { dataUrl, width, height };
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return { dataUrl, width, height };
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const candidates = [dataUrl];
    for (const [type, quality] of [['image/webp', 0.9], ['image/png'], ['image/jpeg', 0.88]]) {
        try {
            const encoded = canvas.toDataURL(type, quality);
            if (isSafeImageDataUrl(encoded)) candidates.push(encoded);
        } catch { /* tainted or unsupported: skip */ }
    }
    const best = candidates
        .filter(candidate => isSafeImageDataUrl(candidate) && candidate.length <= MAX_IMAGE_DATA_URL_LENGTH)
        .filter(candidate => scale === 1 || candidate !== dataUrl)
        .sort((a, b) => a.length - b.length)[0];
    if (!best) throw new Error('圖片超過 5 MB，且無法壓縮。');
    return { dataUrl: best, width: canvas.width, height: canvas.height };
}

/** Decode the text of a `data:image/svg+xml` URL (base64 or percent-encoded). */
export function svgTextFromDataUrl(dataUrl) {
    const match = /^data:image\/svg\+xml(;charset=[\w-]+)?(;base64)?,(.*)$/is.exec(dataUrl || '');
    if (!match) return '';
    try {
        if (match[2]) {
            const binary = atob(match[3]);
            const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
            return new TextDecoder().decode(bytes);
        }
        return decodeURIComponent(match[3]);
    } catch {
        return '';
    }
}

const BLOCK_TAGS = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIGCAPTION', 'FIGURE',
    'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE',
    'SECTION', 'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'UL']);
/** Not content. The labels in an SVG belong to the drawing (its tag name is lower case, also in HTML). */
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'IFRAME', 'OBJECT', 'BUTTON', 'svg']);
/** Between these tags there is only the white space of the source, which would shift the cells. */
const TABLE_PARTS = new Set(['TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR']);

function decodeEntities(text) {
    return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (all, code) => {
        const lower = code.toLowerCase();
        if (lower === 'amp') return '&';
        if (lower === 'lt') return '<';
        if (lower === 'gt') return '>';
        if (lower === 'quot') return '"';
        if (lower === 'apos') return "'";
        if (lower === 'nbsp') return ' ';
        const point = lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
        return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : all;
    });
}

/** Tidy extracted text. A tab or U+3000 at the start of a line stays: it is an empty first cell. */
function tidyLines(text) {
    const lines = text.split('\n').map(line => line.replace(/^ +/, '').replace(/(^|[^ \t])[ \t]+$/, '$1'));
    const tidy = trimRowEnd(lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^[^\S\t\u3000]+/, ''));
    return tidy.trim() ? tidy : '';
}

/** innerText-like text of a parsed node: blocks become lines, table cells tabs. */
function nodeText(node) {
    let out = '';
    const walk = current => {
        if (current.nodeType === 3) {
            if (TABLE_PARTS.has(current.parentElement?.tagName)) return;
            out += current.nodeValue.replace(/[ \t\r\n]+/g, current.parentElement?.closest?.('pre') ? '$&' : ' ');
            return;
        }
        if (current.nodeType !== 1 || SKIP_TAGS.has(current.tagName)) return;
        const tag = current.tagName;
        if (tag === 'BR') { out += '\n'; return; }
        const block = BLOCK_TAGS.has(tag);
        if (block && out && !out.endsWith('\n')) out += '\n';
        for (const child of current.childNodes) walk(child);
        if (tag === 'TD' || tag === 'TH') out += '\t';
        if (block && !out.endsWith('\n')) out += '\n';
    };
    walk(node);
    return tidyLines(out);
}

/**
 * Reduce copied/extension HTML to an importable input: plain text (tables →
 * TSV, <pre> kept as lines) or, without any text, a lone data-URL image or an SVG.
 * DOMParser('text/html') never runs scripts; nothing is inserted in the page.
 */
export function htmlToImportInput(html) {
    if (typeof html !== 'string' || !html.trim()) return null;
    if (typeof DOMParser === 'undefined') {
        const text = tidyLines(decodeEntities(html
            .replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, '')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/(td|th)\s*>/gi, '\t')
            .replace(/<\/(p|div|li|tr|pre|h[1-6]|table)\s*>/gi, '\n')
            .replace(/<[^>]*>/g, '')));
        return text ? { kind: 'text', text } : null;
    }
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const body = doc.body;
    if (!body) return null;
    const text = nodeText(body);
    const images = [...body.querySelectorAll('img')];
    if (!text && images.length === 1) {
        const src = images[0].getAttribute('src') || '';
        if (src.startsWith('data:image/')) return { kind: 'image', dataUrl: src, mime: /^data:([\w/+.-]+)/.exec(src)?.[1] || '' };
    }
    const svg = body.querySelector('svg');
    if (!text && svg) return { kind: 'text', text: new XMLSerializer().serializeToString(svg), hint: 'svg' };
    // Prefer the first table or <pre> block (problem samples) when present.
    const focus = body.querySelector('table') || body.querySelector('pre');
    const focused = focus ? nodeText(focus) : '';
    const result = focused || text;
    return result ? { kind: 'text', text: result } : null;
}
