/**
 * Matrix / array importers.
 *
 * matrix: whitespace, CSV or TSV rows → MatrixElement. Contest headers are
 *   recognized and dropped ("R C" + R rows, "N" + one row of N values), and
 *   character grids ("#..#") become one character per cell. A single line
 *   of values becomes a 1×N matrix.
 * stack / queue: a flat list of values (offered as alternatives; JSON arrays
 *   with an explicit hint are accepted too).
 */
import { MatrixElement } from '../../elements/MatrixElement.js';
import { StackElement } from '../../elements/StackElement.js';
import { QueueElement } from '../../elements/QueueElement.js';
import { parsePastedMatrixRows, formatDataToken, isTabularMatrixInput } from '../../core/DataTokens.js';
import { importError, IMPORT_LIMITS } from '../ImportInput.js';
import { inputText, splitWhitespace, isIntegerToken, isNumberToken, trimRow, trimRowEnd } from '../textUtils.js';

const MAX_ROWS = 200, MAX_COLS = 200, MAX_CELLS = 10000, MAX_ITEMS = 10000;
const GRID_CHAR_LINE = /^[^\s,"\u3000]{2,200}$/u;

const graphemes = line => [...line];
const allNumeric = rows => rows.every(row => row.every(cell => cell === '' || isNumberToken(String(cell))));

function fits(rows) {
    if (!rows.length || rows.length > MAX_ROWS) return false;
    const cols = Math.max(...rows.map(row => row.length));
    return cols > 0 && cols <= MAX_COLS && rows.length * cols <= MAX_CELLS;
}

function pad(rows) {
    const cols = Math.max(...rows.map(row => row.length));
    return rows.map(row => row.length === cols ? row : [...row, ...new Array(cols - row.length).fill('')]);
}

/**
 * Work out a matrix for text: { rows, confidence } or null.
 * rows are arrays of cell strings ('' = empty cell).
 */
export function analyzeMatrixText(source) {
    if (typeof source !== 'string' || !source.trim() || source.length > IMPORT_LIMITS.maxTextLength) return null;
    const normalized = trimRowEnd(source.replace(/\r\n?/g, '\n').replace(/^\n+/, ''));
    const tabular = isTabularMatrixInput(normalized);
    const lines = normalized.split('\n').filter(line => tabular || trimRow(line));
    if (!lines.length || lines.length > MAX_ROWS + 1) return null;
    const rows = tabular ? parsePastedMatrixRows(normalized) : lines.map(line => parsePastedMatrixRows(trimRow(line))[0] || []);
    if (rows.some(row => row.length > MAX_COLS + 1)) return null;

    // U+3000 means the text comes from the matrix editor, which writes no header.
    const header = normalized.includes('\u3000') ? [] : splitWhitespace(lines[0]);
    // "R C" + R rows of C values, or a character grid with an "H W" header.
    if (!tabular && header.length === 2 && header.every(isIntegerToken)) {
        const r = Number(header[0]), c = Number(header[1]);
        const body = lines.slice(1).map(trimRow);
        if (r > 0 && c > 0 && body.length === r) {
            const tokenRows = rows.slice(1);
            if (tokenRows.every(row => row.length === c) && fits(tokenRows)) return { rows: tokenRows, confidence: 0.85 };
            if (body.every(line => GRID_CHAR_LINE.test(line) && graphemes(line).length === c)) {
                const grid = body.map(graphemes);
                if (fits(grid)) return { rows: grid, confidence: 0.9 };
            }
        }
    }
    // "N" + one row of N values → 1×N array.
    if (!tabular && header.length === 1 && isIntegerToken(header[0]) && rows.length === 2 &&
        rows[1].length === Number(header[0]) && rows[1].length > 1 && fits([rows[1]])) {
        return { rows: [rows[1]], confidence: 0.7 };
    }
    // Character grid without a header (e.g. AtCoder "#..#" maps).
    if (!tabular && rows.length >= 2 && rows.every(row => row.length === 1)) {
        const body = lines.map(trimRow);
        const width = graphemes(body[0]).length;
        if (width >= 2 && body.every(line => GRID_CHAR_LINE.test(line) && graphemes(line).length === width) &&
            !body.every(line => isNumberToken(line))) {
            const grid = body.map(graphemes);
            if (fits(grid)) return { rows: grid, confidence: 0.66 };
        }
    }
    if (!fits(rows)) return null;
    const width = rows[0].length;
    const rectangular = rows.every(row => row.length === width);
    if (tabular) return { rows: pad(rows), confidence: rectangular ? 0.75 : 0.6 };
    const numeric = allNumeric(rows);
    // Words separated by spaces are prose, not a table (commas still mean CSV).
    const shortCells = rows.every(row => row.every(cell => String(cell).length <= 12));
    // Chinese paragraphs start with full-width spaces that touch the text.
    const indented = /^\u3000+\S/m.test(normalized);
    // "a,b,c" (no spaces inside cells) reads as CSV; "hello world, again" does not.
    const delimited = /,/.test(normalized) && normalized.split(/[,\n]/).every(cell => !/\S\s+\S/.test(cell.trim()));
    if (rows.length === 1) {
        if (width <= 1) return { rows, confidence: 0.08 };
        return { rows, confidence: numeric ? 0.5 : delimited && shortCells ? 0.3 : 0.04 };
    }
    if (rectangular) {
        if (width === 1) return { rows, confidence: numeric ? 0.4 : 0.1 };
        // Pairs and triples of integers are usually edges; keep matrix as the alternative.
        const edgeLike = width <= 3 && rows.every(row => row.slice(0, 2).every(isIntegerToken));
        if (edgeLike) return { rows, confidence: 0.55 };
        return { rows, confidence: numeric ? 0.7 : shortCells && !indented ? 0.4 : 0.1 };
    }
    return { rows: pad(rows), confidence: numeric ? 0.15 : 0.03 };
}

/** JSON 2-D or 1-D array → rows. */
export function matrixRowsFromJson(json) {
    if (!Array.isArray(json) || !json.length) return null;
    const cell = value => value === null || value === undefined ? '' : String(value);
    const okValue = value => value === null || value === undefined || typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.length <= 10000);
    const rows = json.every(Array.isArray) ? json : [json];
    if (!rows.every(row => row.every(okValue))) return null;
    const result = rows.map(row => row.map(cell));
    return fits(result) ? pad(result) : null;
}

