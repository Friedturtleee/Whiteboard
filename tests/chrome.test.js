/** Toolbar shortcuts, colour palette, layer names / rows and the default language. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_COLOR, MAX_RECENT_COLORS, PALETTE, hexToHsv, hsvToHex, isPresetColor, normalizeHex, readRecentColors, rememberColor } from '../js/ui/palette.js';
import { LAYER_TYPES, LayerNumbers, buildLayerRows, customLayerName, layerName, strokeGroupName } from '../js/core/LayerNames.js';
import { LayerManager } from '../js/core/LayerManager.js';
import { validateWhiteboardElement } from '../js/core/WhiteboardElementValidation.js';
import { ShapeElement } from '../js/elements/ShapeElement.js';
import { toolForKey } from '../js/ui/Toolbar.js';
import { detectLocale } from '../js/ui/I18n.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const memory = (initial = {}) => {
    const data = new Map(Object.entries(initial));
    return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
};
let nextId = 0;
const el = (type, extra = {}) => ({ id: `e${nextId++}`, type, ...extra });

test('the language follows the browser until the user picks one', () => {
    assert.equal(detectLocale(null, ['zh-TW', 'en']), 'zh-TW');
    assert.equal(detectLocale(null, ['en-US', 'zh-Hant-HK']), 'zh-TW');
    assert.equal(detectLocale(null, ['zh']), 'zh-TW');
    assert.equal(detectLocale(null, ['en-US', 'ja']), 'en');
    assert.equal(detectLocale(null, [undefined]), 'en');
    assert.equal(detectLocale(null, undefined), 'en');
    assert.equal(detectLocale('en', ['zh-TW']), 'en');
    assert.equal(detectLocale('zh-TW', ['en-US']), 'zh-TW');
    assert.equal(detectLocale('fr', ['zh-TW']), 'zh-TW');
});

test('every tool keeps its key, and the toolbar holds nine buttons', () => {
    const keys = { v: 'select', h: 'pan', r: 'rectangle', c: 'circle', l: 'line', a: 'arrow', t: 'text', m: 'markdown', p: 'pen', e: 'eraser', 1: 'matrix', 2: 'stack', 3: 'queue', 4: 'graph', 5: 'graph' };
    for (const [key, tool] of Object.entries(keys)) assert.equal(toolForKey(key), tool, key);
    assert.equal(toolForKey('R', true), 'rectangle');
    assert.equal(toolForKey('1', true), undefined, 'Shift+1 is "fit all"');
    assert.equal(toolForKey('q'), undefined);
    const buttons = [...html.matchAll(/class="toolbar-btn[^"]*"[^>]*data-tool="(\w+)"/g)].map(match => match[1]);
    assert.deepEqual(buttons, ['select', 'pan', 'pen', 'eraser', 'rectangle', 'text', 'markdown', 'matrix', 'graph']);
    const items = [...html.matchAll(/class="flyout-item" data-tool="(\w+)"/g)].map(match => match[1]);
    assert.deepEqual(items, ['rectangle', 'circle', 'line', 'arrow', 'matrix', 'stack', 'queue']);
});

const lab = hex => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
    return { L: 116 * y - 16, a: 500 * (x - y), b: 200 * (y - z), Y: 0.2126 * r + 0.7152 * g + 0.0722 * b };
};

test('palette colours are distinct and readable on the canvas, starting with the default colour', () => {
    assert.equal(PALETTE[0].hex, DEFAULT_COLOR);
    assert.equal(new ShapeElement().color, DEFAULT_COLOR, 'a new object must match a marked swatch');
    const canvas = lab('#1e1e1e').Y;
    for (const [i, { hex }] of PALETTE.entries()) {
        assert.equal(normalizeHex(hex), hex);
        const color = lab(hex);
        assert.ok((color.Y + 0.05) / (canvas + 0.05) >= 4.5, `${hex} contrast`);
        for (const other of PALETTE.slice(0, i)) {
            const o = lab(other.hex);
            assert.ok(Math.hypot(color.L - o.L, color.a - o.a, color.b - o.b) > 25, `${hex} is too close to ${other.hex}`);
        }
    }
});

test('objects keep the colour they were saved with, whatever the palette offers', () => {
    const oldPresets = ['#b34d4d', '#b3734d', '#b39b4d', '#8a9e4d', '#4d8a4d', '#4d8a7a', '#4d8a9e', '#4d6eb3', '#4d4db3',
        '#6b4db3', '#8a4db3', '#b34d8a', '#8a6b4d', '#b0b0b0', '#e8e8e8'];
    for (const color of [...oldPresets, 'hsl(0, 40%, 50%)', '#ABC']) {
        const data = { ...new ShapeElement('rectangle', 0, 0, 10, 10).serialize(), color };
        assert.equal(validateWhiteboardElement(data), true);
        assert.equal(new ShapeElement().deserialize(data).serialize().color, color);
        assert.equal(isPresetColor(color), false);
    }
});

test('hex input, hue / saturation conversion and recent colours', () => {
    assert.equal(normalizeHex(' #AbC '), '#aabbcc');
    assert.equal(normalizeHex('12ab34'), '#12ab34');
    for (const bad of ['', '#12', '#xyzxyz', 'red', null, 7]) assert.equal(normalizeHex(bad), null);
    for (const hex of ['#000000', '#ffffff', '#f06a6a', '#3fc1b4', '#123456', '#ff00ff']) assert.equal(hsvToHex(hexToHsv(hex)), hex);

    const storage = memory();
    for (const hex of ['#111111', '#222222', PALETTE[2].hex, '#333333', '#444444', '#555555', '#333333']) rememberColor(hex, storage);
    assert.deepEqual(readRecentColors(storage), ['#333333', '#555555', '#444444', '#222222']);
    assert.equal(readRecentColors(storage).length, MAX_RECENT_COLORS);
    assert.deepEqual(readRecentColors(memory({ wb_recent_colors: '["javascript:1", 4, "#ABC"]' })), ['#aabbcc']);
    assert.deepEqual(readRecentColors(memory({ wb_recent_colors: '{broken' })), []);
});

test('layer numbers stay with their object when others are deleted, restored or added', () => {
    const numbers = new LayerNumbers();
    const [a, b, c] = [el('rectangle'), el('rectangle'), el('circle')];
    numbers.sync([a, b, c]);
    assert.deepEqual([a, b, c].map(item => layerName(item, numbers.of(item))), ['矩形 1', '矩形 2', '圓形 1']);
    numbers.sync([b, c]);
    const d = el('rectangle');
    numbers.sync([b, c, d]);
    assert.deepEqual([b, d].map(item => numbers.of(item)), [2, 3]);
    numbers.sync([{ ...a }, b, c, d]);
    assert.equal(numbers.of(a), 1, 'undo brings the old number back');
    const other = [el('rectangle'), el('rectangle')];
    numbers.sync(other);
    assert.deepEqual(other.map(item => numbers.of(item)), [1, 2], 'another board starts at 1');
    assert.equal(layerName(other[1], 2, 'en'), 'Rectangle 2');
});

test('layer names never show ids or hashes', () => {
    const id = '1f0c9a52-7a4e-4c2b-9d0e-1234567890ab';
    for (const label of [id, `rectangle #${id}`, `Rectangle #1f0c9a52`, `${id}.png`, 'd41d8cd98f00b204e9800998ecf8427e.jpg', 'image.png',
        'AF1QipN8x_Yz0123456789abcdefGHIJ.webp', 'SVG', 'Rectangle', '\u0000\ufffd', '', undefined, 20]) {
        assert.equal(customLayerName({ type: 'rectangle', label }), '', String(label));
        assert.equal(layerName({ type: 'image', label }, 3), '圖片 3');
    }
    assert.equal(customLayerName({ type: 'rectangle', label: ' 起點\n' }), '起點');
    assert.equal(customLayerName({ type: 'image', label: '題目圖 2.png' }), '題目圖 2.png');
    assert.equal(layerName({ type: 'something-new' }, 1), '物件 1');
    for (const type of Object.values(LAYER_TYPES)) assert.ok(type.name && type.en && type.icon);
});

test('text and Markdown layers are called by their first words', () => {
    assert.equal(layerName({ type: 'text', label: 'Text', text: '\n  二分搜尋  的邊界\n第二行' }, 1), '二分搜尋 的邊界');
    assert.equal(layerName({ type: 'markdown', label: 'Markdown', markdownText: '---\n## **題解** `O(n)`' }, 1), '題解 O(n)');
    assert.equal(layerName({ type: 'text', label: 'Text', text: '   ' }, 4), '文字 4');
    assert.equal(layerName({ type: 'text', label: '說明', text: 'abc' }, 1), '說明');
    assert.equal([...layerName({ type: 'text', text: '字'.repeat(80) }, 1)].length, 25);
});

test('neighbouring strokes share one row and keep it while more are written', () => {
    const strokes = Array.from({ length: 12 }, () => el('pen'));
    const rect = el('rectangle'), single = el('pen');
    const rows = buildLayerRows([...strokes, rect, single]);
    assert.deepEqual(rows.map(row => [row.group, row.els.length]), [[true, 12], [false, 1], [false, 1]]);
    assert.equal(strokeGroupName(12), '筆跡 ×12');
    assert.equal(strokeGroupName(12, 'en'), 'Strokes ×12');
    assert.equal(buildLayerRows([el('pen'), ...strokes, rect])[0].key, rows[0].key);
    const open = buildLayerRows([...strokes, rect], () => true);
    assert.equal(open.length, 14);
    assert.deepEqual([open[0].level, open[1].level, open[13].level], [1, 2, 1]);
    assert.equal(new Set(open.map(row => row.key)).size, open.length);
    assert.deepEqual(buildLayerRows([]), []);
});

test('layers move as a block, undo restores the order', () => {
    const elements = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, type: 'rectangle' }));
    const order = () => elements.map(item => item.id).join('');
    const stack = [];
    const manager = new LayerManager({ elements, renderer: { markDirty() {} }, history: { push: command => stack.push(command) } });
    const [a, b, c, d] = elements.slice();
    assert.equal(manager.placeInFrontOf([d, a], b), true);
    assert.equal(order(), 'badce', 'the block keeps its own order');
    assert.deepEqual(elements.map(item => item.zIndex), [0, 1, 2, 3, 4]);
    stack.at(-1).undo();
    assert.equal(order(), 'abcde');
    stack.at(-1).redo();
    assert.equal(order(), 'badce');
    assert.equal(manager.placeInFrontOf([c]), true);
    assert.equal(order(), 'cbade');
    assert.equal(manager.placeInFrontOf([c]), false);
    assert.equal(manager.placeInFrontOf([c], { id: 'gone' }), false);
    assert.equal(stack.length, 2, 'a move that changes nothing leaves no undo step');
});
