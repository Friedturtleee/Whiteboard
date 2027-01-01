/**
 * MarkdownLayout — turns rendered Markdown HTML into a list of drawing operations.
 *
 * The browser lays the HTML out once in an off-screen container (css/markdown.css, KaTeX and web fonts
 * apply as usual). The position of every text run, box, border, formula path and checkbox is then read
 * back, so the canvas draws real text: sharp at any zoom, cheap to pan, and never tainted.
 */

/** Marks "the element's own colour" in computed styles; it is resolved while painting. */
const BASE_COLOR = 'rgb(1, 2, 3)';
const SPACE = /[ \t\r\n\f]/;
const TASK_FILL = '#4579a1';
const MIN_FIT = 0.45;
/** Text smaller than this many device pixels is drawn as a bar: unreadable anyway, and much faster. */
const GREEK_BELOW_PX = 2;

const ascents = new Map();          // CSS font → distance from the top of a text box to its baseline
let fontEpoch = 0;
if (typeof document !== 'undefined') {
    // A web font that arrives later changes every measurement taken with its fallback.
    document.fonts?.addEventListener?.('loadingdone', () => { ascents.clear(); fontEpoch++; });
}
export const getFontEpoch = () => fontEpoch;
export const canLayoutMarkdown = () => typeof document !== 'undefined' && Boolean(document.body) &&
    typeof document.createRange === 'function' && typeof getComputedStyle === 'function';

const visible = color => color && color !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(color);
const paintColor = color => color === BASE_COLOR ? null : color;

/** Narrow [start, end) past the spaces CSS collapses. Full-width and non-breaking spaces take up room, so they stay. */
function trimSpaces(data, start, end) {
    while (start < end && SPACE.test(data[start])) start++;
    while (end > start && SPACE.test(data[end - 1])) end--;
    return [start, end];
}

/** List markers are real elements: ::marker cannot be measured. */
function addListMarkers(root) {
    for (const list of root.querySelectorAll('ul, ol')) {
        let depth = 0;
        for (let parent = list.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'UL') depth++;
        let number = list.tagName === 'OL' ? list.start : 0;
        for (const item of list.children) {
            if (item.tagName !== 'LI') continue;
            if (item.querySelector(':scope > input, :scope > p:first-child > input')) {
                item.classList.add('md-task-item');
            } else {
                const marker = document.createElement('span');
                marker.className = 'md-marker';
                marker.textContent = list.tagName === 'OL' ? `${number}.` : ['•', '◦', '▪'][Math.min(depth, 2)];
                item.prepend(marker);
            }
            number++;
        }
    }
}

/** Wide formulas and tables shrink to the column instead of running out of the element. */
function fitWideBlocks(root) {
    const wide = [];
    for (const block of root.querySelectorAll('table, .md-katex-display')) {
        const parent = getComputedStyle(block.parentElement);
        const available = block.parentElement.clientWidth - parseFloat(parent.paddingLeft) - parseFloat(parent.paddingRight);
        const needed = block.tagName === 'TABLE' ? block.offsetWidth : block.scrollWidth;
        if (available > 0 && needed > available + 1) wide.push([block, Math.max(MIN_FIT, available / needed * 0.99)]);
    }
    for (const [block, ratio] of wide) block.style.fontSize = `${ratio}em`;
}

class Collector {
    constructor(root) {
        this.root = root;
        this.origin = root.getBoundingClientRect();
        this.range = document.createRange();
        this.styles = new Map();
        this.ops = [];
        this.tasks = [];
        this.nextStyleId = 1;
    }

