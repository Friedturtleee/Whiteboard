import test from 'node:test';
import assert from 'node:assert/strict';
import { unionBox, snapBox, snapEdges, edgeGuides, alignMoves, distributeMoves } from '../js/core/Snapping.js';
import { Transform } from '../js/core/Transform.js';
import { ShapeElement } from '../js/elements/ShapeElement.js';
import { PenElement } from '../js/elements/PenElement.js';
import { ArrangeModule } from '../js/app/Arrange.js';
import { History } from '../js/core/History.js';

const box = (x, y, w = 100, h = 60) => ({ x, y, w, h });
const near = (a, b) => Math.abs(a - b) < 1e-6;
let seed = 7;
const random = limit => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % limit; };

test('a dragged box snaps edges to edges and centres to centres, within the threshold only', () => {
    const target = box(0, 0);
    const left = snapBox(box(4, 300, 50, 50), [target], 6);
    assert.equal(left.dx, -4); assert.equal(left.dy, 0);
    assert.deepEqual(left.guides, [{ kind: 'line', axis: 'x', at: 0, from: 0, to: 350 }]);
    assert.equal(snapBox(box(28, 300, 50, 50), [target], 6).dx, -3, 'centre 53 → 50');
    assert.equal(snapBox(box(103, 300, 50, 50), [target], 6).dx, -3, 'left edge → right edge');
    assert.deepEqual(snapBox(box(107, 300, 50, 50), [target], 6), { dx: 0, dy: 0, guides: [] });
    assert.deepEqual(snapBox(box(5, 5), [], 6), { dx: 0, dy: 0, guides: [] });
});

test('boxes of the same size show their two edge lines, not a third one through the centre', () => {
    const { guides } = snapBox(box(2, 200), [box(0, 0)], 6);
    assert.deepEqual(guides.map(guide => guide.at), [0, 100]);
});

test('snapping matches a brute-force search over every pair of lines', () => {
    for (let round = 0; round < 400; round++) {
        const targets = Array.from({ length: 1 + random(6) }, () => box(random(600), random(600), 10 + random(90), 10 + random(90)));
        const moving = box(random(600), random(600), 10 + random(90), 10 + random(90));
        const { dx, dy, guides } = snapBox(moving, targets, 6);
        assert.ok(Math.abs(dx) <= 6 && Math.abs(dy) <= 6);
        const candidates = targets.flatMap(t => [t.x - moving.x, t.x + t.w - moving.x, t.x - moving.x - moving.w,
            t.x + t.w - moving.x - moving.w, t.x + t.w / 2 - moving.x - moving.w / 2]).filter(value => Math.abs(value) <= 6);
        const best = candidates.length ? Math.min(...candidates.map(Math.abs)) : Infinity;
        const gapShown = guides.some(guide => guide.kind === 'gap' && guide.axis === 'x');
        // Equal gaps may win, but only when they are at least as close.
        if (gapShown) assert.ok(Math.abs(dx) <= best + 1e-6);
        else assert.ok(best === Infinity ? dx === 0 : near(Math.abs(dx), best));
        for (const { kind, axis, at, from, to } of guides) {
            assert.ok(from <= to);
            if (kind !== 'line' || axis !== 'x') continue;
            const moved = { x: moving.x + dx, w: moving.w };
            assert.ok([moved.x, moved.x + moved.w, moved.x + moved.w / 2].some(value => near(value, at)));
            assert.ok(targets.some(t => [t.x, t.x + t.w, t.x + t.w / 2].some(value => near(value, at))));
        }
    }
});

test('equal gaps: between two neighbours, and continuing a row on either side', () => {
    const row = [box(0, 0), box(200, 7, 100, 80)];
    const next = snapBox(box(403, 12, 90, 30), row, 6);
    assert.equal(next.dx, -3);
    assert.deepEqual(next.guides.filter(guide => guide.kind === 'gap').map(({ from, to }) => [from, to]).sort((a, b) => a[0] - b[0]), [[100, 200], [300, 400]]);
    assert.equal(snapBox(box(-187, 12, 90, 30), row, 6).dx, -3, 'before the row');
    const between = snapBox(box(222, 12, 50, 30), [box(0, 0), box(400, 0)], 6);
    assert.equal(between.dx, 3, 'gap of 125 on both sides');
    assert.equal(snapBox(box(403, 500, 90, 30), row, 6).guides.some(guide => guide.kind === 'gap'), false, 'other rows do not count');
    const column = snapBox(box(8, 222, 30, 60), [box(0, 0), box(0, 110)], 6);
    assert.equal(column.dy, -2);
});

test('resizing snaps only the edges that move', () => {
    const targets = [box(300, 300)];
    const sides = { x: 'end', y: null };
    assert.deepEqual(snapEdges(box(3, 297, 294, 50), sides, targets, 6), { dx: 3, dy: 0 });
    assert.deepEqual(edgeGuides(box(3, 297, 297, 50), sides, targets), [{ kind: 'line', axis: 'x', at: 300, from: 297, to: 360 }]);
});