const rowsToText = rows => rows.map(row => row.map(formatDataToken).join(' ')).join('\n');

function matrixPlan(input) {
    if (input.kind === 'json') {
        const rows = matrixRowsFromJson(input.json);
        return rows && { rows, confidence: 0.6 };
    }
    return analyzeMatrixText(inputText(input));
}

export const matrixImporter = {
    id: 'matrix',
    label: '矩陣',
    detect(input) {
        return matrixPlan(input)?.confidence || 0;
    },
    parse(input) {
        const found = matrixPlan(input);
        if (!found) throw importError('無法解析為矩陣：每行的欄數需一致，且不超過 200 × 200、10,000 格。');
        const el = new MatrixElement(0, 0);
        const error = el.setFromText(rowsToText(found.rows));
        if (error) throw importError(error);
        return { elements: [el] };
    }
};

/** Flat list of values for stack / queue. */
function listItems(input) {
    if (input.kind === 'json') {
        const rows = matrixRowsFromJson(input.json);
        if (!rows) return null;
        const items = rows.flat();
        return items.length <= MAX_ITEMS ? items : null;
    }
    const text = inputText(input);
    if (!text.trim() || text.length > IMPORT_LIMITS.maxTextLength) return null;
    const found = analyzeMatrixText(text);
    if (!found || (found.rows.length > 1 && found.rows[0].length > 1)) return null;
    const items = found.rows.flat();
    return items.length && items.length <= MAX_ITEMS ? items : null;
}

function listImporter(id, label, Cls) {
    return {
        id,
        label,
        // Only offered as an alternative ("匯入為：堆疊") for one-dimensional lists.
        detect(input) {
            const items = listItems(input);
            if (!items || items.length < 2) return 0;
            const numeric = items.every(item => item === '' || isNumberToken(String(item)));
            return numeric || input.kind === 'json' || /,/.test(inputText(input)) ? 0.2 : 0;
        },
        parse(input) {
            const items = listItems(input);
            if (!items) throw importError(`無法解析為${label}：需要一列或一欄數值。`);
            const el = new Cls(0, 0);
            const error = el.setFromText(items.map(formatDataToken).join(' '));
            if (error) throw importError(error);
            return { elements: [el] };
        }
    };
}

export const stackImporter = listImporter('stack', '堆疊', StackElement);
export const queueImporter = listImporter('queue', '佇列', QueueElement);