    /** Computed styles are cached by tag/class path; elements with inline styles are always read. */
    style(element, parent) {
        const tag = element.tagName;
        const unique = element.hasAttribute('style');
        const cell = tag === 'TD' || tag === 'TH' ? `:${element.cellIndex > 0 ? 1 : 0}` : '';
        const key = `${parent.id}>${tag}.${element.getAttribute('class') || ''}${cell}`;
        const known = !unique && this.styles.get(key);
        if (known) return known;
        const css = getComputedStyle(element);
        const border = side => ({ width: parseFloat(css[`border${side}Width`]) || 0, color: css[`border${side}Color`] });
        const borders = [border('Top'), border('Right'), border('Bottom'), border('Left')];
        const style = {
            id: this.nextStyleId++,
            hidden: css.display === 'none',
            opacity: Number(css.opacity),
            font: `${css.fontStyle} ${css.fontWeight} ${css.fontSize} ${css.fontFamily}`,
            size: parseFloat(css.fontSize),
            color: css.color,
            background: visible(css.backgroundColor) ? css.backgroundColor : '',
            borders: borders.some(side => side.width > 0 && visible(side.color)) ? borders : null,
            radius: parseFloat(css.borderTopLeftRadius) || 0,
            line: css.textDecorationLine === 'none' ? '' : css.textDecorationLine,
            pre: css.whiteSpace.startsWith('pre'),
            clips: css.overflowX === 'hidden'
        };
        if (!unique) this.styles.set(key, style);
        return style;
    }

    push(op) {
        this.ops.push(op);
    }

    walk(element, parent, alpha, line) {
        const style = this.style(element, parent);
        if (style.hidden) return;
        alpha *= style.opacity;
        const tag = element.tagName.toUpperCase();
        if (tag === 'SVG') { this.svg(element, style, alpha, parent.clips ? element.parentElement : null); return; }
        if (tag === 'INPUT') { this.task(element, alpha); return; }
        if (style.background || style.borders) this.box(element, style, alpha);
        if (element.mdImage) { this.image(element, alpha); return; }
        if (style.line) line = { kind: style.line, color: style.color };
        for (let node = element.firstChild; node; node = node.nextSibling) {
            if (node.nodeType === 3) this.text(node, style, alpha, line);
            else if (node.nodeType === 1) this.walk(node, style, alpha, line);
        }
    }

    rect(element) {
        const r = element.getBoundingClientRect();
        const x = r.left - this.origin.left, y = r.top - this.origin.top;
        return { x, y, w: r.width, h: r.height, top: y, bottom: y + r.height };
    }

    box(element, style, alpha) {
        const area = this.rect(element);
        const { borders, radius } = style;
        const uniform = borders && borders.every(side => side.width === borders[0].width && side.color === borders[0].color);
        if (style.background) this.push({ kind: 'fill', ...area, radius, color: paintColor(style.background), alpha });
        if (uniform) {
            this.push({ kind: 'frame', ...area, radius, width: borders[0].width, color: paintColor(borders[0].color), alpha });
        } else if (borders) {
            const [top, right, bottom, left] = borders;
            const side = (width, color, x, y, w, h) => {
                if (width > 0 && visible(color)) {
                    this.push({ kind: 'fill', x, y, w, h, top: y, bottom: y + h, radius: 0, color: paintColor(color), alpha });
                }
            };
            side(top.width, top.color, area.x, area.y, area.w, top.width);
            side(bottom.width, bottom.color, area.x, area.y + area.h - bottom.width, area.w, bottom.width);
            side(left.width, left.color, area.x, area.y, left.width, area.h);
            side(right.width, right.color, area.x + area.w - right.width, area.y, right.width, area.h);
        }
    }

    text(node, style, alpha, line) {
        const { data } = node;
        if (!visible(style.color)) return;
        if (!style.pre) { this.fragment(node, 0, data.length, style, alpha, line); return; }
        for (let start = 0; start <= data.length;) {
            let end = data.indexOf('\n', start);
            if (end < 0) end = data.length;
            this.fragment(node, start, end, style, alpha, line);
            start = end + 1;
        }
    }