test('align and distribute keep the outer edges and do not change anything the second time', () => {
    for (let round = 0; round < 100; round++) {
        const boxes = Array.from({ length: 3 + random(5) }, (_, i) => box(i * 200 + random(100), random(500), 10 + random(90), 10 + random(90)));
        const all = unionBox(boxes);
        const move = moves => boxes.map((item, i) => ({ ...item, x: item.x + moves[i].dx, y: item.y + moves[i].dy }));
        const right = move(alignMoves(boxes, 'right'));
        assert.ok(right.every((item, i) => near(item.x + item.w, all.x + all.w) && item.y === boxes[i].y));
        assert.ok(move(alignMoves(boxes, 'middle')).every(item => near(item.y + item.h / 2, all.y + all.h / 2)));
        const spaced = move(distributeMoves(boxes, 'x')).sort((a, b) => a.x - b.x);
        const gaps = spaced.slice(1).map((item, i) => item.x - spaced[i].x - spaced[i].w);
        assert.ok(gaps.every(gap => near(gap, gaps[0])));
        assert.ok(near(unionBox(spaced).x, all.x) && near(unionBox(spaced).w, all.w));
        assert.ok(distributeMoves(spaced, 'x').every(({ dx, dy }) => near(dx, 0) && dy === 0));
    }
    assert.ok(distributeMoves([box(0, 0), box(300, 0)], 'x').every(({ dx }) => dx === 0));
});

function board(...elements) {
    const app = {
        elements, camera: { x: 0, y: 0, zoom: 1 }, canvas: { clientWidth: 1000, clientHeight: 800 },
        renderer: { markDirty() {} }, selectionManager: { selectedElements: [] }, updated: [],
        _updateConnectedLines(ids) { this.updated.push(ids); }, _refreshUI() {}
    };
    app.transform = new Transform(app);
    app.history = new History(app);
    for (const name of ['_arrangeable', '_arrangeSelection']) app[name] = ArrangeModule.prototype[name];
    return app;
}
const shape = (x, y, w = 100, h = 60, type = 'rectangle') => Object.assign(new ShapeElement(type, x, y), { width: w, height: h });

test('dragging: snapping is optional, independent of zoom, and always measured from the pointer', () => {
    const target = shape(0, 0), moving = shape(300, 300, 80, 40);
    const app = board(target, moving);
    app.selectionManager.selectedElements = [moving];
    app.transform.startDrag(0, 0);
    app.transform.update(-296, 0, false, true);
    assert.equal(moving.x, 0); assert.equal(app.transform.guides.length, 1);
    app.transform.update(-296, 0, false, false);
    assert.equal(moving.x, 4, 'Alt: exactly under the pointer'); assert.equal(app.transform.guides.length, 0);
    app.camera.zoom = 2;
    app.transform.update(-296, 0, false, true);
    assert.equal(moving.x, 4, '8 screen px away at 200%');
    app.transform.update(-298, 0, false, true);
    assert.equal(moving.x, 0);
    app.transform.cancel();
    assert.deepEqual([moving.x, moving.y, app.transform.guides.length], [300, 300, 0]);
});

test('dragging ignores hidden and off-screen objects, handwriting and lines attached to something', () => {
    const hidden = shape(0, 0), far = shape(0, 5000), pen = new PenElement(0, 0), line = shape(0, 0, 100, 100, 'line');
    hidden.hidden = true;
    Object.assign(pen, { x: 0, y: 0, width: 50, height: 50, points: [{ x: 0, y: 0 }, { x: 50, y: 50 }] });
    line.connections = { p1: { elementId: far.id, portId: 'center' }, p2: null };
    const moving = shape(300, 300, 80, 40);
    const app = board(hidden, far, pen, line, moving);
    app.selectionManager.selectedElements = [moving];
    app.transform.startDrag(0, 0);
    app.transform.update(-298, 0, false, true);
    assert.equal(moving.x, 2);
});

test('arranging is one undo step, skips locked objects and restores exact positions', () => {
    const a = shape(0.1, 0), b = shape(37.7, 200), locked = shape(500, 400), pen = new PenElement(0, 0);
    Object.assign(pen, { x: 60, y: 300, width: 10, height: 10, points: [{ x: 60, y: 300 }, { x: 70, y: 310 }] });
    locked.locked = true;
    const app = board(a, b, locked, pen);
    app.selectionManager.selectedElements = [a, b, locked, pen];
    assert.equal(app._arrangeSelection(boxes => alignMoves(boxes, 'left')), true);
    assert.deepEqual([a.x, b.x, locked.x].map(value => Math.round(value * 10) / 10), [0.1, 0.1, 500]);
    assert.ok(near(pen.getBounds().x, 0.1), 'pen strokes move with their points');
    assert.equal(app.history.undoStack.length, 1);
    app.history.undo();
    assert.deepEqual([a.x, b.x, pen.x, pen.points[1].x], [0.1, 37.7, 60, 70]);
    app.cloudBoards = { isReadOnly: true };
    assert.equal(app._arrangeSelection(boxes => alignMoves(boxes, 'left')), false);
});
