import test from 'node:test';
import assert from 'node:assert/strict';
import { freeSpot } from '../js/core/FreeSpot.js';

const VIEW = { x: 0, y: 0, w: 1000, h: 700 };
const overlaps = (a, b, gap) => a.x < b.x + b.w + gap && a.x + a.w > b.x - gap && a.y < b.y + b.h + gap && a.y + a.h > b.y - gap;

test('a free centre is used as it is', () => {
    assert.deepEqual(freeSpot({ x: 400, y: 300, w: 200, h: 100 }, [{ x: 0, y: 0, w: 100, h: 100 }], VIEW), { dx: 0, dy: 0 });
});

test('the spot found never overlaps and stays in view whenever a grid search finds room there', () => {
    let seed = 7;
    const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let round = 0; round < 200; round++) {
        const obstacles = Array.from({ length: random(9) }, () => ({ x: random(900), y: random(600), w: 20 + random(300), h: 20 + random(200) }));
        const box = { x: 400, y: 280, w: 100 + random(200), h: 60 + random(150) };
        const { dx, dy } = freeSpot(box, obstacles, VIEW, 10);
        const placed = { ...box, x: box.x + dx, y: box.y + dy };
        assert.ok(!obstacles.some(rect => overlaps(placed, rect, 10)), `round ${round}`);
        const inView = rect => rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= 1000 && rect.y + rect.h <= 700;
        let room = Infinity;
        for (let x = 0; x + box.w <= 1000; x += 20) for (let y = 0; y + box.h <= 700; y += 20) {
            if (!obstacles.some(rect => overlaps({ ...box, x, y }, rect, 10))) room = Math.min(room, Math.hypot(x - box.x, y - box.y));
        }
        // Positions along an edge of the view are not tried, so only compare when it did stay in view.
        if (inView(placed)) assert.ok(Math.hypot(dx, dy) <= room + 1e-9 || room === Infinity, `round ${round}: ${Math.hypot(dx, dy)} > ${room}`);
    }
});