    /** One stretch of text without forced breaks; it may still wrap onto several lines. */
    fragment(node, start, end, style, alpha, line) {
        const { data } = node;
        [start, end] = trimSpaces(data, start, end);
        if (start >= end) return;
        const { range } = this;
        range.setStart(node, start);
        range.setEnd(node, end);
        const rows = [];
        for (const r of range.getClientRects()) {
            if (r.width === 0) continue;       // WebKit adds an empty box at the end of the line before
            const last = rows[rows.length - 1];
            if (last && Math.abs(r.top - last.top) < 1) last.right = Math.max(last.right, r.right);
            else rows.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
        }
        if (!rows.length) return;
        let from = start, length = Math.ceil((end - start) / rows.length);
        for (let index = 0; index < rows.length; index++) {
            const to = index + 1 < rows.length ? this.rowStart(node, from + 1, end, rows[index + 1].top, from + length) : end;
            length = to - from;
            let text = data.slice(...trimSpaces(data, from, to));
            if (!style.pre) text = text.replace(/[ \t\r\n\f]+/g, ' ');
            if (text) this.textRow(text, rows[index], style, alpha, line);
            from = to;
        }
    }

    /** First offset whose character sits at or below `top`; rows are about equally long, so search from a guess. */
    rowStart(node, low, high, top, guess) {
        const { range } = this;
        const limit = high;
        const topOf = offset => {
            for (let index = offset; index < limit; index++) {
                range.setStart(node, index);
                range.setEnd(node, index + 1);
                const rects = range.getClientRects();
                if (rects.length) return rects[rects.length - 1].top;
            }
            return Infinity;
        };
        const passed = offset => topOf(offset) >= top - 0.5;
        // Close in from the guess with growing steps, then halve what is left.
        const near = Math.max(low, guess);
        if (near < high) {
            let step = 2;
            if (passed(near)) {
                high = near;
                while (high - step > low && passed(high - step)) { high -= step; step *= 3; }
                low = Math.max(low, high - step);
            } else {
                low = near + 1;
                while (low + step < high && !passed(low + step)) { low += step + 1; step *= 3; }
                high = Math.min(high, low + step);
            }
        }
        while (low < high) {
            const middle = (low + high) >> 1;
            if (passed(middle)) high = middle;
            else low = middle + 1;
        }
        const code = node.data.charCodeAt(low);
        return code >= 0xDC00 && code <= 0xDFFF ? low - 1 : low;
    }

    textRow(text, row, style, alpha, line) {
        this.push({
            kind: 'text', text, font: style.font, size: style.size,
            x: row.left - this.origin.left, w: row.right - row.left, y: 0,
            top: row.top - this.origin.top, bottom: row.bottom - this.origin.top,
            color: paintColor(style.color), alpha, line: line ? { kind: line.kind, color: paintColor(line.color) } : null
        });
    }

    task(element, alpha) {
        const area = this.rect(element);
        const index = this.tasks.length;
        this.tasks.push({ x: area.x, y: area.y, size: area.w, index, checked: element.checked });
        this.push({ kind: 'task', ...area, checked: element.checked, alpha });
    }

    image(element, alpha) {
        this.push({ kind: 'image', ...this.rect(element), image: element.mdImage, alpha });
    }

    /** KaTeX draws roots, arrows, tall brackets and \cancel strokes as inline SVG. */
    svg(element, style, alpha, clipElement) {
        const area = this.rect(element);
        const [, , boxWidth, boxHeight] = (element.getAttribute('viewBox') || `0 0 ${area.w} ${area.h}`).split(/[\s,]+/).map(Number);
        if (!(boxWidth > 0 && boxHeight > 0)) return;
        const fit = element.getAttribute('preserveAspectRatio') || 'xMidYMid meet';
        let scaleX = area.w / boxWidth, scaleY = area.h / boxHeight;
        if (!fit.startsWith('none')) {
            scaleX = scaleY = fit.includes('slice') ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
        }
        const align = fit.startsWith('xMin') || fit.startsWith('none') ? 0 : fit.startsWith('xMax') ? 1 : 0.5;
        const length = (value, full) => String(value).endsWith('%') ? parseFloat(value) / 100 * full
            : String(value).endsWith('em') ? parseFloat(value) * style.size : parseFloat(value) || 0;
        this.push({
            kind: 'svg', ...area, clip: clipElement ? this.rect(clipElement) : area,
            tx: area.x + (area.w - boxWidth * scaleX) * align, scaleX, scaleY,
            paths: [...element.querySelectorAll('path')].map(path => {
                const svgPath = path.getAttribute('d') || '';
                return Object.assign(new Path2D(svgPath), { svgPath });      // as text too, for js/core/SvgContext.js
            }),
            lines: [...element.querySelectorAll('line')].map(item => ({
                x1: length(item.getAttribute('x1'), area.w), y1: length(item.getAttribute('y1'), area.h),
                x2: length(item.getAttribute('x2'), area.w), y2: length(item.getAttribute('y2'), area.h),
                width: length(item.getAttribute('stroke-width'), 1)
            })),
            color: paintColor(style.color), alpha
        });
    }

