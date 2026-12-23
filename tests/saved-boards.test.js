// Whatever the app lets the user make must be readable again after a reload.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Camera } from '../js/canvas/Camera.js';
import { AutosaveStore } from '../js/core/AutosaveStore.js';
import { Serializer } from '../js/core/Serializer.js';
import { Transform } from '../js/core/Transform.js';
import { validateWhiteboardElement } from '../js/core/WhiteboardElementValidation.js';
import { MatrixElement } from '../js/elements/MatrixElement.js';
import { StackElement } from '../js/elements/StackElement.js';
import { QueueElement } from '../js/elements/QueueElement.js';
import { PenElement } from '../js/elements/PenElement.js';
import { ShapeElement } from '../js/elements/ShapeElement.js';
import { TextElement } from '../js/elements/TextElement.js';
import { MarkdownElement } from '../js/elements/MarkdownElement.js';
import { TreeElement } from '../js/tree/TreeElement.js';
import { GraphElement } from '../js/graph/GraphElement.js';

const rect = (id, more = {}) => ({ type: 'rectangle', id, x: 0, y: 0, width: 10, height: 10, ...more });
const emptyApp = () => ({ elements: [], camera: { x: 4, y: 5, zoom: 2 }, selectionManager: { clear() {} }, renderer: { markDirty() {} } });
const load = (data, options) => {
    const app = emptyApp(), leftOut = Serializer.loadJSONData(app, data, options);
    return { app, leftOut };
};

test('a stroke or line without width stays valid when it is resized in proportion', () => {
    const upright = () => {
        const pen = new PenElement();
        pen.points = [{ x: 100, y: 100 }, { x: 100, y: 200 }, { x: 100, y: 330 }];
        Object.assign(pen, { x: 100, y: 100, width: 0, height: 230 });
        return pen;
    };
    const flat = () => Object.assign(new ShapeElement('rectangle', 100, 100, 230, 0), {});
    const thin = () => Object.assign(new ShapeElement('rectangle', 100, 100, 0.5, 230), {});
    for (const make of [upright, flat, thin]) for (let handle = 0; handle < 8; handle++) for (const [dx, dy] of [[30, 40], [-30, -40], [4000, 0]]) {
        const element = make(), transform = new Transform({ renderer: { markDirty() {} } });
        transform.startResize(0, 0, handle, element);
        transform.update(dx, dy, true);
        assert.doesNotThrow(() => validateWhiteboardElement(element.serialize()), `${element.type}, handle ${handle}, ${dx}/${dy}`);
        assert.ok(element.width <= 5000 && element.height <= 20000, 'and does not explode');
    }
    const pen = upright(), transform = new Transform({ renderer: { markDirty() {} } });
    transform.startResize(100, 330, 2, pen);
    transform.update(100, 560, true);
    assert.deepEqual([pen.width, pen.height], [0, 460]);
});

test('resizing stops at the largest size that can be stored', () => {
    const box = new ShapeElement('rectangle', 0, 0, 100, 100), transform = new Transform({ renderer: { markDirty() {} } });
    transform.startResize(100, 100, 2, box);
    transform.update(5000, 5000);
    transform.update(20_000_000, 5000);
    assert.deepEqual([box.width, box.height], [5000, 5000]);
    const structure = type => { const element = new type(0, 0); element.buildFromText('3\n1 2\n1 3'); return element; };
    const cells = type => { const element = new type(0, 0); element.setFromText('1 2 3'); return element; };
    const text = Object.assign(new TextElement(0, 0), { text: 'abc', width: 60, height: 30, _baseWidth: 60, _baseHeight: 30 });
    const elements = [cells(MatrixElement), cells(StackElement), cells(QueueElement), structure(TreeElement), structure(GraphElement), text, new MarkdownElement(0, 0)];
    for (const element of elements) for (const size of [2_000, 60_000, 9_000_000]) {
        transform.startResize(element.width, element.height, 2, element);
        transform.update(size, size);
        transform.finish();
        assert.doesNotThrow(() => validateWhiteboardElement(element.serialize()), `${element.type} at ${size}`);
    }
});

test('the camera cannot be moved to where a board could not be loaded again', () => {
    const camera = new Camera();
    for (let step = 0; step < 200; step++) camera.zoomByFactor(0.8, 1500, 800);
    assert.equal(camera.zoom, camera.minZoom);
    for (let step = 0; step < 500; step++) camera.pan(3000, -3000);
    const { app } = load({ elements: [], camera: { x: camera.x, y: camera.y, zoom: camera.zoom } });
    assert.deepEqual(app.camera, { x: camera.x, y: camera.y, zoom: camera.zoom });
    assert.ok(7680 / camera.minZoom <= 10_000_000, 'one drag across an 8K screen fits in an object');
});

test('a view from a version that zoomed out further does not keep the board from opening', () => {
    const { app } = load({ elements: [rect('a')], camera: { x: 1, y: 2, zoom: 0.00002 } });
    assert.equal(app.elements.length, 1);
    assert.deepEqual(app.camera, { x: 4, y: 5, zoom: 2 });
});

test('a board of this app opens without the parts that cannot be read', () => {
    const elements = [rect('a'), null, rect('b', { x: null }), { type: 'hologram', id: 'h' }, rect('a', { x: 7 }), rect('c')];
    const { app, leftOut } = load({ elements, camera: { x: -149_999_640, y: 0, zoom: 1 } }, { saved: true });
    assert.deepEqual(app.elements.map(el => el.id), ['a', 'c']);
    assert.equal(app.elements[0].x, 0, 'the first of two objects with one id stays');
    assert.equal(leftOut, 4);
    assert.deepEqual(app.camera, { x: 4, y: 5, zoom: 2 });
    assert.throws(() => load({ elements: [rect('b', { x: null })] }, { saved: true }), 'nothing readable at all is a damaged board');
    assert.throws(() => load({ elements }), 'an import stays strict');
});

test('a board of this app may hold more objects than an import', () => {
    const elements = Array.from({ length: 10_001 }, (_, index) => rect(`r${index}`));
    assert.equal(load({ elements }, { saved: true }).app.elements.length, 10_001);
    assert.throws(() => load({ elements }), /10,000/);
});

test('loading reports the stored text and what was left out, and backs the same text up only once', () => {
    const data = new Map([['k', '{"elements":[]}']]);
    const storage = {
        get length() { return data.size; }, key: index => [...data.keys()][index] ?? null,
        getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key)
    };
    let time = 1;
    const store = new AutosaveStore({ getStorage: () => storage, now: () => time++ });
    assert.deepEqual(store.load('k', () => 2), { status: 'ok', raw: '{"elements":[]}', leftOut: 2 });
    const first = store.backupCorrupt('k', 'damaged');
    assert.equal(store.backupCorrupt('k', 'damaged'), first);
    assert.notEqual(store.backupCorrupt('k', 'damaged again'), first);
    assert.equal(store.listBackups('k').length, 2);
});
