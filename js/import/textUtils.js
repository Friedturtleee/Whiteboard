/** Small helpers shared by the text importers. */

const INTEGER = /^-?\d+$/;
const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

export const isIntegerToken = token => INTEGER.test(token);
export const isNumberToken = token => NUMBER.test(token);

/** Text of a text input, or '' (inputs of other kinds). */
export function inputText(input) {
    return input && input.kind === 'text' && typeof input.text === 'string' ? input.text : '';
}

/** Trimmed, non-empty lines (CRLF tolerant). */
export function contentLines(text) {
    return String(text).replace(/\r\n?/g, '\n').split('\n').map(line => line.trim()).filter(Boolean);
}

export const splitWhitespace = line => line.split(/\s+/).filter(Boolean);

/** Rows of integer tokens, or null when any token is not an integer. */
export function integerRows(lines) {
    const rows = [];
    for (const line of lines) {
        const tokens = splitWhitespace(line);
        if (!tokens.every(isIntegerToken)) return null;
        rows.push(tokens);
    }
    return rows;
}

/**
 * Rows of "u v [w]" with integer endpoints (and an optional numeric weight),
 * or null. Used for header-less edge lists.
 */
export function edgeRows(lines) {
    const rows = [];
    for (const line of lines) {
        const tokens = splitWhitespace(line);
        if (tokens.length < 2 || tokens.length > 3 || !isIntegerToken(tokens[0]) || !isIntegerToken(tokens[1]) ||
            (tokens.length === 3 && !isNumberToken(tokens[2]))) return null;
        rows.push(tokens);
    }
    return rows;
}

/** Options helper: a boolean option or the fallback. */
export function boolOption(options, key, fallback) {
    return typeof options?.[key] === 'boolean' ? options[key] : fallback;
}