    /** Baselines depend on the font only, so each font is measured once with a small probe. */
    resolveBaselines() {
        const missing = new Set();
        for (const op of this.ops) if (op.kind === 'text' && !ascents.has(op.font)) missing.add(op.font);
        const probes = [...missing].map(font => {
            const probe = document.createElement('div');
            probe.style.cssText = 'position:absolute;top:0;left:0;white-space:nowrap';
            probe.style.font = font;
            const marker = document.createElement('i');
            marker.style.cssText = 'display:inline-block;width:0;height:0';
            probe.append('x', marker);
            return { font, probe, marker };
        });
        this.root.append(...probes.map(item => item.probe));
        for (const { font, probe, marker } of probes) {
            this.range.selectNodeContents(probe.firstChild);
            ascents.set(font, marker.getBoundingClientRect().bottom - this.range.getBoundingClientRect().top);
        }
        for (const op of this.ops) if (op.kind === 'text') op.y = op.top + ascents.get(op.font);
    }
}

/**
 * Lay out rendered Markdown at `width` CSS pixels.
 * `resolveImage(url)` returns a loaded, CORS-clean image or null (its alt text is shown instead).
 * Returns { ops, tasks, height, tooLarge }.
 */
export function layoutMarkdown(html, { width, fontSize, maxHeight, resolveImage }) {
    const template = document.createElement('template');
    template.innerHTML = html;               // inert: nothing in it can load or run
    for (const source of template.content.querySelectorAll('img')) {
        const image = resolveImage?.(source.getAttribute('src'));
        const holder = document.createElement('span');
        holder.className = image ? 'md-image' : 'md-image-missing';
        if (image) {
            holder.mdImage = image;
            holder.style.width = `${image.naturalWidth}px`;
            holder.style.aspectRatio = `${image.naturalWidth} / ${image.naturalHeight}`;
        } else {
            holder.textContent = source.alt || source.getAttribute('src') || '';
        }
        source.replaceWith(holder);
    }
    const root = document.createElement('div');
    root.className = 'md-render-container';
    root.setAttribute('aria-hidden', 'true');
    root.style.width = `${width}px`;
    root.style.fontSize = `${fontSize}px`;
    root.style.color = BASE_COLOR;
    root.append(document.adoptNode(template.content));   // adopting keeps the mdImage references
    addListMarkers(root);
    document.body.append(root);
    try {
        fitWideBlocks(root);
        const height = root.getBoundingClientRect().height;
        if (height > maxHeight) return { ops: [], tasks: [], height, tooLarge: true };
        const collector = new Collector(root);
        collector.walk(root, { id: 0, clips: false }, 1, null);
        collector.resolveBaselines();
        return { ops: collector.ops, tasks: collector.tasks, height, tooLarge: false };
    } finally {
        root.remove();
        root.textContent = '';               // leaves nothing for page-wide DOM observers to walk
    }
}

function tracePath(ctx, op, inset = 0) {
    const x = op.x + inset, y = op.y + inset, w = op.w - inset * 2, h = op.h - inset * 2;
    ctx.beginPath();
    if (op.radius > 0 && typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, Math.max(0, op.radius - inset));
    else ctx.rect(x, y, w, h);
}

