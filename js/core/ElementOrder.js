/** Most edits keep the array in paint order; copy and sort only when needed. */
export function elementsInPaintOrder(elements) {
    for (let index = 1; index < elements.length; index++) {
        if ((elements[index - 1].zIndex ?? 0) > (elements[index].zIndex ?? 0)) {
            return elements.slice().sort((first, second) => (first.zIndex ?? 0) - (second.zIndex ?? 0));
        }
    }
    return elements;
}

export function elementsInFrontOrder(elements) {
    return elementsInPaintOrder(elements).slice().reverse();
}

// ── Shared boards ───────────────────────────────────────
// `zIndex` is the index on this screen, which changes for everything above an object that comes or goes. Written to
// the shared document, each of those would be an edit. There an object keeps its position until it is really moved.

/** Two objects this close together leave no room for another one in between. */
const MIN_GAP = 1e-6;

/** Two people can take the same position at the same moment; everyone has to order them alike. */
const byPosition = (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The most items that can stay where they are: the longest selection that is in order already. */
function longestInOrder(items) {
    const ends = [], below = new Map();
    for (const item of items) {
        let low = 0, high = ends.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (byPosition(ends[middle], item) < 0) low = middle + 1;
            else high = middle;
        }
        below.set(item, ends[low - 1]);
        ends[low] = item;
    }
    const kept = new Set();
    for (let item = ends[ends.length - 1]; item; item = below.get(item)) kept.add(item.id);
    return kept;
}

/**
 * Positions for objects stacked as in `ids` (bottom to top), changing as few of the `known` ones as possible.
 * @param {string[]} ids
 * @param {Map<string, number>} known
 * @returns {Map<string, number>}
 */
export function stackingPositions(ids, known) {
    const kept = longestInOrder(ids.filter(id => known.has(id)).map(id => ({ id, position: known.get(id) })));
    const positions = new Map();
    let below = null, waiting = [];
    /** Spread what is waiting between `below` and `above` (null: nothing there). Returns false without enough room. */
    const placeWaiting = above => {
        const gap = below === null || above === null ? 1 : (above - below) / (waiting.length + 1);
        if (waiting.length && gap < MIN_GAP) return false;
        const start = below ?? (above ?? waiting.length) - waiting.length - 1;
        waiting.forEach((id, index) => positions.set(id, start + gap * (index + 1)));
        waiting = [];
        return true;
    };
    for (const id of ids) {
        if (kept.has(id) && placeWaiting(known.get(id))) {
            below = known.get(id);
            positions.set(id, below);
        } else waiting.push(id);
    }
    placeWaiting(null);
    return positions;
}

/** Stack `elements` by position. One that has none yet stays just above the one it is above now. */
export function sortByPosition(elements, positions) {
    const places = new Map();
    let place = { position: -Infinity, id: '' };
    for (const element of elements) {
        if (positions.has(element.id)) place = { position: positions.get(element.id), id: element.id };
        places.set(element, place);
    }
    elements.sort((a, b) => byPosition(places.get(a), places.get(b)));
}
