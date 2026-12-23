/**
 * The colour palette, in one place: preset colours, colour parsing and the recent custom colours.
 *
 * Elements store their colour as a plain hex string (`element.color`), never as an index or a CSS
 * variable. Changing PALETTE therefore only changes what is offered next: boards drawn with the older,
 * muted presets keep their colours, and such a colour shows up as the current custom colour.
 */
export const DEFAULT_COLOR = '#e0e0e0';

/** White and grey first, then hues that stay apart from each other on the #1e1e1e canvas. */
export const PALETTE = Object.freeze([
    { hex: DEFAULT_COLOR, name: '白色' },
    { hex: '#8f969e', name: '灰色' },
    { hex: '#f06a6a', name: '紅色' },
    { hex: '#f29a4a', name: '橙色' },
    { hex: '#f2d35b', name: '黃色' },
    { hex: '#69c46d', name: '綠色' },
    { hex: '#3fc1b4', name: '青色' },
    { hex: '#58a6f5', name: '藍色' },
    { hex: '#a485f2', name: '紫色' },
    { hex: '#ee82c3', name: '粉紅色' }
]);

/** Colours for marking nodes and edges of a graph. */
export const MARK_COLORS = Object.freeze(PALETTE.filter(({ name }) => ['紅色', '橙色', '黃色', '綠色', '藍色', '紫色'].includes(name)));

const RECENT_KEY = 'wb_recent_colors';
export const MAX_RECENT_COLORS = 4;

/** '#abc', 'ABCDEF', ' #AbCdEf ' -> '#rrggbb' in lower case, or null when it is not a hex colour. */
export function normalizeHex(value) {
    if (typeof value !== 'string') return null;
    const digits = value.trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(digits)) return `#${digits.toLowerCase()}`;
    if (/^[0-9a-f]{3}$/i.test(digits)) return `#${[...digits].map(c => c + c).join('').toLowerCase()}`;
    return null;
}

export const isPresetColor = hex => PALETTE.some(color => color.hex === hex);

/** Even reading the property throws while the browser blocks site data. */
const browserStorage = () => { try { return globalThis.localStorage; } catch { return null; } };

export function readRecentColors(storage = browserStorage()) {
    try {
        const saved = JSON.parse(storage.getItem(RECENT_KEY) || '[]');
        if (!Array.isArray(saved)) return [];
        return [...new Set(saved.map(normalizeHex))]
            .filter(hex => hex && !isPresetColor(hex)).slice(0, MAX_RECENT_COLORS);
    } catch { return []; }
}

/** Remember a custom colour (newest first). Presets are never listed twice. */
export function rememberColor(value, storage = browserStorage()) {
    const hex = normalizeHex(value);
    const recent = readRecentColors(storage);
    if (!hex || isPresetColor(hex) || recent[0] === hex) return recent;
    const next = [hex, ...recent.filter(color => color !== hex)].slice(0, MAX_RECENT_COLORS);
    try { storage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* private mode */ }
    return next;
}

export function hexToHsv(value) {
    const hex = normalizeHex(value) || DEFAULT_COLOR;
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    let h = 0;
    if (d) {
        if (max === r) h = ((g - b) / d + 6) % 6;
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
    }
    return { h: h * 60, s: max ? d / max : 0, v: max };
}

export function hsvToHex({ h, s, v }) {
    const channel = n => {
        const k = (n + h / 60) % 6;
        return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, '0');
    };
    return `#${channel(5)}${channel(3)}${channel(1)}`;
}

/** Dark or light mark that stays readable on `hex`. */
export function contrastColor(value) {
    const hex = normalizeHex(value) || DEFAULT_COLOR;
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    return r * 0.299 + g * 0.587 + b * 0.114 > 128 ? '#1e1e1e' : '#ffffff';
}
