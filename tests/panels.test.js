/** Property panel, layer names, colours, command palette and the texts of both languages. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { History } from '../js/core/History.js';
import { customLayerName, layerName } from '../js/core/LayerNames.js';
import { planMatrixPaste } from '../js/core/MatrixClipboard.js';
import { validateWhiteboardElement } from '../js/core/WhiteboardElementValidation.js';
import { ImageElement } from '../js/elements/ImageElement.js';
import { MatrixElement } from '../js/elements/MatrixElement.js';
import { PenElement } from '../js/elements/PenElement.js';
import { ShapeElement } from '../js/elements/ShapeElement.js';
import { StackElement } from '../js/elements/StackElement.js';
import { TextElement } from '../js/elements/TextElement.js';
import { CommandPalette } from '../js/ui/CommandPalette.js';
import { translateText } from '../js/ui/I18n.js';
import { keyboardHeight } from '../js/ui/Interface.js';
import { LayerPanel } from '../js/ui/LayerPanel.js';
import { PropertyEdit } from '../js/ui/PropertyEdit.js';
import { readRecentColors, rememberColor } from '../js/ui/palette.js';

const root = new URL('../', import.meta.url);

function board(...elements) {
    const ctx = { save() {}, restore() {}, measureText: text => ({ width: String(text).length * 8 }) };
    const app = { elements, renderer: { ctx, markDirty() {} }, _updateConnectedLines() {}, _refreshUI() {} };
    app.history = new History(app);
    return app;
}

const states = elements => JSON.stringify(elements.map(el => el.serialize()));
const size = el => [el.width, el.height];

/** Preview all `values`, commit, and check that undo and redo are exact. */
function change(elements, prop, ...values) {
    const app = board(...elements), before = states(elements);
    const edit = new PropertyEdit(app, elements, prop);
    for (const value of values) edit.preview(value);
    edit.commit();
    const after = states(elements);
    assert.equal(app.history.undoStack.length, before === after ? 0 : 1, `${prop} is one undo step`);
    app.history.undo();
    assert.equal(states(elements), before, `undo of ${prop}`);
    app.history.redo();
    assert.equal(states(elements), after, `redo of ${prop}`);
    return app;
}

function pen(...points) {
    const stroke = new PenElement();
    for (const [x, y] of points) stroke.addPoint(x, y);
    return stroke;
}

test('position and size of a stroke move its points', () => {
    const stroke = pen([10, 20], [30, 50], [60, 40]), points = () => stroke.points.map(({ x, y }) => [x, y]);
    const [x, width] = [stroke.x, stroke.width];
    change([stroke], 'x', x + 100);
    assert.deepEqual(points(), [[110, 20], [130, 50], [160, 40]]);
    change([stroke], 'width', width * 2);
    assert.equal(stroke.width, width * 2);
    assert.equal(points()[2][0] - points()[0][0], 100);
    const saved = new PenElement().deserialize(JSON.parse(JSON.stringify(stroke.serialize())));
    assert.deepEqual([saved.x, saved.y, ...size(saved)], [stroke.x, stroke.y, ...size(stroke)], 'the frame on screen is the saved one');
});

test('the typed side decides the size of cells, and a half-typed number leaves no trace', () => {
    const matrix = new MatrixElement(0, 0), stack = new StackElement(0, 0);
    stack.setFromText('1 2 3');
    change([matrix], 'width', 2, 26, 260);
    assert.deepEqual(size(matrix), [260, 260]);
    const [, height] = size(stack);
    change([stack], 'width', stack.width * 2);
    assert.ok(stack.height > height * 1.5, 'the height follows');
});

test('an image keeps its proportions', () => {
    const image = new ImageElement(0, 0);
    Object.assign(image, { width: 120, height: 80 });
    change([image], 'width', 240);
    assert.deepEqual(size(image), [240, 160]);
    change([image], 'height', 40);
    assert.deepEqual(size(image), [60, 40]);
});

