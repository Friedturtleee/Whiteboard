import test from 'node:test';
import assert from 'node:assert/strict';
import { renderElementsAsSvg } from '../js/core/BoardImage.js';
import { contrast, onPaper, parseColor } from '../js/core/PaperColors.js';
import { SvgContext } from '../js/core/SvgContext.js';
import { facesFor, parseUnicodeRange } from '../js/core/SvgFonts.js';
import { MatrixElement } from '../js/elements/MatrixElement.js';
import { PenElement } from '../js/elements/PenElement.js';
import { QueueElement } from '../js/elements/QueueElement.js';
import { ShapeElement } from '../js/elements/ShapeElement.js';
import { StackElement } from '../js/elements/StackElement.js';
import { GraphElement } from '../js/graph/GraphElement.js';
import { TreeElement } from '../js/tree/TreeElement.js';
import { PALETTE } from '../js/ui/palette.js';

/** Pictures of the board on white or transparent paper, and as SVG (js/core/BoardImage.js). */
const ruler = () => ({
    font: '10px sans-serif', textBaseline: 'alphabetic',
    measureText(text) { return { width: text.length * 6, fontBoundingBoxAscent: this.textBaseline === 'middle' ? 6 : 10, fontBoundingBoxDescent: 3 }; }
});
const svgOf = (elements, paper = 'white') => renderElementsAsSvg([elements].flat(), { paper, ruler: ruler() }).toText();
const textsOf = svg => [...svg.matchAll(/<text [^>]*fill="([^"]+)"[^>]*>([^<]*)</g)].map(([, color, text]) => [text, color]);
const matrix = (text, more = {}) => { const el = new MatrixElement(0, 0); el.setFromText(text); return Object.assign(el, more); };
const WHITE = [255, 255, 255];

test('an array on white has dark values and lines; dark looks like the board', () => {
    const el = matrix('3 2 4'), white = svgOf(el), dark = svgOf(el, 'dark'), clear = svgOf(el, 'transparent');
    assert.match(white, /<rect width="226" height="142" fill="#ffffff"\/>/);
    assert.deepEqual(textsOf(white), [['3', '#1e1e1e'], ['2', '#1e1e1e'], ['4', '#1e1e1e']]);
    assert.doesNotMatch(white, /e0e0e0/);
    assert.match(dark, /<rect width="226" height="142" fill="#1e1e1e"\/>/);
    assert.deepEqual(textsOf(dark).map(([, color]) => color), ['#e0e0e0', '#e0e0e0', '#e0e0e0']);
    assert.doesNotMatch(clear, / fill="#ffffff"/, 'nothing white behind the cells');
    assert.deepEqual(textsOf(clear), textsOf(white));
});

test('marks keep their colour and every text can be read on what is below it', () => {
    const el = matrix('1 2', { highlights: { '0,0': '#f2d35b' } }), svg = svgOf(el);
    assert.match(svg, /<rect [^>]*fill="#f2d35b"/);
    assert.deepEqual(textsOf(svg), [['1', '#1e1e1e'], ['2', '#1e1e1e']]);
    const tree = new TreeElement();
    tree.treeType = 'rb';
    tree.buildFromText('10 20 30 40', 'values');
    const nodes = svgOf(tree);
    assert.match(nodes, /fill="#1a1a1a"/, 'a black node stays black');
    for (const [text, color] of textsOf(nodes)) assert.equal(color, '#e0e0e0', text);
});

test('every colour of the palette is deep enough for white paper and stays the same colour', () => {
    for (const { hex, name } of PALETTE) {
        const svg = svgOf(Object.assign(new ShapeElement('rectangle', 0, 0), { width: 50, height: 50, color: hex }));
        const color = parseColor(/stroke="([^"]+)"/.exec(svg)[1]), before = parseColor(hex);
        assert.ok(contrast(color, WHITE) >= 3.4, `${name} ${color}`);
        const order = rgb => [0, 1, 2].sort((a, b) => rgb[b] - rgb[a])[0];
        if (Math.max(...before.slice(0, 3)) - Math.min(...before.slice(0, 3)) > 40) assert.equal(order(color), order(before), name);
    }
});

test('a pale pen is a highlighter and keeps its colour, and its stroke is a path', () => {
    const pen = opacity => {
        const el = new PenElement();
        Object.assign(el, { color: '#f2d35b', opacity, points: [{ x: 5, y: 5 }, { x: 40, y: 9 }, { x: 80, y: 5 }] });
        el._recalcBounds();
        return /<path d="(M[^"]+)" fill="([^"]+)"( fill-opacity="[^"]+")? transform="matrix\(1 0 0 1 40 40\)"/.exec(svgOf(el));
    };
    assert.deepEqual([pen(0.4)[2], pen(0.4)[3]], ['#f2d35b', ' fill-opacity="0.4"']);
    assert.notEqual(pen(1)[2], '#f2d35b');
    assert.match(pen(1)[1], /Q.*Z$/);
});

