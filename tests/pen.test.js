import test from 'node:test';
import assert from 'node:assert/strict';
import { PenElement } from '../js/elements/PenElement.js';
import { validateWhiteboardElement } from '../js/core/WhiteboardElementValidation.js';

test('pen keeps stylus pressure through serialize / deserialize', () => {
    const pen = new PenElement();
    pen.addPoint(0, 0, 0.25);
    pen.addPoint(10, 5, 0.75);
    pen.addPoint(20, 0);                     // mouse sample: no pressure
    assert.equal(pen.hasPressure(), true);
    const data = pen.serialize();
    assert.deepEqual(data.points, [{ x: 0, y: 0, p: 0.25 }, { x: 10, y: 5, p: 0.75 }, { x: 20, y: 0 }]);
    const copy = new PenElement().deserialize(JSON.parse(JSON.stringify(data)));
    assert.deepEqual(copy.points, data.points);
    assert.deepEqual({ x: copy.x, y: copy.y, width: copy.width, height: copy.height },
        { x: 0, y: 0, width: 20, height: 5 });
});

test('pen ignores invalid pressure and mouse strokes have none', () => {
    const pen = new PenElement();
    pen.addPoint(0, 0, NaN);
    pen.addPoint(1, 1, 0);
    pen.addPoint(2, 2, 3);
    assert.deepEqual(pen.points.map(point => point.p), [undefined, undefined, 1]);
    const mouse = new PenElement();
    mouse.addPoint(0, 0);
    mouse.addPoint(5, 5);
    assert.equal(mouse.hasPressure(), false);
});

test('a single tap is a hittable dot', () => {
    const pen = new PenElement();
    pen.strokeWidth = 4;
    pen.addPoint(50, 50);
    assert.equal(pen.containsPoint(51, 50, { zoom: 1 }), true);
    assert.equal(pen.containsPoint(80, 50, { zoom: 1 }), false);
});

test('eraser sweep detects crossing strokes, including fast sweeps between samples', () => {
    const pen = new PenElement();
    pen.strokeWidth = 2;
    pen.addPoint(0, 0);
    pen.addPoint(100, 0);
    // The sweep jumps from far above to far below: both samples miss, the segment crosses.
    assert.equal(pen.hitsSweep(50, -200, 50, 200, 1), true);
    assert.equal(pen.hitsSweep(50, -200, 60, -150, 1), false);
    assert.equal(pen.hitsSweep(50, 7, 50, 7, 7), true);
    assert.equal(pen.hitsSweep(50, 9, 50, 9, 7), false);
});

test('eraser sweep honours rotation', () => {
    const pen = new PenElement();
    pen.addPoint(0, 0);
    pen.addPoint(100, 0);
    pen.rotation = Math.PI / 2;               // now vertical through (50, 0)
    assert.equal(pen.hitsSweep(50, -40, 50, -40, 2), true);
    assert.equal(pen.hitsSweep(10, 0, 10, 0, 2), false);
});

test('pen validation accepts pressure in 0..1 and rejects anything else', () => {
    const base = { id: 'p1', type: 'pen', x: 0, y: 0, width: 1, height: 1 };
    assert.doesNotThrow(() => validateWhiteboardElement({ ...base, points: [{ x: 0, y: 0, p: 0.5 }, { x: 1, y: 1 }] }));
    assert.throws(() => validateWhiteboardElement({ ...base, points: [{ x: 0, y: 0, p: 2 }] }));
    assert.throws(() => validateWhiteboardElement({ ...base, points: [{ x: 0, y: 0, p: 'hard' }] }));
});

test('pen serialization is compact and stable across devices', () => {
    const pen = new PenElement();
    pen.addPoint(10.123456789, 20.987654321, 0.123456);
    pen.addPoint(-3.000000001, 7.555555);
    const first = pen.serialize();
    assert.deepEqual(first.points, [{ x: 10.12, y: 20.99, p: 0.123 }, { x: -3, y: 7.56 }]);
    assert.deepEqual([first.x, first.y, first.width, first.height], [-3, 7.56, 13.12, 13.43]);
    const second = new PenElement().deserialize(JSON.parse(JSON.stringify(first))).serialize();
    assert.deepEqual(second, first);
});
