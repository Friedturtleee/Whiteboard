/** Small helpers shared by the text importers. */

const INTEGER = /^-?\d+$/;
const NUMBER = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

export const isIntegerToken = token => INTEGER.test(token);
export const isNumberToken = token => NUMBER.test(token);

/** Text of a text input, or '' (inputs of other kinds). */
export function inputText(input) {
    return input && input.kind === 'text' && typeof input.text === 'string' ? input.text : '';
}

export const splitWhitespace = line => line.split(/\s+/).filter(Boolean);

/** Like trimEnd() and trim(), but U+3000 stays: in matrix data it stands for an empty cell. */
export const trimRowEnd = text => text.replace(/(^|[\S\u3000])[^\S\u3000]+$/, '$1');
export const trimRow = text => trimRowEnd(text.replace(/^[^\S\u3000]+/, ''));

/** Options helper: a boolean option or the fallback. */
export function boolOption(options, key, fallback) {
    return typeof options?.[key] === 'boolean' ? options[key] : fallback;
}