test('every kind of object can be drawn, and the selection is neither drawn nor lost', () => {
    const stack = new StackElement(0, 0), queue = new QueueElement(0, 100), graph = new GraphElement(), el = matrix('1 2');
    stack.setFromText('1 2'); queue.setFromText('3 4');
    graph.buildFromText('3 3\n1 2 5\n2 3 6\n3 3 7');
    el.selectedCells = new Set(['0,0']);
    const svg = svgOf([stack, queue, graph, el, new ShapeElement('arrow', 0, 0), new ShapeElement('circle', 0, 0)]);
    assert.doesNotMatch(svg, /NaN|undefined|Infinity|56b3e6/);
    assert.deepEqual([...el.selectedCells], ['0,0']);
    assert.equal(svg.match(/<g>/g).length, 6);
});

test('text is escaped, placed on its baseline and turned with its object', () => {
    const ctx = new SvgContext(100, 100, ruler()), signs = new SvgContext(100, 100, ruler());
    signs.fillText('<&>"', 0, 0);
    assert.match(signs.toSVG(), />&lt;&amp;&gt;&quot;<\/text>/);
    ctx.font = 'italic 600 12px "My Font", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('a\u0000b', 10, 20);
    ctx.rotate(Math.PI / 2);
    ctx.fillText('c', 1, 2, 3);
    const [first, second] = ctx.toSVG().match(/<text.*/g);
    assert.equal(first, '<text x="10" y="24" fill="#000000" font-family="&quot;My Font&quot;, sans-serif" font-size="12" font-weight="600" font-style="italic" text-anchor="middle">ab</text>');
    assert.match(second, /textLength="3" lengthAdjust="spacingAndGlyphs" transform="matrix\(0 1 -1 0 0 0\)"/);
    assert.deepEqual([...ctx.texts.values()].map(characters => [...characters].filter(c => c > ' ').join('')), ['abc']);
});

test('arcs, rounded and turned rectangles', () => {
    const path = draw => { const ctx = new SvgContext(100, 100, ruler()); ctx.beginPath(); draw(ctx); ctx.fill(); return /d="([^"]*)"/.exec(ctx.toSVG())?.[1]; };
    assert.equal(path(c => c.arc(10, 10, 5, 0, Math.PI * 2)), 'M15 10A5 5 0 0 1 5 10A5 5 0 0 1 15 10Z');
    assert.equal(path(c => c.arc(10, 10, 5, 0, Math.PI / 2)), 'M15 10A5 5 0 0 1 10 15');
    assert.equal(path(c => c.arc(10, 10, 5, 0, Math.PI / 2, true)), 'M15 10A5 5 0 1 0 10 15');
    assert.equal(path(c => { c.moveTo(0, 0); c.arc(10, 10, 5, 0, Math.PI); }), 'M0 0L15 10A5 5 0 0 1 5 10');
    assert.equal(path(c => c.roundRect(0, 0, 20, 10, 2)), 'M2 0L18 0A2 2 0 0 1 20 2L20 8A2 2 0 0 1 18 10L2 10A2 2 0 0 1 0 8L0 2A2 2 0 0 1 2 0Z');
    const turned = new SvgContext(100, 100, ruler());
    turned.rotate(Math.PI / 2); turned.fillRect(0, 0, 10, 5);
    assert.match(turned.toSVG(), /<path d="M0 0L0 10L-5 10L-5 0Z" fill="#000000"\/>/);
});

test('what an object sets is what it reads back, whatever the paper shows', () => {
    const svg = new SvgContext(100, 100, ruler()), ctx = onPaper(svg);
    ctx.fillStyle = '#e0e0e0';
    ctx.save();
    ctx.fillStyle = '#f2d35b';
    ctx.fillRect(0, 0, 50, 50);
    ctx.restore();
    assert.equal(ctx.fillStyle, '#e0e0e0');
    ctx.fillText('on the mark', 20, 20);
    assert.match(svg.toSVG(), /<text [^>]*fill="#1e1e1e"/);
    assert.deepEqual([parseColor('hsl(0, 100%, 50%)'), parseColor('rgba(1, 2, 3, 0.5)'), parseColor('#abc'), parseColor('nonsense')],
        [[255, 0, 0, 1], [1, 2, 3, 0.5], [170, 187, 204, 1], null]);
});

test('only the fonts that show a character go into the file, and no Chinese ones', () => {
    assert.deepEqual(parseUnicodeRange('U+30-39, U+4??'), [[0x30, 0x39], [0x400, 0x4ff]]);
    const face = (family, weight, range, style = 'normal') => ({ family, weight, range, style });
    const faces = [face('A', '400 700', 'U+0-FF'), face('A', '400 700', 'U+4E00-9FFF'), face('B', '400', 'U+370-3FF'), face('B', '700', 'U+370-3FF'), face('C', '400', '')];
    const used = new Map([['700 12px "A", B, sans-serif', new Set('x數π')]]);
    assert.deepEqual(facesFor(used, faces), [faces[0], faces[3]]);
    assert.deepEqual(facesFor(new Map([['12px Consolas, monospace', new Set('1')]]), faces), []);
});
