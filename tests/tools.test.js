import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../js/tools/ToolRegistry.js';

test('tool registry routes a gesture to the tool that claimed it', () => {
    const calls = [];
    const registry = new ToolRegistry();
    registry.register({ id: 'pen', pointerDown: () => { calls.push('pen:down'); return true; }, pointerMove: () => calls.push('pen:move'), pointerUp: () => calls.push('pen:up') });
    registry.register({ id: 'eraser', canStart: (app, e, current) => current === 'pen' && e.button === 5, pointerDown: () => { calls.push('eraser:down'); return true; }, pointerUp: () => calls.push('eraser:up') });
    assert.equal(registry.pointerDown({}, { button: 0 }, { x: 0, y: 0 }, 'pen'), true);
    registry.pointerMove({}, {}, {});
    registry.pointerUp({}, {}, {});
    assert.equal(registry.pointerDown({}, { button: 5 }, { x: 0, y: 0 }, 'pen'), true);
    assert.equal(registry.active.id, 'eraser');
    registry.pointerUp({}, {}, {});
    assert.deepEqual(calls, ['pen:down', 'pen:move', 'pen:up', 'eraser:down', 'eraser:up']);
    assert.equal(registry.pointerDown({}, { button: 0 }, {}, 'select'), false);
    assert.equal(registry.pointerMove({}, {}, {}), false);
});

test('tool registry cancel clears the active tool and rejects tools without ids', () => {
    let cancelled = 0;
    const registry = new ToolRegistry();
    registry.register({ id: 'x', pointerDown: () => true, cancel: () => cancelled++ });
    registry.pointerDown({}, {}, {}, 'x');
    assert.equal(registry.cancel({}), true);
    assert.equal(registry.active, null);
    assert.equal(cancelled, 1);
    assert.throws(() => registry.register({}));
});
