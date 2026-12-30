/**
 * Image, SVG, Markdown, HTML and plain-text importers.
 */
import { ImageElement, isSafeImageDataUrl } from '../../elements/ImageElement.js';
import { MermaidElement } from '../../elements/MermaidElement.js';
import { MarkdownElement } from '../../elements/MarkdownElement.js';
import { TextElement } from '../../elements/TextElement.js';
import { importError, IMPORT_LIMITS } from '../ImportInput.js';
import { inputText } from '../textUtils.js';
import { svgTextFromDataUrl, htmlToImportInput } from '../mediaUtils.js';

const RASTER_MIME = /^image\/(png|jpeg|webp|gif)$/;
const DEFAULT_MAX_DISPLAY = { width: 640, height: 480 };

/** Fit (w, h) inside the display box, never upscaling. */
export function fitDisplaySize(width, height, box = DEFAULT_MAX_DISPLAY) {
    const w = Number(width) > 0 ? Number(width) : 320;
    const h = Number(height) > 0 ? Number(height) : 240;
    const scale = Math.min(1, box.width / w, box.height / h);
    return { width: Math.max(8, Math.round(w * scale)), height: Math.max(8, Math.round(h * scale)) };
}

function displayBox(ctx) {
    const view = ctx?.viewport;
    if (view && view.width > 0 && view.height > 0) {
        return { width: Math.max(160, view.width * 0.7), height: Math.max(120, view.height * 0.7) };
    }
    return DEFAULT_MAX_DISPLAY;
}

export const imageImporter = {
    id: 'image',
    label: '圖片',
    detect(input) {
        if (input.kind !== 'image' || typeof input.dataUrl !== 'string') return 0;
        // Any other image input belongs here; parse() rejects unsafe sources with a clear message.
        return input.dataUrl.startsWith('data:image/svg+xml') ? 0 : 1;
    },
    async parse(input, ctx) {
        if (input.kind !== 'image' || typeof input.dataUrl !== 'string') throw importError('沒有可匯入的圖片。');
        let { dataUrl } = input;
        let width = input.width, height = input.height;
        // Never hand a remote or non-image URL to the decoder: that would fetch it.
        if (!/^data:image\/[\w.+-]+;base64,[A-Za-z0-9+/]*={0,2}$/.test(dataUrl)) {
            throw importError('圖片必須是 data:image/…;base64 格式（不接受遠端網址）。');
        }
        if (ctx?.env?.prepareImage) {
            try {
                ({ dataUrl, width, height } = await ctx.env.prepareImage(dataUrl));
            } catch (error) {
                throw importError(error?.message || '圖片無法解碼。');
            }
        }
        if (!isSafeImageDataUrl(dataUrl) || !RASTER_MIME.test(/^data:([\w/+.-]+);/.exec(dataUrl)?.[1] || '')) {
            throw importError('圖片格式不支援（僅限 PNG、JPEG、WebP、GIF）或超過 5 MB。');
        }
        const el = new ImageElement(0, 0);
        el.setSource(dataUrl);
        el.naturalWidth = Number(width) > 0 ? Math.round(width) : 0;
        el.naturalHeight = Number(height) > 0 ? Math.round(height) : 0;
        Object.assign(el, fitDisplaySize(width, height, displayBox(ctx)));
        if (input.name) {
            el.name = input.name.slice(0, 256);
            el.label = el.name.slice(0, 200);
        }
        return { elements: [el] };
    }
};

const SVG_PROLOGUE = /\s*(?:<\?[^>]*>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[^\]]*\]\s*)?>)/iy;
/** The text from the root tag on. The XML declaration, comments and doctype before it are skipped one at a time:
    a single expression for all of them would try every way to divide a row of comments. */
function skipPrologue(svg) {
    let end = 0;
    while (SVG_PROLOGUE.test(svg)) end = SVG_PROLOGUE.lastIndex;
    return svg.slice(end);
}

function svgSource(input) {
    if (input.kind === 'image' && typeof input.dataUrl === 'string' && input.dataUrl.startsWith('data:image/svg+xml')) {
        return svgTextFromDataUrl(input.dataUrl);
    }
    const text = inputText(input).trim();
    return text.length <= IMPORT_LIMITS.maxSvgLength && /^\s*<svg[\s>]/i.test(skipPrologue(text)) ? text : '';
}

