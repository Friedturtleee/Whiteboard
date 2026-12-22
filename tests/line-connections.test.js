import test from 'node:test';
import assert from 'node:assert/strict';
import { LineConnectionsModule, straightenLine } from '../js/app/LineConnections.js';
import { History } from '../js/core/History.js';
import { ShapeElement } from '../js/elements/ShapeElement.js';
import { GraphElement } from '../js/graph/GraphElement.js';

function board(...elements) {
    const app = Object.create(LineConnectionsModule.prototype);
    return Object.assign(app, { elements, camera: { zoom: 1 }, renderer: { markDirty() {} }, history: new History(app) });
}
const near = (a, b, message) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-6, message || `${JSON.stringify(a)} != ${JSON.stringify(b)}`);

test('Shift keeps a line on multiples of 15 degrees', () => {
    for (let degrees = 0; degrees < 360; degrees += 7) {
        const angle = degrees * Math.PI / 180;
        const end = straightenLine({ x: 5, y: -3 }, { x: 5 + 100 * Math.cos(angle), y: -3 + 100 * Math.sin(angle) });
        const result = Math.atan2(end.y + 3, end.x - 5) * 180 / Math.PI;
        assert.ok(Math.abs(result / 15 - Math.round(result / 15)) < 1e-9, `${degrees} -> ${result}`);
    }
});

test('a line drawn from a box to a graph node attaches to both and stops at the circle', () => {
    const box = new ShapeElement('rectangle', 0, 0, 100, 60), graph = new GraphElement();
    graph.x = 300; graph.y = 0;
    assert.ok(!graph.buildFromText('2 1\n1 2'));
    const node = graph.getConnectionPorts()[0];
    const line = new ShapeElement('arrow', 0, 0, 0, 0), app = board(box, graph, line);
    app._startLine(line, 103, 33);
    app._drawLineTo(line, node.x + 5, node.y - 4, false);
    assert.deepEqual(line.connections, {
        p1: { elementId: box.id, portId: 'right' }, p2: { elementId: graph.id, portId: node.id }
    });
    near(line.getEndpointWorld(0), { x: 100, y: 30 });
    const end = line.getEndpointWorld(1);
    assert.ok(Math.abs(Math.hypot(end.x - node.x, end.y - node.y) - graph.nodeRadius) < 1e-6);

    app._drawLineTo(line, 200, 200, false);
    assert.equal(line.connections.p2, null);
});

test('moved objects take their lines along; a line dragged off lets go until undo', () => {
    const a = new ShapeElement('rectangle', 0, 0, 100, 60), b = new ShapeElement('rectangle', 300, 0, 100, 60);
    const line = new ShapeElement('line', 100, 30, 200, 0), app = board(a, b, line);
    const attach = () => { line.connections = { p1: { elementId: a.id, portId: 'right' }, p2: { elementId: b.id, portId: 'left' } }; };
    attach();
    const drag = (dx, dy, ...elements) => {
        const moves = elements.map(el => ({ el, fromX: el.x, fromY: el.y, toX: el.x + dx, toY: el.y + dy }));
        for (const move of moves) { move.el.x = move.toX; move.el.y = move.toY; }
        app._pushMove(moves);
    };
    const ends = (p1, p2) => { near(line.getEndpointWorld(0), p1); near(line.getEndpointWorld(1), p2); };
    drag(10, 50, a);
    ends({ x: 110, y: 80 }, { x: 300, y: 30 });
    drag(5, 5, a, line);                                   // the end at b stays at b
    ends({ x: 115, y: 85 }, { x: 300, y: 30 });
    app.history.undo();
    ends({ x: 110, y: 80 }, { x: 300, y: 30 });
    drag(0, 70, line);
    assert.deepEqual(line.connections, { p1: null, p2: null });
    ends({ x: 110, y: 150 }, { x: 300, y: 100 });
    app.history.undo();
    assert.equal(line.connections.p1.elementId, a.id);
    ends({ x: 110, y: 80 }, { x: 300, y: 30 });
    app.history.redo();
    assert.deepEqual(line.connections, { p1: null, p2: null });
});

test('a line attached to the middle of an object ends at its outline, also when it is rotated or round', () => {
    const box = new ShapeElement('rectangle', 0, 0, 100, 60), circle = new ShapeElement('circle', 300, -20, 100, 100);
    const line = new ShapeElement('arrow', 0, 0, 0, 0), app = board(box, circle, line);
    app._startLine(line, 51, 31);
    app._drawLineTo(line, 351, 29, false);
    assert.deepEqual(line.connections, { p1: { elementId: box.id, portId: 'center' }, p2: { elementId: circle.id, portId: 'center' } });
    near(line.getEndpointWorld(0), { x: 100, y: 30 });
    near(line.getEndpointWorld(1), { x: 300, y: 30 });
    box.rotation = Math.PI / 2;                           // now 60 wide, still centred on (50, 30)
    app._updateConnectedLines([box.id]);
    near(line.getEndpointWorld(0), { x: 80, y: 30 });
    near(line.getEndpointWorld(1), { x: 300, y: 30 });
    circle.x = 0; circle.y = -20;                         // on top of each other: nothing sensible to clip
    app._updateConnectedLines([circle.id]);
    assert.ok([0, 1].every(index => Number.isFinite(line.getEndpointWorld(index).x)));
});