let activeFont = '';     // setting ctx.font is slow, so it is only assigned when it changes
const PAINTERS = {
    text(ctx, op, color, scale) {
        if (op.size * scale < GREEK_BELOW_PX) {
            ctx.globalAlpha *= 0.5;
            ctx.fillStyle = color;
            ctx.fillRect(op.x, op.y - op.size * 0.45, op.w, op.size * 0.4);
            return;
        }
        if (activeFont !== op.font) ctx.font = activeFont = op.font;
        ctx.fillStyle = color;
        ctx.fillText(op.text, op.x, op.y);
        if (!op.line) return;
        if (op.line.color) ctx.fillStyle = op.line.color;
        const thickness = Math.max(0.8, op.size / 16);
        if (op.line.kind.includes('underline')) ctx.fillRect(op.x, op.y + op.size * 0.14, op.w, thickness);
        if (op.line.kind.includes('line-through')) ctx.fillRect(op.x, op.y - op.size * 0.3, op.w, thickness);
    },
    fill(ctx, op, color) {
        ctx.fillStyle = color;
        if (!op.radius) { ctx.fillRect(op.x, op.y, op.w, op.h); return; }
        tracePath(ctx, op);
        ctx.fill();
    },
    frame(ctx, op, color) {
        ctx.strokeStyle = color;
        ctx.lineWidth = op.width;
        tracePath(ctx, op, op.width / 2);
        ctx.stroke();
    },
    task(ctx, op, color) {
        const s = op.w;
        ctx.lineWidth = Math.max(1, s * 0.09);
        tracePath(ctx, { ...op, radius: s * 0.22 }, ctx.lineWidth / 2);
        if (!op.checked) {
            ctx.globalAlpha *= 0.6;
            ctx.strokeStyle = color;
            ctx.stroke();
            return;
        }
        ctx.fillStyle = ctx.strokeStyle = TASK_FILL;
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = s * 0.13;
        ctx.lineCap = ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(op.x + s * 0.26, op.y + s * 0.52);
        ctx.lineTo(op.x + s * 0.43, op.y + s * 0.69);
        ctx.lineTo(op.x + s * 0.75, op.y + s * 0.33);
        ctx.stroke();
    },
    image(ctx, op) {
        ctx.drawImage(op.image, op.x, op.y, op.w, op.h);
    },
    svg(ctx, op, color) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(op.clip.x, op.clip.y, op.clip.w, op.clip.h);
        if (op.paths.length) ctx.clip();
        ctx.fillStyle = ctx.strokeStyle = color;
        for (const line of op.lines) {
            ctx.lineWidth = line.width;
            ctx.beginPath();
            ctx.moveTo(op.x + line.x1, op.y + line.y1);
            ctx.lineTo(op.x + line.x2, op.y + line.y2);
            ctx.stroke();
        }
        ctx.translate(op.tx, op.y);
        ctx.scale(op.scaleX, op.scaleY);
        for (const path of op.paths) ctx.fill(path);
        ctx.restore();
    }
};

/** Vertical range of the layout that can be seen on this canvas (null = unknown, draw everything). */
function visibleRange(ctx, matrix) {
    const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
    if (!ctx.canvas || !determinant) return null;
    const ys = [[0, 0], [ctx.canvas.width, 0], [0, ctx.canvas.height], [ctx.canvas.width, ctx.canvas.height]]
        .map(([x, y]) => (matrix.a * (y - matrix.f) - matrix.b * (x - matrix.e)) / determinant);
    return { top: Math.min(...ys) - 40, bottom: Math.max(...ys) + 40 };
}

/** Draw a layout at the origin of the current transform. */
export function paintMarkdown(ctx, layout, baseColor) {
    const matrix = ctx.getTransform?.();
    const scale = matrix ? Math.hypot(matrix.a, matrix.b) : 1;
    const range = matrix ? visibleRange(ctx, matrix) : null;
    const baseAlpha = ctx.globalAlpha;
    activeFont = '';
    ctx.save();
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.textRendering = 'geometricPrecision';
    for (const op of layout.ops) {
        if (range && (op.bottom < range.top || op.top > range.bottom)) continue;
        ctx.globalAlpha = baseAlpha * op.alpha;
        PAINTERS[op.kind](ctx, op, op.color || baseColor, scale);
    }
    ctx.restore();
}