/** Intrinsic size from the root <svg> width/height or viewBox. */
export function svgIntrinsicSize(svg) {
    const tag = /^\s*<svg\b[^>]*>/i.exec(skipPrologue(svg))?.[0] || '';
    // "1em" or "100%" says nothing about the size, so the viewBox decides.
    const attr = name => {
        const value = new RegExp(`\\s${name}\\s*=[\\s"']*([\\d.]+)(?![\\d.%]|r?em|ex|v[wh])`, 'i').exec(tag);
        return value ? Number(value[1]) : NaN;
    };
    let width = attr('width'), height = attr('height');
    const viewBox = /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag);
    if (!(width > 0) && viewBox) width = Number(viewBox[1]);
    if (!(height > 0) && viewBox) height = Number(viewBox[2]);
    return { width: width > 0 ? width : 300, height: height > 0 ? height : 150 };
}

export const svgImporter = {
    id: 'svg',
    label: 'SVG／Mermaid',
    detect(input) {
        return svgSource(input) ? 0.95 : 0;
    },
    parse(input, ctx) {
        const svg = svgSource(input);
        if (!svg) throw importError('不是有效的 SVG。');
        const el = new MermaidElement(0, 0);
        const size = fitDisplaySize(...Object.values(svgIntrinsicSize(svg)), displayBox(ctx));
        // deserialize() sanitizes the markup and keeps this size (no fit-to-image jump).
        el.deserialize({ ...el.serialize(), svgString: svg, ...size, label: input.name || 'SVG' });
        if (!el.svgString) throw importError('SVG 無法解析，或內容不安全。');
        return { elements: [el] };
    }
};

const MARKDOWN_SIGNS = [/^#{1,6}\s+\S/m, /^```/m, /\$\$[\s\S]+?\$\$/, /^[ \t]*[-*+][ \t]+\[[ xX]\]\s/m, /^\|.+\|\s*\n\|[\s:|-]+\|/m, /\*\*[^*\n]+\*\*/, /^>\s+\S/m, /\[[^[\]\n]+\]\([^()\s]+[()]/];

/** A heading and nothing but list items: every line may have two words, which would also make a table. */
const isOutline = text => {
    const lines = text.split(/\r?\n/).filter(line => line.trim());
    const isHeading = line => /^#{1,6} \p{L}/u.test(line), items = lines.filter(line => !isHeading(line));
    return items.length > 0 && isHeading(lines[0]) && items.every(line => /^\s*(?:[-*+]|\d+\.)\s+[\p{L}\d`$*]/u.test(line));
};

export const markdownImporter = {
    id: 'markdown',
    label: 'Markdown',
    detect(input) {
        const text = inputText(input);
        if (!text.trim() || text.length > MarkdownElement.MAX_SOURCE_LENGTH) return 0;
        if (isOutline(text)) return 0.9;
        const signs = MARKDOWN_SIGNS.filter(pattern => pattern.test(text)).length;
        return signs >= 2 ? 0.45 : signs === 1 ? 0.3 : 0.04;
    },
    parse(input) {
        const text = inputText(input);
        if (!text.trim()) throw importError('沒有可匯入的 Markdown。');
        if (text.length > MarkdownElement.MAX_SOURCE_LENGTH) throw importError('Markdown 原始內容不得超過 1 MB。');
        return { elements: [new MarkdownElement(0, 0, text)] };
    }
};

export const textImporter = {
    id: 'text',
    label: '文字',
    detect(input) {
        const text = inputText(input);
        if (!text.trim() || text.length > IMPORT_LIMITS.maxTextLength) return 0;
        // Prose (mostly words, not numbers) is best kept as a text box.
        const tokens = text.split(/\s+/).filter(Boolean);
        const numeric = tokens.filter(token => /^-?[\d.]+$/.test(token)).length;
        if (/[\u3400-\u9fff\uf900-\ufaff]/.test(text)) return 0.35;
        return /\p{L}/u.test(text) && numeric / tokens.length < 0.5 ? 0.3 : 0.05;
    },
    parse(input, ctx) {
        const text = inputText(input).replace(/\r\n?/g, '\n').trimEnd();
        if (!text.trim()) throw importError('沒有可匯入的文字。');
        if (text.length > IMPORT_LIMITS.maxTextLength) throw importError('文字不得超過 1 MB。');
        const el = new TextElement(0, 0);
        el.text = text;
        try { ctx?.env?.measureText?.(el); } catch { /* keep the default size */ }
        return { elements: [el] };
    }
};

export const htmlImporter = {
    id: 'html',
    label: 'HTML',
    listed: false,
    detect(input) {
        return input.kind === 'html' && typeof input.html === 'string' && input.html.trim() ? 0.5 : 0;
    },
    async parse(input, ctx) {
        const derived = htmlToImportInput(input.html);
        if (!derived) throw importError('HTML 中沒有可匯入的內容。');
        if (!ctx?.parseNested) throw importError('HTML 匯入需要匯入服務。');
        return ctx.parseNested({ ...derived, name: input.name, options: input.options, hint: derived.hint });
    }
};
