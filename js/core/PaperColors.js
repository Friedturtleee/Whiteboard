/**
 * The board is dark, a document is not. `onPaper(ctx)` stands in for a drawing context while objects are drawn for a
 * white or transparent picture and changes only the colours: light lines and text become dark, dark backgrounds
 * white, pale lines deeper, and the colour of a mark stays. Text is readable on whatever was filled below it.
 * The objects draw as always and know nothing of it. Works on a canvas as on js/core/SvgContext.js.
 */
const WHITE = [255, 255, 255], BOARD = 30, INK = 224;      // #1e1e1e and #e0e0e0, the two ends of the board's greys
const MIN_CONTRAST = 3.5;
const KEPT_FILLS = new Set(['#1a1a1a']);                   // the black nodes of a red-black tree are meant to be black
const SQUARE = 128;                                        // pixels
const MARKER_ALPHA = 0.5;                                  // a pen as pale as this is a highlighter

const clamp = value => Math.max(0, Math.min(255, Math.round(value)));

/** '#rgb', '#rrggbb(aa)', 'rgb(…)', 'hsl(…)' or 'color(srgb …)' as [r, g, b, alpha]; null for anything else. */
export function parseColor(text) {
    const value = String(text ?? '').trim().toLowerCase();
    if (value === 'transparent') return [0, 0, 0, 0];
    let match = /^#([\da-f]{3,8})$/.exec(value);
    if (match) {
        const hex = match[1].length < 5 ? [...match[1]].map(digit => digit + digit).join('') : match[1];
        if (hex.length !== 6 && hex.length !== 8) return null;
        const [r, g, b, a = 255] = hex.match(/../g).map(pair => parseInt(pair, 16));
        return [r, g, b, a / 255];
    }
    match = /^(rgba?|hsla?|color)\(\s*(srgb\s)?([^)]*)\)$/.exec(value);
    if (!match) return null;
    const parts = match[3].split(/[\s,/]+/).filter(Boolean);
    const [x, y, z, alpha = 1] = parts.map(part => part.endsWith('%') ? parseFloat(part) / 100 : parseFloat(part));
    if (![x, y, z, alpha].every(Number.isFinite)) return null;
    if (match[1].startsWith('hsl')) return [...fromHsl(x, y, z), alpha];
    if (match[1] === 'color') return match[2] ? [clamp(x * 255), clamp(y * 255), clamp(z * 255), alpha] : null;
    return [clamp(x), clamp(y), clamp(z), alpha];
}

export const toHex = ([r, g, b]) => `#${[r, g, b].map(value => clamp(value).toString(16).padStart(2, '0')).join('')}`;
const toText = ([r, g, b, alpha = 1]) => alpha >= 1 ? toHex([r, g, b]) : `rgba(${r}, ${g}, ${b}, ${alpha})`;

function fromHsl(h, s, l) {
    const reach = s * Math.min(l, 1 - l);
    return [0, 8, 4].map(offset => {
        const k = (offset + h / 30) % 12;
        return clamp(255 * (l - reach * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    });
}

function toHsl([r, g, b]) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), range = max - min, l = (max + min) / 510;
    if (!range) return [0, 0, l];
    const h = max === r ? (g - b) / range : max === g ? 2 + (b - r) / range : 4 + (r - g) / range;
    return [(h * 60 + 360) % 360, range / 255 / (1 - Math.abs(2 * l - 1)), l];
}

