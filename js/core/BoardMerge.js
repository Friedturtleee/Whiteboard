/**
 * Two tabs on the same board: combine what each changed since both last held the same version of it.
 * Works on serialized elements and knows nothing about the app (js/app/OtherTabs.js applies the result).
 */

// The same steps in another order end in other last digits. Nobody sees or makes a change that small.
const rounded = value => Math.round(value * 1000) / 1000;
const sorted = value => {
    if (typeof value === 'number') return rounded(value);
    if (Array.isArray(value)) return value.map(sorted);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
};

/** Where the ends of a line are that hang on no object; the attached ones follow their objects by themselves. */
function freeEnds({ x, y, width, height, rotation = 0, connections }) {
    const cos = Math.cos(rotation), sin = Math.sin(rotation);
    const end = side => ({
        x: x + width / 2 + side * (width * cos - height * sin) / 2, y: y + height / 2 + side * (width * sin + height * cos) / 2
    });
    return [connections.p1 ? null : end(-1), connections.p2 ? null : end(1)];
}

/** What the user made of an element: the stacking order is compared as a whole, and a note's height follows from its text. */
function contentOf(element) {
    const { zIndex, ...content } = element;
    if (element.type === 'markdown') delete content.height;
    if (element.connections?.p1 || element.connections?.p2) {
        for (const key of ['x', 'y', 'width', 'height']) delete content[key];
        content.freeEnds = freeEnds(element);
    }
    return JSON.stringify(sorted(content));
}

/** Whether two serialized elements are the same to a user; `normalize` gives the form in which equal elements look equal. */
export const isSameElement = (a, b, normalize = element => element) =>
    JSON.stringify(a) === JSON.stringify(b) || contentOf(normalize(a)) === contentOf(normalize(b));

/** Whether the objects that `list` shares with `base` are stacked in another order there. */
function isReordered(base, list) {
    const places = new Map(base.map((element, index) => [element.id, index]));
    let last = -1;
    for (const { id } of list) {
        const place = places.get(id);
        if (place === undefined) continue;
        if (place < last) return true;
        last = place;
    }
    return false;
}

/** All ids of both orders: those of `first` stay as they are, the others go above what they are above in `second`. */
function weave(first, second) {
    const known = new Set(first), above = new Map();
    let below = null;
    for (const id of second) {
        if (known.has(id)) below = id;
        else if (above.has(below)) above.get(below).push(id);
        else above.set(below, [id]);
    }
    return [...(above.get(null) || []), ...first.flatMap(id => [id, ...(above.get(id) || [])])];
}

/**
 * @param {object[]} base    the stored elements both versions started from
 * @param {object[]} mine    the elements of this tab
 * @param {object[]} theirs  the elements the other tab saved
 * @param {object[]} [options.ownBase]  the same as they looked here: loading a board can already adjust them a little
 * @param {Set<string>} [options.busy]  ids whose editor is open here
 * @param {(element: object) => object} [options.normalize]  the form in which equal elements look equal
 * @returns {{ entries: { from: 'mine'|'theirs'|'copy', data: object, changed?: boolean }[], conflicts: number, differs: boolean, undecided: boolean }}
 *   entries    bottom to top; 'copy' is their version of an object that was changed in both tabs;
 *              changed: this tab made something of it that is not stored yet
 *   differs    whether the result is anything else than what the other tab saved
 *   undecided  an editor is open here, without a change so far, on an object the other tab changed: merge once it is closed
 */
export function mergeBoards(base, mine, theirs, { ownBase = base, busy = new Set(), normalize = element => element } = {}) {
    const byId = list => new Map(list.map(element => [element.id, element]));
    const before = byId(base), ownBefore = byId(ownBase), own = byId(mine), other = byId(theirs);
    const same = (a, b) => isSameElement(a, b, normalize);
    const chosen = new Map();
    let conflicts = 0, differs = false, undecided = false;

    for (const [id, data] of own) {
        const old = before.get(id), ownOld = ownBefore.get(id), incoming = other.get(id);
        const changed = !ownOld || !same(ownOld, data);
        if (incoming && same(incoming, data)) {
            chosen.set(id, [{ from: 'mine', data: changed ? data : incoming }]);
        } else if (changed) {
            // A change made here is worth more than a deletion there.
            const conflict = incoming && !(old && same(old, incoming));
            chosen.set(id, [{ from: 'mine', data, changed }, ...(conflict ? [{ from: 'copy', data: incoming }] : [])]);
            if (conflict) conflicts++;
            differs = true;
        } else if (!incoming) {
            if (busy.has(id)) undecided = true;
        } else if (old && same(old, incoming)) {
            chosen.set(id, [{ from: 'mine', data: incoming }]);
        } else {
            chosen.set(id, [{ from: 'theirs', data: incoming }]);
            if (busy.has(id)) undecided = true;
        }
    }
    for (const [id, data] of other) {
        if (own.has(id)) continue;
        const old = before.get(id);
        if (!old || !same(old, data)) chosen.set(id, [{ from: 'theirs', data }]);
        else differs = true;                                   // deleted here, not touched there
    }

    const ids = list => list.map(element => element.id).filter(id => chosen.has(id));
    const reordered = isReordered(ownBase, mine);
    const order = reordered ? weave(ids(mine), ids(theirs)) : weave(ids(theirs), ids(mine));
    if (reordered && !differs) differs = order.some((id, index) => id !== theirs[index]?.id);
    return { entries: order.flatMap(id => chosen.get(id)), conflicts, differs, undecided };
}
