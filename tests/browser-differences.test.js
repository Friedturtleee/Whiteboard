import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { ShapeElement } from '../js/elements/ShapeElement.js';
import { HitTest } from '../js/canvas/HitTest.js';

const files = dir => readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? (entry.name === 'vendor' ? [] : files(`${dir}/${entry.name}`))
        : entry.name.endsWith('.js') ? [`${dir}/${entry.name}`] : []);

test('no regular expression uses lookbehind (Safari before 16.4 rejects the whole file)', () => {
    const found = files('js').filter(file => /\(\?<[!=]/.test(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')));
    assert.deepEqual(found, []);
});

test('the outer half of an outline can be grabbed, at every zoom', () => {
    for (const type of ['rectangle', 'ellipse']) {
        const shape = new ShapeElement(type, 0, 0, 100, 60);
        shape.strokeWidth = 4;
        for (const zoom of [0.1, 1, 8]) {
            const near = 2 + 3 / zoom, far = 2 + 5 / zoom, hit = (x, y) => HitTest.hitTestAll([shape], x, y, { zoom }) === shape;
            assert.equal(hit(-near, 30) && hit(100 + near, 30) && hit(50, -near) && hit(50, 60 + near), true, `${type} ${zoom}`);
            assert.equal(hit(-far, 30) || hit(100 + far, 30) || hit(50, -far) || hit(50, 60 + far), false, `${type} ${zoom}`);
        }
    }
});

test('a thick outline is grabbed over its whole width when zoomed in', () => {
    const shape = new ShapeElement('rectangle', 0, 0, 100, 60);
    shape.strokeWidth = 40;
    assert.equal(HitTest.hitTestAll([shape], -19, 30, { zoom: 8 }), shape);
});