const isGrey = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b) < 36;
const isDark = ([r, g, b]) => r * 0.299 + g * 0.587 + b * 0.114 < 90;
const luminance = rgb => rgb.slice(0, 3).map(value => value / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
export function contrast(a, b) {
    const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return (high + 0.05) / (low + 0.05);
}
const blend = (over, under, alpha) => under.map((value, index) => over[index] * alpha + value * (1 - alpha));
const inverted = ([r, g, b, alpha]) => [...[r, g, b].map(value => clamp(255 - (value - BOARD) * 225 / (INK - BOARD))), alpha];

/** A line or text on `below`: greys swap light and dark, colours keep their hue and get as deep as they need to be. */
function inkOn(color, below) {
    const alpha = color[3];
    if (isGrey(color)) {
        const swapped = isDark(color) ? color : inverted(color);
        if (contrast(swapped, below) >= MIN_CONTRAST) return swapped;
        return contrast(color, below) > contrast(swapped, below) ? color : swapped;
    }
    const [h, s, start] = toHsl(color), step = luminance(below) > 0.18 ? -0.02 : 0.02;
    let best = color;
    for (let l = start; l > 0.1 && l < 0.95 && contrast(best, below) < MIN_CONTRAST; l += step) best = [...fromHsl(h, s, l), alpha];
    return best;
}

export function onPaper(ctx, { transparent = false } = {}) {
    let state = { fill: '#000000', stroke: '#000000' };
    const states = [], areas = [];       // what was filled, in pixels, the topmost last; here only the large ones
    const squares = new Map();           // 'column,row' of the picture → the areas there: a matrix may have 10,000 cells
    const inks = new Map();              // colour and what is below it → what it becomes
    let parts = [];                      // of the current path: { points, isArea }

    const part = (isArea, ...points) => { parts.push({ points, isArea }); };
    const extend = (...points) => { if (parts.length) parts.at(-1).points.push(...points); else part(false, ...points); };
    const corners = (x, y, w, h) => [[x, y], [x + w, y], [x, y + h], [x + w, y + h]];
    const toPixels = ([x, y], { a, b, c, d, e, f }) => [a * x + c * y + e, b * x + d * y + f];
    const boxOf = points => {
        const matrix = ctx.getTransform(), placed = points.map(point => toPixels(point, matrix));
        const xs = placed.map(([x]) => x), ys = placed.map(([, y]) => y);
        return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
    };
    const squareOf = value => Math.floor(value / SQUARE);
    const areaWith = (box, margin = 0) => {
        const isAround = area => box.left >= area.left + margin && box.right <= area.right - margin &&
            box.top >= area.top + margin && box.bottom <= area.bottom - margin;
        const near = squares.get(`${squareOf(box.left)},${squareOf(box.top)}`)?.findLast(isAround), large = areas.findLast(isAround);
        return near && large ? (near.order > large.order ? near : large) : near ?? large;
    };
    let order = 0;
    const addArea = area => {
        area.order = order++;
        const [left, right, top, bottom] = [area.left, area.right, area.top, area.bottom].map(squareOf);
        if ((right - left + 1) * (bottom - top + 1) > 16) { areas.push(area); return; }
        for (let column = left; column <= right; column++) for (let row = top; row <= bottom; row++) {
            const key = `${column},${row}`;
            if (squares.has(key)) squares.get(key).push(area); else squares.set(key, [area]);
        }
    };
    const point = (x, y) => boxOf([[x, y]]);

    const inkColor = (raw, below = WHITE) => {
        const key = `${raw}|${below}`;
        if (!inks.has(key)) {
            const color = parseColor(raw);
            inks.set(key, color?.[3] ? toText(inkOn(color, below)) : raw);
        }
        return inks.get(key);
    };
    const areaColor = raw => {
        const color = parseColor(raw);
        if (!color?.[3] || KEPT_FILLS.has(raw) || !isGrey(color)) return raw;
        if (!isDark(color)) return toText(inverted(color));
        // A see-through background only darkens the grid of the board; an opaque one hides what is below it.
        return transparent && color[3] < 0.9 ? 'transparent' : toText([...WHITE, color[3]]);
    };
    const remember = (points, text) => {
        const color = parseColor(text), alpha = (color?.[3] ?? 0) * ctx.globalAlpha;
        if (!alpha) return;
        const box = boxOf(points), x = (box.left + box.right) / 2, y = (box.top + box.bottom) / 2;
        const below = areaWith({ left: x, right: x, top: y, bottom: y })?.color ?? WHITE;
        addArea({ ...box, color: blend(color, below, alpha) });
    };
    const belowText = (x, y) => {
        const size = parseFloat(/([\d.]+)px/.exec(ctx.font)?.[1]) || 12;
        const inside = { left: 0.3, start: 0.3, right: -0.3, end: -0.3 }[ctx.textAlign] ?? 0;
        const middle = { top: 0.4, hanging: 0.4, middle: 0 }[ctx.textBaseline] ?? -0.3;
        return areaWith(point(x + inside * size, y + middle * size))?.color;
    };

    const own = {
        save() { states.push({ ...state }); ctx.save(); },
        restore() { state = states.pop() ?? state; ctx.restore(); },
        beginPath() { parts = []; ctx.beginPath(); },
        moveTo(x, y) { part(false, [x, y]); ctx.moveTo(x, y); },
        lineTo(x, y) { extend([x, y]); ctx.lineTo(x, y); },
        quadraticCurveTo(...at) { extend([at[0], at[1]], [at[2], at[3]]); ctx.quadraticCurveTo(...at); },
        bezierCurveTo(...at) { extend([at[0], at[1]], [at[2], at[3]], [at[4], at[5]]); ctx.bezierCurveTo(...at); },
        arc(x, y, r, ...rest) { extend(...corners(x - r, y - r, 2 * r, 2 * r)); ctx.arc(x, y, r, ...rest); },
        ellipse(x, y, rx, ry, ...rest) { part(true, ...corners(x - rx, y - ry, 2 * rx, 2 * ry)); ctx.ellipse(x, y, rx, ry, ...rest); },
        rect(x, y, w, h) { part(true, ...corners(x, y, w, h)); ctx.rect(x, y, w, h); },
        roundRect(x, y, w, h, radius) { part(true, ...corners(x, y, w, h)); ctx.roundRect(x, y, w, h, radius); },
        fill(...args) {
            const isPath = args[0] && typeof args[0] === 'object';
            // Arrowheads and strokes of the pen are filled in the colour of their line.
            const isInk = isPath || (state.fill === state.stroke && !parts.some(({ isArea }) => isArea));
            const isMarker = isPath && ctx.globalAlpha <= MARKER_ALPHA;
            const color = isMarker && !isGrey(parseColor(state.fill) ?? WHITE) ? state.fill : isInk ? inkColor(state.fill) : areaColor(state.fill);
            ctx.fillStyle = color;
            ctx.fill(...args);
            if (!isPath && !isInk) for (const { points } of parts) remember(points, color);
        },
        fillRect(x, y, w, h) {
            const color = ctx.fillStyle = areaColor(state.fill);
            ctx.fillRect(x, y, w, h);
            remember(corners(x, y, w, h), color);
        },
        stroke(...args) {
            const only = parts.length === 1 && !args.length ? areaWith(boxOf(parts[0].points), 1) : null;
            ctx.strokeStyle = inkColor(state.stroke, only?.color);
            ctx.stroke(...args);
        },
        strokeRect(...at) { ctx.strokeStyle = inkColor(state.stroke); ctx.strokeRect(...at); },
        fillText(text, x, y, ...rest) { ctx.fillStyle = inkColor(state.fill, belowText(x, y)); ctx.fillText(text, x, y, ...rest); },
        strokeText(text, x, y, ...rest) {
            const color = parseColor(state.stroke);              // a dark outline keeps lines away from the text
            ctx.strokeStyle = color && isGrey(color) && isDark(color) ? toText([...WHITE, color[3]]) : inkColor(state.stroke, belowText(x, y));
            ctx.strokeText(text, x, y, ...rest);
        }
    };
    const bound = new Map();
    return new Proxy(ctx, {
        get(target, key) {
            if (key === 'fillStyle') return state.fill;
            if (key === 'strokeStyle') return state.stroke;
            const value = target[key];
            if (typeof value !== 'function') return value;
            if (Object.hasOwn(own, key)) return own[key];
            if (!bound.has(key)) bound.set(key, value.bind(target));
            return bound.get(key);
        },
        set(target, key, value) {
            if (key === 'fillStyle') state.fill = value;
            else if (key === 'strokeStyle') state.stroke = value;
            else target[key] = value;
            return true;
        }
    });
}
