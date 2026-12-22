/** An object as program input: what a contest problem would give on stdin. Pure. */
import { structureToText } from '../graph/StructureInput.js';

const isBlank = value => value === null || value === undefined || String(value).trim() === '';

function gridText(rows) {
    const cells = rows.flat().filter(value => !isBlank(value)).map(String);
    // A maze is written without spaces, numbers with spaces.
    const isMaze = cells.length > 0 && cells.every(value => [...value].length === 1) && cells.some(value => !/\d/.test(value));
    const blank = cells.every(value => /^[-+]?[\d.]+$/.test(value)) && cells.length ? '0' : '.';
    const lines = rows.map(row => row.map(value => isBlank(value) ? blank : String(value).trim()).join(isMaze ? '' : ' '));
    return `${rows.length} ${rows[0]?.length ?? 0}\n${lines.join('\n')}`;
}

function graphText(graph) {
    const lines = graph.inputText.trim().split('\n'), [count, edgeCount = count - 1, ...more] = lines[0].trim().split(/\s+/).map(Number);
    const hasHeader = !more.length && count === graph.nodes.size && edgeCount === lines.length - 1;
    if (hasHeader && graph.matchesText()) return graph.inputText.trim();
    const { nodes, edges } = graph._namedStructure();
    return structureToText(nodes, edges, { header: graph.facts.isTree && !graph.directed ? 1 : 2, directed: graph.directed });
}

/** Text for the clipboard, or '' when the object holds no data. */
export function toInputText(element) {
    if (!element) return '';
    if (element.type === 'graph') return element.nodes.size ? graphText(element) : '';
    if (element.type === 'tree') return element.inputText?.trim() || '';
    if (element.type === 'matrix') return element.data?.length ? gridText(element.data) : '';
    if (element.type === 'stack' || element.type === 'queue') {
        const items = element.items.filter(value => !isBlank(value));
        return items.length ? `${items.length}\n${items.join(' ')}` : '';
    }
    return '';
}
