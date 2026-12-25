/**
 * What all graph algorithms share: the recorder of their steps, neighbours, and exact weights.
 * Pure: no DOM and no canvas. See Algorithms.js for the shape of a step.
 */
export const MAX_UPDATE_STEPS = 2000;

export const t = (zh, en) => ({ zh, en });

export class Recorder {
    constructor(graph) {
        this.graph = graph;
        this.steps = [];
        this.nodeState = new Map();
        this.notes = new Map();
        this.edgeState = new Map();
        this.list = null;
        this.edgeTexts = null;        // Map(index → text) shown instead of the weights; replace it, never change it
    }

    node(id, state) { if (state) this.nodeState.set(id, state); else this.nodeState.delete(id); }
    note(id, text) { this.notes.set(id, String(text)); }
    edge(index, state) { if (state) this.edgeState.set(index, state); else this.edgeState.delete(index); }
    show(zh, en, items) { this.list = { zh, en, items: [...items] }; }

    clear() { for (const map of [this.nodeState, this.notes, this.edgeState]) map.clear(); }

    /** Freeze the current picture. `edge` / `node` are highlighted in this step only. */
    step(text, { edge = -1, node = null } = {}) {
        const nodes = new Map();
        for (const id of this.graph.nodes) {
            const state = id === node ? 'current' : this.nodeState.get(id), note = this.notes.get(id);
            if (state || note !== undefined) nodes.set(id, { state, note });
        }
        const edges = new Map(this.edgeState);
        if (edge >= 0) edges.set(edge, 'look');
        this.steps.push({ text, nodes, edges, list: this.list, edgeTexts: this.edgeTexts });
    }
}

export function adjacency({ nodes, edges, directed }) {
    const order = new Map(nodes.map((id, index) => [id, index]));
    const out = new Map(nodes.map(id => [id, []]));
    edges.forEach(({ u, v }, index) => {
        out.get(u)?.push({ to: v, index });
        if (!directed && u !== v) out.get(v)?.push({ to: u, index });
    });
    for (const list of out.values()) list.sort((a, b) => order.get(a.to) - order.get(b.to) || a.index - b.index);
    return out;
}

const WHOLE_NUMBER = /^[+-]?\d+$/;
const weightText = edge => String(edge.w ?? '') || '1';
export const badWeight = edges => edges.find(edge => !Number.isFinite(Number(weightText(edge))));
/** The weights as numbers – BigInt when all are whole, so that sums stay exact – and the zero to start from. */
export function readWeights(edges) {
    const texts = edges.map(weightText);
    return texts.every(text => WHOLE_NUMBER.test(text)) ? { weights: texts.map(text => BigInt(text)), zero: 0n } : { weights: texts.map(Number), zero: 0 };
}
export const add = (a, b) => typeof a === 'bigint' ? a + b : Number((a + b).toPrecision(15));
export const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const INF = '∞';
