/**
 * The key a shortcut is compared with, in lower case so that Caps Lock does not switch shortcuts off.
 * A layout without Latin letters (Russian, Greek, Zhuyin…) types something else, so there the place of the
 * key on the keyboard counts. Where the key does type a Latin letter, that letter wins (AZERTY, Dvorak).
 */
export function shortcutKey({ key, code = '' }) {
    const isLatin = key.length === 1 && key <= '~';
    return (!isLatin && /^Key([A-Z])$/.exec(code)?.[1] || key).toLowerCase();
}

/** Ctrl+S belongs to the board everywhere: a field that keeps its keys to itself lets this one pass. */
export const isSaveKey = event => (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && shortcutKey(event) === 's';
