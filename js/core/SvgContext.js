/**
 * The part of a 2D drawing context that the objects of the board use, written down as SVG: lines, shapes and text stay
 * what they are, so the picture is sharp at any size and can be edited. Used by js/core/BoardImage.js.
 */
import { parseColor, toHex } from './PaperColors.js';

const round = value => Math.round(value * 100) / 100 || 0;
const IDENTITY = [1, 0, 0, 1, 0, 0];
const multiply = ([a, b, c, d, e, f], [g, h, i, j, k, l]) =>
    [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
// Characters that XML does not allow, even escaped.
const escape = text => String(text).replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/[&<>"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character]);
const attributes = values => Object.entries(values).filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([name, value]) => ` ${name}="${escape(value)}"`).join('');

/** Records a path; `svgPath` is its "d". Takes the matrix that applies while it is traced. */
class SvgPath {
    constructor(matrix = () => IDENTITY) { this._matrix = matrix; this._parts = []; this._at = null; }
    get svgPath() { return this._parts.join(''); }
    _place(x, y) { const [a, b, c, d, e, f] = this._matrix(); return [round(a * x + c * y + e), round(b * x + d * y + f)]; }
    _add(letter, ...points) {
        const placed = points.map(([x, y]) => this._place(x, y));
        this._at = placed.at(-1) ?? this._at;
        this._parts.push(letter + placed.map(point => point.join(' ')).join(' '));
    }
    moveTo(x, y) { this._add('M', [x, y]); }
    lineTo(x, y) { this._add(this._at ? 'L' : 'M', [x, y]); }
    quadraticCurveTo(cx, cy, x, y) { if (!this._at) this.moveTo(cx, cy); this._add('Q', [cx, cy], [x, y]); }
    bezierCurveTo(ax, ay, bx, by, x, y) { if (!this._at) this.moveTo(ax, ay); this._add('C', [ax, ay], [bx, by], [x, y]); }
    closePath() { if (this._at) this._parts.push('Z'); }
    rect(x, y, w, h) { this.moveTo(x, y); this.lineTo(x + w, y); this.lineTo(x + w, y + h); this.lineTo(x, y + h); this.closePath(); }
    roundRect(x, y, w, h, radii = 0) {
        const r = Math.max(0, Math.min(Array.isArray(radii) ? radii[0] ?? 0 : radii, Math.abs(w) / 2, Math.abs(h) / 2));
        if (!r) { this.rect(x, y, w, h); return; }
        this.moveTo(x + r, y);
        for (const [lineX, lineY, cornerX, cornerY] of [[x + w - r, y, x + w, y + r], [x + w, y + h - r, x + w - r, y + h],
            [x + r, y + h, x, y + h - r], [x, y + r, x + r, y]]) {
            this.lineTo(lineX, lineY);
            this._arcTo(r, r, 0, 0, 1, cornerX, cornerY);
        }
        this.closePath();
    }
    arc(x, y, r, from, to, reverse = false) { this.ellipse(x, y, r, r, 0, from, to, reverse); }
    ellipse(x, y, rx, ry, turn, from, to, reverse = false) {
        const at = angle => {
            const px = Math.cos(angle) * rx, py = Math.sin(angle) * ry;
            return [x + px * Math.cos(turn) - py * Math.sin(turn), y + px * Math.sin(turn) + py * Math.cos(turn)];
        };
        const full = Math.PI * 2, sweep = reverse ? 0 : 1;
        let angle = to - from;
        const isFull = Math.abs(angle) >= full - 1e-9 && (angle > 0) !== reverse;
        if (!isFull) angle = reverse ? -(((-angle % full) + full) % full) : ((angle % full) + full) % full;
        const start = this._place(...at(from));
        if (!this._at || Math.hypot(start[0] - this._at[0], start[1] - this._at[1]) > 0.02) this._add(this._at ? 'L' : 'M', at(from));
        if (isFull) {                        // an arc that ends where it begins draws nothing
            this._arcTo(rx, ry, turn, 0, sweep, ...at(from + Math.PI));
            this._arcTo(rx, ry, turn, 0, sweep, ...at(from));
            this.closePath();
        } else if (angle) this._arcTo(rx, ry, turn, Math.abs(angle) > Math.PI ? 1 : 0, sweep, ...at(from + angle));
    }
    /** The board only turns arcs and scales them evenly, so an arc stays an arc. */
    _arcTo(rx, ry, turn, large, sweep, x, y) {
        const [a, b, c, d] = this._matrix(), scale = Math.sqrt(Math.abs(a * d - b * c));
        const degrees = rx === ry ? 0 : (turn + Math.atan2(b, a)) * 180 / Math.PI;
        this._at = this._place(x, y);
        this._parts.push(`A${round(rx * scale)} ${round(ry * scale)} ${round(degrees)} ${large} ${sweep} ${this._at.join(' ')}`);
    }
}

const START = {
    matrix: IDENTITY, clip: null, dash: [], fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
    globalAlpha: 1, font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic', filter: 'none'
};

export class SvgContext {
    /** `ruler`: a real 2D context, which knows how wide text is. */
    constructor(width, height, ruler) {
        this.canvas = { width, height };                     // objects skip what would lie outside
        this._ruler = ruler;
        this._state = { ...START };
        this._states = [];
        this._body = [];
        this._defs = [];
        this._baselines = new Map();
        this.texts = new Map();                              // font → characters, for js/core/SvgFonts.js
        this.beginPath();
    }

    // ── State ────────────────────────────────────────────
    save() { this._states.push({ ...this._state }); }
    restore() { this._state = this._states.pop() ?? this._state; }
    translate(x, y) { this._turn([1, 0, 0, 1, x, y]); }
    scale(x, y) { this._turn([x, 0, 0, y, 0, 0]); }
    rotate(angle) { const c = Math.cos(angle), s = Math.sin(angle); this._turn([c, s, -s, c, 0, 0]); }
    _turn(matrix) { this._state.matrix = multiply(this._state.matrix, matrix); }
    getTransform() { const [a, b, c, d, e, f] = this._state.matrix; return { a, b, c, d, e, f }; }
    setLineDash(dash) { this._state.dash = [...dash]; }
    getLineDash() { return [...this._state.dash]; }
    measureText(text) { this._useFont(); return this._ruler.measureText(text); }
    _useFont(baseline = 'alphabetic') {
        if (this._ruler.font !== this._state.font) this._ruler.font = this._state.font;
        this._ruler.textBaseline = baseline;
    }
    get font() { return this._state.font; }
    /** As a canvas: what it cannot read is ignored, and reading it back gives one spelling. */
    set font(value) { this._ruler.font = value; this._state.font = this._ruler.font; }

    // ── Paths ────────────────────────────────────────────
    createPath() { return new SvgPath(); }
    beginPath() { this._path = new SvgPath(() => this._state.matrix); }
    fill(path) { this._draw(typeof path === 'object' ? path : null, this._fill()); }
    stroke(path) { this._draw(path, this._stroke(path ? 1 : this._scale())); }
    fillRect(x, y, w, h) { this._rect(x, y, w, h, this._fill()); }
    strokeRect(x, y, w, h) { this._rect(x, y, w, h, this._stroke(this._scale())); }
    clip() {
        const id = `clip${this._defs.length + 1}`;
        this._defs.push(`<clipPath id="${id}"${this._clip()}><path d="${this._path.svgPath}"/></clipPath>`);
        this._state.clip = id;
    }
    _scale() { const [a, b, c, d] = this._state.matrix; return Math.sqrt(Math.abs(a * d - b * c)); }
    _clip() { return this._state.clip ? ` clip-path="url(#${this._state.clip})"` : ''; }
    _transform() { const { matrix } = this._state; return matrix.every((value, index) => value === IDENTITY[index]) ? '' : `matrix(${matrix.map(value => Math.round(value * 1e5) / 1e5).join(' ')})`; }
    _push(tag, values, content) {
        const item = `<${tag}${attributes(values)}${content === undefined ? '/>' : `>${content}</${tag}>`}`;
        // Around it: on the item itself, its transform would move the clip as well.
        this._body.push(this._state.clip ? `<g${this._clip()}>${item}</g>` : item);
    }
    _draw(path, style) {
        const d = (path ?? this._path).svgPath;
        if (style && d) this._push('path', { d, ...style, transform: path ? this._transform() : '' });
    }
    _rect(x, y, w, h, style) {
        if (!style) return;
        const [a, b, c, d, e, f] = this._state.matrix;
        if (b || c || a < 0 || d < 0) {
            const path = new SvgPath(() => this._state.matrix);
            path.rect(x, y, w, h);
            this._push('path', { d: path.svgPath, ...style });
            return;
        }
        const [left, right] = [x, x + w].sort((p, q) => p - q), [top, bottom] = [y, y + h].sort((p, q) => p - q);
        this._push('rect', { x: round(a * left + e), y: round(d * top + f), width: round(a * (right - left)), height: round(d * (bottom - top)), ...style });
    }

    // ── Colours and lines ────────────────────────────────
    /** Word and others do not read rgba(), so the opacity is an attribute of its own. */
    _paint(name, text) {
        const color = parseColor(text), alpha = color ? color[3] * this._state.globalAlpha : this._state.globalAlpha;
        if (!(alpha > 0)) return null;
        return { [name]: color ? toHex(color) : text, [`${name}-opacity`]: alpha < 1 ? Math.round(alpha * 1000) / 1000 : undefined };
    }
    _fill() { return this._paint('fill', this._state.fillStyle); }
    _stroke(scale) {
        const paint = this._paint('stroke', this._state.strokeStyle), { lineWidth, lineCap, lineJoin, dash } = this._state;
        return paint && {
            fill: 'none', ...paint, 'stroke-width': round(lineWidth * scale),
            'stroke-linecap': lineCap === 'butt' ? undefined : lineCap, 'stroke-linejoin': lineJoin === 'miter' ? undefined : lineJoin,
            'stroke-dasharray': dash.map(length => round(length * scale)).join(' ')
        };
    }

    // ── Text and pictures ────────────────────────────────
    fillText(text, x, y, maxWidth) { this._text(text, x, y, maxWidth, this._fill()); }
    strokeText(text, x, y, maxWidth) { this._text(text, x, y, maxWidth, this._stroke(1)); }
    _text(text, x, y, maxWidth, style) {
        const value = String(text).replace(/[\t\n\r\f\v]/g, ' ');
        if (!style || !value.trim()) return;
        const { font, textAlign, matrix } = this._state;
        const [, before, size, family] = /^(.*?)([\d.]+)px(?:\s*\/\s*\S+)?\s+(.+)$/.exec(font) ?? [null, '', '10', 'sans-serif'];
        const weight = /\b(bold|[1-9]00)\b/.exec(before)?.[1], slant = /\b(italic|oblique)\b/.exec(before)?.[1];
        const isMoved = matrix.slice(0, 4).every((number, index) => number === IDENTITY[index]);
        const placeX = isMoved ? x + matrix[4] : x, placeY = (isMoved ? y + matrix[5] : y) + this._baseline();
        const width = maxWidth === undefined ? 0 : this.measureText(value).width;
        const characters = this.texts.get(font) ?? this.texts.set(font, new Set()).get(font);
        for (const character of value) characters.add(character);
        this._push('text', {
            x: round(placeX), y: round(placeY), ...style,
            'font-family': family, 'font-size': round(Number(size)), 'font-weight': weight === '400' ? undefined : weight, 'font-style': slant,
            'text-anchor': { center: 'middle', right: 'end', end: 'end' }[textAlign],
            textLength: width > maxWidth ? round(maxWidth) : undefined, lengthAdjust: width > maxWidth ? 'spacingAndGlyphs' : undefined,
            'xml:space': /^ | $| {2}/.test(value) ? 'preserve' : undefined, transform: isMoved ? '' : this._transform()
        }, escape(value));
    }
    /** How far the line that letters stand on is below y. Viewers do not agree on other baselines, so only that one is used. */
    _baseline() {
        const { font, textBaseline } = this._state;
        if (textBaseline === 'alphabetic') return 0;
        const key = `${textBaseline} ${font}`;
        if (!this._baselines.has(key)) {
            const ascent = baseline => { this._useFont(baseline); return this._ruler.measureText('x').fontBoundingBoxAscent; };
            const offset = ascent('alphabetic') - ascent(textBaseline), size = parseFloat(/([\d.]+)px/.exec(font)?.[1]) || 10;
            this._baselines.set(key, Number.isFinite(offset) ? offset : size * ({ middle: 0.35, top: 0.9, hanging: 0.8 }[textBaseline] ?? 0));
        }
        return this._baselines.get(key);
    }
    drawImage(image, x, y, w, h) {
        const source = imageSource(image), { globalAlpha, filter } = this._state;
        if (!source) return;
        this._push('image', {
            x: round(x), y: round(y), width: round(w), height: round(h), preserveAspectRatio: 'none', transform: this._transform(),
            opacity: globalAlpha < 1 ? globalAlpha : undefined, style: filter && filter !== 'none' ? `filter:${filter}` : undefined, 'xlink:href': source
        });
    }

    // ── Result ───────────────────────────────────────────
    beginGroup() { this._groupStart = this._body.length; }
    endGroup() {
        const drawn = this._body.splice(this._groupStart);
        if (drawn.length) this._body.push(`<g>\n${drawn.join('\n')}\n</g>`);
    }
    toSVG({ background = '', css = '' } = {}) {
        const { width, height } = this.canvas, size = `width="${round(width)}" height="${round(height)}"`;
        const defs = (css ? `<style>${css}</style>` : '') + this._defs.join('');
        return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${size} viewBox="0 0 ${round(width)} ${round(height)}" stroke-miterlimit="10">\n` +
            (defs ? `<defs>${defs}</defs>\n` : '') + (background ? `<rect ${size} fill="${background}"/>\n` : '') + `${this._body.join('\n')}\n</svg>\n`;
    }
}
for (const name of ['fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'globalAlpha', 'textAlign', 'textBaseline', 'filter']) {
    Object.defineProperty(SvgContext.prototype, name, { get() { return this._state[name]; }, set(value) { this._state[name] = value; } });
}

for (const name of ['moveTo', 'lineTo', 'quadraticCurveTo', 'bezierCurveTo', 'closePath', 'rect', 'roundRect', 'arc', 'ellipse']) {
    SvgContext.prototype[name] = function (...args) { this._path[name](...args); };
}

/** A picture as a data: address, so the file needs nothing from outside. '' when the browser does not give it away. */
function imageSource(image) {
    if (image.svgText) return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(image.svgText)}`;
    if (image.src?.startsWith('data:')) return image.src;
    try {
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth || image.width;
        canvas.height = image.naturalHeight || image.height;
        canvas.getContext('2d').drawImage(image, 0, 0);
        return canvas.toDataURL('image/png');
    } catch { return ''; }
}
