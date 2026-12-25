/**
 * Where to put a new box so that it does not land on top of what is already there: the free position closest to
 * `box`, preferring ones inside `view`. Rectangles are { x, y, w, h }. Returns the offset { dx, dy } to move it by.
 */
/**
 * Set objects { x, y, width, height } out in reading order, in rows that together have about the shape of a screen.
 * The first one stays where it is.
 */
export function layInRows(items, gap = 60) {
    const area = items.reduce((sum, { width, height }) => sum + (width + gap) * (height + gap), 0);
    const limit = Math.max(Math.sqrt(area * 2.4), ...items.map(({ width }) => width));
    const { x: left, y: top } = items[0];
    let x = left, y = top, rowHeight = 0;
    for (const item of items) {
        if (x > left && x + item.width > left + limit) {
            x = left;
            y += rowHeight + gap;
            rowHeight = 0;
        }
        Object.assign(item, { x, y });
        x += item.width + gap;
        rowHeight = Math.max(rowHeight, item.height);
    }
}

const MAX_OBSTACLES = 60;   // positions tried grow with the square of this

export function freeSpot(box, obstacles, view, gap = 30) {
    const centre = rect => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
    const from = centre(box);
    const near = obstacles.filter(rect => [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite))
        .map(rect => ({ rect, distance: Math.hypot(centre(rect).x - from.x, centre(rect).y - from.y) }))
        .sort((a, b) => a.distance - b.distance).slice(0, MAX_OBSTACLES).map(item => item.rect);
    const blocked = (x, y) => near.some(rect => x < rect.x + rect.w + gap && x + box.w > rect.x - gap &&
        y < rect.y + rect.h + gap && y + box.h > rect.y - gap);
    if (!blocked(box.x, box.y)) return { dx: 0, dy: 0 };
    const xs = [box.x], ys = [box.y];
    for (const rect of near) {
        xs.push(rect.x + rect.w + gap, rect.x - gap - box.w);
        ys.push(rect.y + rect.h + gap, rect.y - gap - box.h);
    }
    const outside = (x, y) => !view || x < view.x || y < view.y ||
        x + box.w > view.x + view.w || y + box.h > view.y + view.h;
    let best = null;
    for (const x of xs) {
        for (const y of ys) {
            const cost = Math.hypot(x - box.x, y - box.y) + (outside(x, y) ? 1e9 : 0);
            if ((!best || cost < best.cost) && !blocked(x, y)) best = { x, y, cost };
        }
    }
    return best ? { dx: best.x - box.x, dy: best.y - box.y } : { dx: 0, dy: 0 };
}
