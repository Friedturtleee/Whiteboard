/** An object as program input: what a contest problem would give on stdin. Pure. */
import { structureToText } from '../graph/StructureInput.js';

const isBlank = value => value === null || value === undefined || String(value).trim() === '';

function gridText(rows) {
    const cells = rows.flat().filter(value => !isBlank(value)).map(String);
    // A maze is written without spaces, numbers with spaces.
    const isMaze = cells.length > 0 && cells.every(value => [...value].length === 1) && cells.some(value => !/\d/.test(value));
    const blank = cells.every(value => /^[-+]?[\d.]+$/.test(value)) && cells.length ? '0' : '.';
    const lines = rows.map(row => row.map(value => isBlank(value) ? blank : String(value).trim()).join(isMaze ? '' : ' '));
    // One row of numbers is an array: N, then its values, as problems give it.
    const size = rows.length === 1 && !isMaze ? rows[0].length : `${rows.length} ${rows[0]?.length ?? 0}`;
    return `${size}\n${lines.join('\n')}`;
}

/** `header`: 1 or 2 numbers in the first line; as it suits the graph when left out. */
function graphText(graph, header = null) {
    const lines = graph.inputText.trim().split('\n'), [count, edgeCount = count - 1, ...more] = lines[0].trim().split(/\s+/).map(Number);
    const hasHeader = !more.length && count === graph.nodes.size && edgeCount === lines.length - 1 &&
        lines.slice(1).every(line => /\S\s+\S/.test(line));         // "2 / 1" is a parent, not an edge
    if (hasHeader && (!header || headerSize(graph.inputText) === header) && graph.matchesText()) return graph.inputText.trim();
    const { nodes, edges } = graph._namedStructure();
    return structureToText(nodes, edges, { header: header ?? (graph.facts.isTree && !graph.directed ? 1 : 2), directed: graph.directed });
}

const headerSize = text => text.trim().split('\n', 1)[0].trim().split(/\s+/).length;

/**
 * Objects of one type as the test cases of one input: how many, then each of them (js/graph/TestCases.js reads
 * graphs back). All cases of an input begin with the same numbers. A single object gives just its own text.
 */
export function toTestCases(elements) {
    let texts = elements.map(toInputText);
    if (texts.length < 2) return texts[0] || '';
    if (elements[0].type === 'graph' && new Set(texts.map(headerSize)).size > 1) texts = elements.map(graph => graphText(graph, 2));
    return [texts.length, ...texts].join('\n');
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
