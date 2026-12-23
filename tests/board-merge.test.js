import test from 'node:test';
import assert from 'node:assert/strict';
import { isSameElement, mergeBoards } from '../js/core/BoardMerge.js';
import { History } from '../js/core/History.js';
import { LayerManager } from '../js/core/LayerManager.js';

const item = (id, x = 0, more = {}) => ({ id, type: 'rectangle', x, ...more });
/** 'a5 b0*': id and x of each entry, '*' marks the copy of a conflict. */
const shown = ({ entries }) => entries.map(({ from, data }) => `${data.id}${data.x}${from === 'copy' ? '*' : ''}`).join(' ');

test('changes of both tabs come together', () => {
    const base = [item('a'), item('b'), item('c'), item('d')];
    const mine = [item('a', 1), item('b'), item('d'), item('m')];                 // moved a, deleted c, added m
    const theirs = [item('a'), item('b', 2), item('c'), item('t')];              // moved b, deleted d, added t
    const merged = mergeBoards(base, mine, theirs);
    assert.equal(shown(merged), 'a1 b2 m0 t0');
    assert.equal(merged.conflicts, 0);
    assert.equal(merged.differs, true);
});

test('a tab without changes of its own takes over the other board exactly', () => {
    const base = [item('a'), item('b')], theirs = [item('b', 3), item('c')];
    const merged = mergeBoards(base, structuredClone(base), theirs);
    assert.equal(shown(merged), 'b3 c0');
    assert.equal(merged.differs, false);
});

test('an object changed in both tabs is kept twice', () => {
    const base = [item('a'), item('b')];
    const merged = mergeBoards(base, [item('a', 1), item('b')], [item('a', 2), item('b')]);
    assert.equal(shown(merged), 'a1 a2* b0');
    assert.equal(merged.conflicts, 1);
    const agreed = mergeBoards(base, [item('a', 5), item('b')], [item('a', 5), item('b')]);
    assert.deepEqual([shown(agreed), agreed.conflicts, agreed.differs], ['a5 b0', 0, false]);
});

test('an editor that is open without a change makes the merge wait only when the other tab changed that object', () => {
    const base = [item('a'), item('b')], busy = new Set(['a']);
    const waits = (mine, theirs) => mergeBoards(base, mine, theirs, { busy }).undecided;
    assert.equal(waits(structuredClone(base), [item('a', 2), item('b')]), true);
    assert.equal(waits(structuredClone(base), [item('b')]), true);
    assert.equal(waits(structuredClone(base), [item('a'), item('b', 2)]), false);
    assert.equal(waits([item('a', 1), item('b')], [item('a', 2), item('b')]), false);
});

test('a change is worth more than a deletion, on either side', () => {
    const base = [item('a'), item('b')];
    assert.equal(shown(mergeBoards(base, [item('a', 1)], [item('b', 2)])), 'a1 b2');
    assert.equal(shown(mergeBoards(base, [], [item('a'), item('b')])), '');
});

test('what loading a board adjusts by itself is no change', () => {
    const base = [item('a'), item('b')], ownBase = [item('a', 7), item('b')];
    const merged = mergeBoards(base, structuredClone(ownBase), [item('a', 2)], { ownBase });
    assert.deepEqual([shown(merged), merged.conflicts, merged.differs], ['a2', 0, false]);
    assert.equal(mergeBoards(base, structuredClone(ownBase), structuredClone(base), { ownBase }).differs, false);
    assert.equal(shown(mergeBoards([item('a', 1)], [item('a', 1 + 1e-9)], [item('a', 2)])), 'a2');
});

test('of a line only the ends that hang on nothing are compared', () => {
    const line = (width, p2 = null, rotation = 0) => ({ id: 'l', type: 'shape', x: 0, y: 0, width, height: 0, rotation, connections: { p1: { elementId: 'a', portId: 'top' }, p2 } });
    const attached = { elementId: 'b', portId: 'top' };
    assert.ok(isSameElement(line(100, attached), line(300, attached)));
    assert.ok(!isSameElement(line(100), line(300)));
    assert.ok(!isSameElement(line(100, attached), line(100)));
    assert.ok(isSameElement({ ...line(100), x: 50, y: 50 }, { ...line(200), x: 0, y: 0 }) === false);
    // Turned by 180°, the free end is on the left: growing to the right leaves it in place.
    assert.ok(isSameElement(line(100, null, Math.PI), line(140, null, Math.PI)));
});

test('the order follows the tab that changed it', () => {
    const base = [item('a'), item('b'), item('c')];
    const reversed = [item('c'), item('b'), item('a')];
    assert.equal(shown(mergeBoards(base, structuredClone(base), reversed)), 'c0 b0 a0');
    const mine = mergeBoards(base, reversed, [item('a'), item('b'), item('t'), item('c')]);
    assert.equal(shown(mine), 'c0 b0 t0 a0');
    assert.equal(mine.differs, true);
    assert.equal(mergeBoards(base, reversed, structuredClone(base)).differs, true);
});

test('what is no change: key order, stacking numbers and the rendered height of a note', () => {
    const note = (height, zIndex) => [{ id: 'n', type: 'markdown', text: 'x', height, zIndex }];
    const merged = mergeBoards(note(100, 1), note(130, 4), [{ zIndex: 1, text: 'y', type: 'markdown', id: 'n', height: 90 }]);
    assert.deepEqual([merged.entries[0].from, merged.conflicts], ['theirs', 0]);
});

test('without a common version everything is kept', () => {
    assert.equal(shown(mergeBoards([], [item('a', 1), item('b')], [item('a', 2), item('c')])), 'a1 a2* b0 c0');
});

test('undo never puts an object on the board twice after another tab brought it back', () => {
    const old = { id: 'a' }, app = { elements: [old], selectionManager: { selectedElements: [] }, renderer: { markDirty() {} } };
    app.layerManager = new LayerManager(app);
    app.history = new History(app);
    app.history.pushDelete(app, [old]);
    app.elements = [{ id: 'a' }];
    app.history.undo();
    assert.equal(app.elements.length, 1);

    const added = { id: 'n' };
    app.elements.push(added);
    app.history.pushAdd(app, added);
    app.history.undo();
    app.elements.push({ id: 'n' });
    app.history.redo();
    assert.deepEqual(app.elements.map(el => el.id), ['a', 'n']);
});

test('undoing a new stacking order keeps what another tab added or removed since', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(id => ({ id }));
    const app = { elements: [a, b, c], renderer: { markDirty() {} } };
    app.layerManager = new LayerManager(app);
    app.history = new History(app);
    app.layerManager.moveUp(a);
    app.elements = app.elements.filter(el => el !== c).concat(d);
    app.history.undo();
    assert.deepEqual(app.elements, [a, b, d]);
    app.history.redo();
    assert.deepEqual(app.elements, [b, a, d]);
});
