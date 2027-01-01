/**
 * Objects as a picture, as PNG or SVG (menus: js/app/ImageExport.js). The paper is 'white', 'transparent' (both with
 * the colours of js/core/PaperColors.js) or 'dark', which looks like the board.
 */
import { elementsInPaintOrder } from './ElementOrder.js';
import { onPaper } from './PaperColors.js';
import { SvgContext } from './SvgContext.js';

const MAX_CANVAS_DIMENSION = 16384;
const MAX_CANVAS_PIXELS = 16_000_000;
export const PAPERS = Object.freeze({ white: '#ffffff', transparent: '', dark: '#1e1e1e' });

/** Draw without what belongs to editing: highlighted cells, selected nodes and edges. */
function withoutHighlights(el, draw) {
    const saved = [];
    const set = (target, key, value) => { saved.push([target, key, target[key]]); target[key] = value; };
    if (el.selectedCells?.size) set(el, 'selectedCells', new Set());
    if (el.selectedIndices?.size) set(el, 'selectedIndices', new Set());
    if (el.type === 'graph') {
        for (const item of [...el.nodes.values(), ...el.edges]) if (item.selected) set(item, 'selected', false);
    }
    try { draw(); } finally { for (const [target, key, value] of saved) target[key] = value; }
}

/** The area with all of them and `padding` around it, or null when there is nothing to draw. */
function frameOf(elements, padding) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const el of elements) {
        const b = el.getRotatedBounds ? el.getRotatedBounds() : el.getBounds();
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.w);
        maxY = Math.max(maxY, b.y + b.h);
    }
    const width = maxX - minX + padding * 2, height = maxY - minY + padding * 2;
    return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
        ? { x: minX - padding, y: minY - padding, width, height } : null;
}

const colorsFor = (ctx, paper) => paper === 'dark' ? ctx : onPaper(ctx, { transparent: paper === 'transparent' });

/** Draw `elements` onto a new canvas that just fits them. Returns null when there is nothing to draw or no canvas. */
export function renderElements(elements, { padding = 40, maxScale = 2, paper = 'white' } = {}) {
    const frame = frameOf(elements, padding);
    if (!frame) return null;
    // Keep large boards exportable without allocating an unbounded bitmap.
    const scale = Math.min(
        maxScale,
        MAX_CANVAS_DIMENSION / frame.width,
        MAX_CANVAS_DIMENSION / frame.height,
        Math.sqrt(MAX_CANVAS_PIXELS / (frame.width * frame.height))
    );
    if (!Number.isFinite(scale) || scale <= 0) return null;

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(frame.width * scale));
    canvas.height = Math.max(1, Math.ceil(frame.height * scale));
    const surface = canvas.getContext('2d');
    if (!surface) return null;
    if (PAPERS[paper]) {
        surface.fillStyle = PAPERS[paper];
        surface.fillRect(0, 0, canvas.width, canvas.height);
    }
    surface.scale(scale, scale);
    surface.translate(-frame.x, -frame.y);
    const ctx = colorsFor(surface, paper);
    for (const el of elementsInPaintOrder(elements)) {
        ctx.save();
        withoutHighlights(el, () => el.draw(ctx, { zoom: 1 }));
        ctx.restore();
    }
    return canvas;
}

export function canvasToPNG(canvas) {
    return new Promise((resolve, reject) => canvas.toBlob(
        blob => (blob ? resolve(blob) : reject(new Error('The browser could not encode the canvas.'))), 'image/png'));
}

/** The same as SVG: { texts, toText(css) } (see js/core/SvgFonts.js for both), or null. */
export function renderElementsAsSvg(elements, { padding = 40, paper = 'white', ruler = document.createElement('canvas').getContext('2d') } = {}) {
    const frame = frameOf(elements, padding);
    if (!frame || !ruler) return null;
    const svg = new SvgContext(frame.width, frame.height, ruler);
    svg.translate(-frame.x, -frame.y);
    const ctx = colorsFor(svg, paper);
    for (const el of elementsInPaintOrder(elements)) {
        svg.beginGroup();                    // one group for each object, for whoever edits the file
        ctx.save();
        withoutHighlights(el, () => el.draw(ctx, { zoom: 1 }));
        ctx.restore();
        svg.endGroup();
    }
    return { texts: svg.texts, toText: (css = '') => svg.toSVG({ background: PAPERS[paper] ?? '', css }) };
}
