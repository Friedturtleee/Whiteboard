/**
 * Snapping — pure geometry of the alignment guides shown while dragging or resizing (Transform.js).
 *
 * Boxes are { x, y, w, h } in world units. A guide is either
 *   { kind: 'line', axis, at, from, to }   two or more boxes share the line x = at (axis 'x') or y = at, or
 *   { kind: 'gap',  axis, at, from, to }   an equal gap measured along the axis, drawn at the cross position `at`.
 */
const AXES = {
    x: { pos: 'x', size: 'w', cross: 'y', crossSize: 'h' },
    y: { pos: 'y', size: 'h', cross: 'x', crossSize: 'w' }
};

const start = (box, axis) => box[axis.pos];
const end = (box, axis) => box[axis.pos] + box[axis.size];
const middle = (box, axis) => box[axis.pos] + box[axis.size] / 2;
const crossStart = (box, axis) => box[axis.cross];
const crossEnd = (box, axis) => box[axis.cross] + box[axis.crossSize];
const inSameRow = (a, b, axis) => crossStart(a, axis) < crossEnd(b, axis) && crossStart(b, axis) < crossEnd(a, axis);
const same = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

/** Smallest box around all boxes, or null for none. */
export function unionBox(boxes) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const box of boxes) {
        minX = Math.min(minX, box.x); maxX = Math.max(maxX, box.x + box.w);
        minY = Math.min(minY, box.y); maxY = Math.max(maxY, box.y + box.h);
    }
    return minX === Infinity ? null : { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Smallest move that puts an edge on an edge, or a centre on a centre; null when all are too far. */
function alignOffset(box, targets, axis, threshold, sides) {
    let best = null;
    const consider = offset => {
        if (Math.abs(offset) <= threshold && (best === null || Math.abs(offset) < Math.abs(best))) best = offset;
    };
    const from = start(box, axis), to = end(box, axis), centre = middle(box, axis);
    for (const target of targets) {
        const targetFrom = start(target, axis), targetTo = end(target, axis);
        if (sides.start) { consider(targetFrom - from); consider(targetTo - from); }
        if (sides.end) { consider(targetFrom - to); consider(targetTo - to); }
        if (sides.centre) consider(middle(target, axis) - centre);
    }
    return best;
}

/** The nearest target before and after `box` in its row (column for the y axis), leaving out what overlaps it. */
function neighbours(box, targets, axis, slack = 0) {
    let before = null, after = null;
    for (const target of targets) {
        if (target === box) continue;
        if (end(target, axis) <= start(box, axis) + slack) {
            if ((!before || end(target, axis) > end(before, axis))) before = target;
        } else if (start(target, axis) >= end(box, axis) - slack) {
            if ((!after || start(target, axis) < start(after, axis))) after = target;
        }
    }
    return { before, after };
}

/** Positions of `box` with equal gaps: between two neighbours, or continuing the gap next to them. */
function equalGaps(box, targets, axis, slack) {
    const row = targets.filter(target => inSameRow(target, box, axis));
    const { before, after } = neighbours(box, row, axis, slack);
    const size = box[axis.size], found = [];
    if (before && after) {
        const gap = (start(after, axis) - end(before, axis) - size) / 2;
        if (gap > 0) found.push({ position: end(before, axis) + gap, gap, pairs: [[before, null], [null, after]] });
    }
    const previous = before && neighbours(before, row, axis).before;
    if (previous) {
        const gap = start(before, axis) - end(previous, axis);
        if (gap > 0) found.push({ position: end(before, axis) + gap, gap, pairs: [[previous, before], [before, null]] });
    }
    const next = after && neighbours(after, row, axis).after;
    if (next) {
        const gap = start(next, axis) - end(after, axis);
        if (gap > 0) found.push({ position: start(after, axis) - gap - size, gap, pairs: [[null, after], [after, next]] });
    }
    return found;
}

function lineGuides(box, targets, axis, sides) {
    const lines = new Map();
    const add = (at, target) => {
        const key = Math.round(at * 1e4);
        const line = lines.get(key) || { kind: 'line', axis: axis.pos, at, from: crossStart(box, axis), to: crossEnd(box, axis) };
        line.from = Math.min(line.from, crossStart(target, axis));
        line.to = Math.max(line.to, crossEnd(target, axis));
        lines.set(key, line);
    };
    const from = start(box, axis), to = end(box, axis), centre = middle(box, axis);
    const centred = [];
    for (const target of targets) {
        const targetFrom = start(target, axis), targetTo = end(target, axis);
        if (sides.start && (same(targetFrom, from) || same(targetTo, from))) add(from, target);
        if (sides.end && (same(targetFrom, to) || same(targetTo, to))) add(to, target);
        // Same size and same place: the two edge lines already say it.
        if (sides.centre && same(middle(target, axis), centre) && !same(targetFrom, from)) centred.push(target);
    }
    for (const target of centred) add(centre, target);
    return [...lines.values()];
}

function gapGuides(box, targets, axis) {
    const guides = new Map();
    for (const { position, pairs } of equalGaps(box, targets, axis, 0)) {
        if (!same(position, start(box, axis))) continue;
        for (const [a, b] of pairs) {
            const first = a || box, second = b || box;
            const from = end(first, axis), to = start(second, axis);
            const low = Math.max(crossStart(first, axis), crossStart(second, axis));
            const high = Math.min(crossEnd(first, axis), crossEnd(second, axis));
            const at = low < high ? (low + high) / 2 : box[axis.cross] + box[axis.crossSize] / 2;
            guides.set(`${from}|${to}`, { kind: 'gap', axis: axis.pos, at, from, to });
        }
    }
    return [...guides.values()];
}

const ALL_SIDES = { start: true, end: true, centre: true };

/**
 * Where a dragged box should go: { dx, dy, guides }, with |dx| and |dy| at most `threshold`. Lining up wins
 * over equal gaps unless the gap is closer.
 */
export function snapBox(box, targets, threshold) {
    const moved = { ...box };
    const aligned = {};
    for (const [name, axis] of Object.entries(AXES)) {
        aligned[name] = alignOffset(box, targets, axis, threshold, ALL_SIDES);
        moved[name] += aligned[name] ?? 0;
    }
    for (const [name, axis] of Object.entries(AXES)) {
        // Rows depend on where the box ends up across the axis, so gaps come after both alignments.
        const probe = { ...moved, [name]: box[name] };
        let best = aligned[name];
        for (const { position } of equalGaps(probe, targets, axis, threshold)) {
            const offset = position - box[name];
            if (Math.abs(offset) <= threshold && (best === null || Math.abs(offset) < Math.abs(best) - 1e-9)) best = offset;
        }
        moved[name] = box[name] + (best ?? 0);
    }
    const guides = Object.values(AXES).flatMap(axis =>
        [...lineGuides(moved, targets, axis, ALL_SIDES), ...gapGuides(moved, targets, axis)]);
    return { dx: moved.x - box.x, dy: moved.y - box.y, guides };
}

/**
 * Snap only the edges that a resize handle moves. `sides` is { x: 'start' | 'end' | null, y: … };
 * returns how much further those edges have to go.
 */
export function snapEdges(box, sides, targets, threshold) {
    const result = { dx: 0, dy: 0 };
    for (const [name, axis] of Object.entries(AXES)) {
        if (sides[name]) result[`d${name}`] = alignOffset(box, targets, axis, threshold, { [sides[name]]: true }) ?? 0;
    }
    return result;
}

/** The lines that the moved edges of a resized box share with other boxes. */
export function edgeGuides(box, sides, targets) {
    return Object.entries(AXES).flatMap(([name, axis]) =>
        sides[name] ? lineGuides(box, targets, axis, { [sides[name]]: true }) : []);
}

/** Moves that line up the boxes: 'left' | 'centre' | 'right' | 'top' | 'middle' | 'bottom'. */
export function alignMoves(boxes, mode) {
    const all = unionBox(boxes);
    return boxes.map(box => ({
        dx: { left: all.x - box.x, centre: all.x + all.w / 2 - (box.x + box.w / 2), right: all.x + all.w - (box.x + box.w) }[mode] ?? 0,
        dy: { top: all.y - box.y, middle: all.y + all.h / 2 - (box.y + box.h / 2), bottom: all.y + all.h - (box.y + box.h) }[mode] ?? 0
    }));
}

/** Moves that make the gaps along an axis equal; the outermost edges stay where they are. */
export function distributeMoves(boxes, axisName) {
    const axis = AXES[axisName];
    const moves = boxes.map(() => ({ dx: 0, dy: 0 }));
    if (boxes.length < 3) return moves;
    const all = unionBox(boxes);
    const order = boxes.map((_, index) => index)
        .sort((a, b) => middle(boxes[a], axis) - middle(boxes[b], axis) || a - b);
    const gap = (all[axis.size] - boxes.reduce((sum, box) => sum + box[axis.size], 0)) / (boxes.length - 1);
    let position = all[axis.pos];
    for (const index of order) {
        moves[index][`d${axisName}`] = position - start(boxes[index], axis);
        position += boxes[index][axis.size] + gap;
    }
    return moves;
}
