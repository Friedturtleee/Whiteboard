/**
 * TestCases — the input of a problem with several test cases, each of them a graph or a tree. Pure (no DOM, no canvas).
 *
 *   splitTestCases(text) → { cases: [{ text, format, from, to }, …], announced, zeroBased } or null: it is one graph
 *
 * `text` is what a single case would look like and `format` how StructureInput.js reads it; it stands in the lines
 * `from` up to (not including) `to` of the input, counted from 0. `announced` is the number on the first line, or
 * null without one. `zeroBased` is true when the vertices of all cases count from 0, whether a case has a 0 or not.
 * Recognised are, below a first line T:
 *   "N" + N−1 edges     "N M" + M edges (or "N M K")     "N" + one row with the parents p2…pN
 * and without T, two or more cases of the first kind, or of the second with a blank line between them.
 */
export const MAX_TEST_CASES = 60;

const isNumber = token => /^\d{1,9}$/.test(token);

const KINDS = [
    { format: 'edge-list', heads: [1], length: ([n]) => n - 1, width: () => [2, 3] },
    { format: 'edge-list', heads: [2, 3], length: ([, m]) => m, width: () => [2, 3] },
    { format: 'parents', heads: [1], length: ([n]) => n > 1 ? 1 : 0, width: ([n]) => [n - 1, n - 1] }
];

function readLines(text) {
    return text.split(/\r\n?|\n/).map((line, index) => ({ line: index, tokens: line.split(/[\s,]+/).filter(Boolean) }))
        .filter(({ tokens }) => tokens.length);
}

/** Read cases of one kind until the end. The last one may lack rows; anything else that does not fit gives null. */
function readCases(rows, { format, heads, length, width }) {
    const cases = [];
    let columns = 0;
    for (let at = 0; at < rows.length;) {
        const { tokens } = rows[at];
        columns ||= tokens.length;
        if (!heads.includes(tokens.length) || tokens.length !== columns || !tokens.every(isNumber)) return null;
        const head = tokens.map(Number), [n] = head, wanted = length(head), [min, max] = width(head);
        if (n < 1) return null;
        const body = rows.slice(at + 1, at + 1 + wanted);
        let zero = false, highest = false;
        for (const row of body) {
            const ids = format === 'parents' ? row.tokens : row.tokens.slice(0, 2);
            if (row.tokens.length < min || row.tokens.length > max || !ids.every(id => isNumber(id) && Number(id) <= n)) return null;
            zero ||= ids.some(id => Number(id) === 0);
            highest ||= ids.some(id => Number(id) === n);
        }
        if (zero && highest) return null;            // vertices start at 0 or at 1
        cases.push({ format, n, zero, highest, rows: [rows[at], ...body], isComplete: body.length === wanted });
        at += 1 + body.length;
    }
    return cases;
}

export function splitTestCases(text) {
    const input = String(text ?? '');
    if (input.length > 1_000_000 || !/\n/.test(input)) return null;
    const lines = input.split(/\r\n?|\n/), rows = readLines(input);
    if (rows.length < 3) return null;
    const result = (cases, announced) => ({
        announced,
        zeroBased: cases.some(({ zero }) => zero) && !cases.some(({ highest }) => highest) ? true : undefined,
        cases: cases.map(({ format, rows }) => {
            const from = rows[0].line, to = rows.at(-1).line + 1;
            return { text: rows.map(({ line }) => lines[line].trim()).join('\n'), format, from, to };
        })
    });
    const hasEdges = cases => cases.some(({ rows }) => rows.length > 1);

    if (rows[0].tokens.length === 1 && isNumber(rows[0].tokens[0])) {
        const announced = Number(rows[0].tokens[0]);
        for (const kind of KINDS) {
            const cases = readCases(rows.slice(1), kind);
            const complete = cases?.filter(({ isComplete }) => isComplete);
            if (!complete?.length || !hasEdges(complete)) continue;
            const isExact = cases.length === announced && complete.length === announced;
            // No single graph starts with two lines of one number each. So there the text may still be growing, and
            // the first line may be wrong; the other kinds have to add up.
            if (isExact || (kind === KINDS[0] && announced > 0)) return result(complete, announced);
        }
    }
    for (const kind of KINDS.slice(0, 2)) {
        const cases = readCases(rows, kind);
        if (!cases || cases.length < 2 || !cases.every(({ n, isComplete }) => n > 1 && isComplete) || !hasEdges(cases)) continue;
        const isApart = cases.every(({ rows: [{ line }] }, index) => index === 0 || !lines[line - 1].trim());
        if (kind === KINDS[0] || isApart) return result(cases, null);
    }
    return null;
}