test('only the objects given to an edit change, and each keeps its own old value', () => {
    const [first, second] = [new TextElement(0, 0), new TextElement(0, 100)];
    Object.assign(first, { text: 'one', fontSize: 16 });
    Object.assign(second, { text: 'another', fontSize: 40 });
    const app = change([first, second], 'fontSize', 20, 21);
    assert.deepEqual([first.fontSize, second.fontSize], [21, 21]);
    app.history.undo();
    assert.deepEqual([first.fontSize, second.fontSize], [16, 40]);
});

test('an edit that changes nothing, is cancelled or does not fit on the board adds no undo step', () => {
    const shape = new ShapeElement('rectangle', 0, 0, 100, 60), app = board(shape), before = states([shape]);
    const same = new PropertyEdit(app, [shape], 'width');
    same.preview(250);
    same.preview(100);
    same.commit();
    const cancelled = new PropertyEdit(app, [shape], 'color');
    cancelled.preview('#ff0000');
    cancelled.cancel();
    const outside = new PropertyEdit(app, [shape], 'x');
    assert.equal(outside.preview(100_000_000), false);
    outside.commit();
    assert.equal(states([shape]), before);
    assert.equal(app.history.undoStack.length, 0);
});

test('an object locked or deleted during an edit is left alone', () => {
    const [shape, other] = [new ShapeElement('rectangle', 0, 0, 100, 60), new ShapeElement('rectangle', 0, 0, 100, 60)];
    const app = board(shape, other), edit = new PropertyEdit(app, [shape, other], 'opacity');
    shape.locked = true;
    edit.preview(0.5);
    app.elements = [shape];
    edit.commit();
    assert.equal(shape.opacity, 1);
    assert.equal(app.history.undoStack.length, 0);
});

test('a typed layer name is kept, whatever it looks like', () => {
    const shape = new ShapeElement('rectangle', 0, 0, 100, 60), app = board(shape);
    const panel = Object.assign(Object.create(LayerPanel.prototype), { app, nameOf: el => layerName(el, 1) });
    for (const name of ['dijkstra_shortest_path_v2', 'stack', 'Rectangle', '9b2e0c11-1111-2222']) {
        panel.rename(shape, ` ${name} `);
        const data = JSON.parse(JSON.stringify(shape.serialize()));
        validateWhiteboardElement(data);
        assert.equal(customLayerName(new ShapeElement('rectangle').deserialize(data)), name);
        app.history.undo();
        assert.equal(customLayerName(shape), '', `undo of ${name}`);
    }
    panel.rename(shape, '');
    assert.equal(app.history.undoStack.length, 0, 'there was no name to remove');
    panel.rename(shape, 'image');
    panel.rename(shape, '');
    assert.equal(customLayerName(shape), '');
    assert.equal('labelIsCustom' in shape.serialize(), false);
    assert.throws(() => validateWhiteboardElement({ ...shape.serialize(), labelIsCustom: 'yes' }));
});

test('blocked browser storage does not stop the colours', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
    try {
        assert.deepEqual(readRecentColors(), []);
        assert.doesNotThrow(() => rememberColor('#123456'));
    } finally {
        if (original) Object.defineProperty(globalThis, 'localStorage', original);
        else delete globalThis.localStorage;
    }
});

test('the cloud command is offered only where its button is shown', () => {
    const originalDocument = globalThis.document, button = { hidden: false };
    globalThis.document = { getElementById: id => id === 'btn-cloud-boards' ? button : null };
    const palette = Object.assign(Object.create(CommandPalette.prototype), { app: { elements: [], localBoards: { list: () => [] } } });
    const icons = () => palette._commands().map(command => command.icon);
    try {
        assert.equal(icons().includes('cloud'), true);
        button.hidden = true;
        assert.equal(icons().includes('cloud'), false);
    } finally { globalThis.document = originalDocument; }
});

