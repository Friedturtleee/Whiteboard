import test from 'node:test';
import assert from 'node:assert/strict';
import { Renderer } from '../js/canvas/Renderer.js';
import { Camera } from '../js/canvas/Camera.js';
import { History } from '../js/core/History.js';

/** A renderer on fake canvases: `drawn` counts element paintings, `blits` the bitmaps shown on screen. */
function setup(count = 400, pointsEach = 60) {
    const log = { drawn: 0, blits: 0 };
    const context = canvas => new Proxy({ canvas }, {
        get(target, name) {
            if (name === 'drawImage') return () => { if (canvas.isScreen) log.blits++; };
            if (name in target) return target[name];
            return () => {};
        },
        set(target, name, value) { target[name] = value; return true; }
    });
    const makeCanvas = isScreen => {
        const canvas = { isScreen, width: 800, height: 600, clientWidth: 800, clientHeight: 600 };
        canvas.context = context(canvas);
        canvas.getContext = () => canvas.context;
        return canvas;
    };
    const frames = [];
    globalThis.requestAnimationFrame = run => frames.push(run);
    globalThis.document = { createElement: () => makeCanvas(false) };
    const elements = Array.from({ length: count }, (_, index) => ({
        id: String(index), type: 'pen', points: { length: pointsEach }, x: index % 20 * 10, y: index, width: 5, height: 5,
        getBounds() { return { x: this.x, y: this.y, w: 5, h: 5 }; }, draw() { log.drawn++; }
    }));
    const app = {
        elements, settings: { showGrid: false }, selectionManager: { selectedElements: [] }, transform: { mode: null, guides: [] }
    };
    const camera = new Camera(), screen = makeCanvas(true);
    const renderer = new Renderer(screen, screen.context, camera, null, app);
    renderer._running = true;
    const frame = () => {
        const before = { ...log };
        const run = frames.shift();
        if (!run) return null;
        run();
        return { drawn: log.drawn - before.drawn, blits: log.blits - before.blits };
    };
    renderer.markDirty();
    frame();
    return { renderer, camera, app, frame, frames, elements, log };
}

test('a small board is painted directly, also while panning', () => {
    const { renderer, camera, frame } = setup(20);
    camera.pan(10, 0);
    renderer.markDirty();
    assert.deepEqual(frame(), { drawn: 20, blits: 0 });
    assert.equal(renderer._scene.front, null);
});

test('on a heavy board a moving view shows the prepared bitmap and repaints it a slice at a time', () => {
    const { renderer, camera, frame, frames, elements } = setup();
    renderer._scene.slice = 3000;
    camera.pan(10, 0);
    renderer.markDirty();
    assert.equal(frame().blits, 1, 'the first frame prepares the bitmap');
    camera.zoomTo(camera.zoom * 1.2, 400, 300);
    renderer.markDirty();
    let total = 0, steps = 0;
    while (frames.length && steps < 100) {
        const { drawn, blits } = frame();
        assert.ok(drawn < elements.length / 2, `${drawn} objects in one frame`);
        assert.equal(blits, 1);
        total += drawn;
        steps++;
        if (steps === 2) { camera.zoomTo(camera.zoom * 1.1, 400, 300); renderer.markDirty(); }
    }
    assert.ok(steps > 5 && total >= elements.length, 'a sharp painting of the final view was made');
    assert.equal(renderer._scene.isPreviewing, false);
    assert.equal(renderer._scene.front.view.zoom, camera.zoom);
    clearTimeout(renderer._scene._idleTimer);
});

test('a change while the view stands still is painted directly; one during a gesture is not lost', () => {
    const { renderer, camera, frame, frames, elements } = setup();
    renderer.markDirty();
    assert.deepEqual(frame(), { drawn: elements.length, blits: 0 });
    camera.pan(5, 5);
    renderer.markDirty();
    frame();
    renderer.markDirty();                       // the same view again: something else changed
    let last;
    for (let steps = 0; frames.length && steps < 200; steps++) last = frame();
    assert.deepEqual(last, { drawn: elements.length, blits: 0 }, 'ends with a direct painting');
    clearTimeout(renderer._scene._idleTimer);
});

test('on a heavy board a selection box or a new element does not repaint everything else', () => {
    const { renderer, app, frame, elements } = setup();
    app.selectionManager.rubberBand = { x: 0, y: 0, w: 5, h: 5 };
    renderer.markDirty();
    assert.deepEqual(frame(), { drawn: elements.length, blits: 1 }, 'once into the bitmap below the box');
    app.selectionManager.rubberBand.w = 50;
    renderer.markDirty();
    assert.deepEqual(frame(), { drawn: 0, blits: 1 });
    new History(Object.assign(app, { renderer })).push({});
    renderer.markDirty();
    assert.deepEqual(frame(), { drawn: elements.length, blits: 1 }, 'a change to the board meanwhile is shown');
    app.selectionManager.rubberBand = null;
    app._creatingElement = elements[7];
    renderer.markDirty();
    frame();
    renderer.markDirty();
    assert.deepEqual(frame(), { drawn: 1, blits: 1 });
    app._creatingElement = null;
    renderer.markDirty();
    assert.deepEqual(frame(), { drawn: elements.length, blits: 0 }, 'ends with a direct painting');
    clearTimeout(renderer._scene._idleTimer);
});