test('reasons inside a message are translated too', () => {
    const pairs = [
        ['匯入失敗：JSON 檔案格式錯誤，缺少物件清單。', 'Import failed: Invalid JSON file: item list is missing.'],
        ['匯入失敗：不支援的檔案類型：a.zip', 'Import failed: Unsupported file type: a.zip'],
        ['匯入失敗：樹的節點修改無效。', 'Import failed: Saved tree node overrides are invalid.'],
        ['第 3 行：權重必須是有限數值。', `Line 3: ${translateText('權重必須是有限數值。')}`],
        ['已還原 1 張白板，可從左上角切換。', 'Restored 1 board; switch at the top left.'],
        ['還差 2 條邊', '2 edges to go']
    ];
    for (const [traditional, english] of pairs) {
        assert.equal(translateText(traditional, 'en'), english);
        assert.equal(translateText(english, 'zh-TW'), traditional);
    }
    const matrix = new MatrixElement(0, 0);
    const { error } = planMatrixPaste(matrix, [[0, 0], [0, 1]], '1 2 3');
    assert.equal(translateText(error, 'en'), 'Paste one value or exactly 2 values.');
});

test('every message in the code exists in both languages', () => {
    // These bring both languages along.
    const bilingual = /graph\/(Grid)?Algorithms\.js$/;
    const files = readdirSync(new URL('js', root), { recursive: true }).map(file => file.replaceAll('\\', '/'))
        .filter(file => file.endsWith('.js') && !file.startsWith('vendor/') && !bilingual.test(file));
    const calls = /(?:Error\(|fail\(|_toast\(|confirm\(|renderStatus\(|error: |error \+?= |fillText\([^'`\n]*|return )(['`])((?:(?!\1)[^\\]|\\.)*\p{Script=Han}(?:(?!\1)[^\\]|\\.)*)\1/gu;
    const missing = [];
    for (const file of files) {
        const source = readFileSync(new URL(`js/${file}`, root), 'utf8')
            .replace(/failAt\(line, ([`'])/g, 'fail($1第 3 行：')
            .replace(/'\s*\+\s*'/g, '')                                 // 'a' + 'b'
            .replace(/'\s*\+\s*[^'`;\n]+?\s*\+\s*'/g, '3')              // 'a' + value + 'b'
            .replace(/\$\{[^{}]*\}/g, '3');
        for (const [, , text] of source.matchAll(calls)) for (const line of text.split('\\n').filter(part => /\p{Script=Han}/u.test(part))) {
            const english = translateText(line, 'en');
            // A message that ends in a reason: "匯入失敗：" + error.message
            const isPrefix = line.endsWith('：') && !/\p{Script=Han}/u.test(translateText(`${line}x`, 'en'));
            if (!isPrefix && (/\p{Script=Han}/u.test(english) || translateText(english, 'zh-TW') !== line)) missing.push(`${file}: ${line}`);
        }
    }
    assert.deepEqual(missing, []);
});

test('panels move up by the height of an on-screen keyboard, and by nothing else', () => {
    const height = (height, more = {}) => keyboardHeight({ scale: 1, offsetTop: 0, height, ...more }, 844);
    assert.equal(height(508), 336);
    assert.equal(height(508, { offsetTop: 100 }), 236);     // iOS moved the page up to the text field
    assert.equal(height(844), 0);
    assert.equal(height(422, { scale: 2 }), 0);             // zoomed in with two fingers
    assert.equal(keyboardHeight({ scale: 1, offsetTop: 0, height: 190 }, 390), 0);     // a phone on its side: no room for a panel
});

test('answers of the cloud service exist in Chinese', () => {
    const source = readFileSync(new URL('server/src/api.mjs', root), 'utf8') + readFileSync(new URL('server/src/auth.mjs', root), 'utf8');
    const answers = [...source.matchAll(/(?:[^.]\berror\(|message: |error: )(['`])([A-Z].*?)\1/g)].map(match => match[2].replace(/\$\{[^{}]*\}/g, '80'));
    assert.ok(answers.length > 20);
    assert.deepEqual(answers.filter(answer => translateText(answer, 'zh-TW') === answer), []);
});
