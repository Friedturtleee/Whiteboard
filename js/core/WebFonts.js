/**
 * Fonts that only some text objects use are downloaded when the first of them appears, not at every start.
 * The fonts of the interface itself are linked in index.html.
 */
const ON_DEMAND = {
    'Zen Maru Gothic': 'Zen+Maru+Gothic:wght@400;700',
    'Roboto': 'Roboto:wght@400;700',
    'Fira Code': 'Fira+Code:wght@400;700',
    'Space Mono': 'Space+Mono:wght@400;700'
};
const seen = new Set();

/** The default for text on the board: a round font made for Traditional Chinese. */
export const DEFAULT_TEXT_FONT = "'Chiron GoRound TC', sans-serif";

/** First font of a CSS font-family list, without quotes. */
export const primaryFont = family => String(family ?? '').split(',')[0].trim().replace(/^['"]|['"]$/g, '');

/** Load the web font a text object asks for. App redraws the board when it has arrived. */
export function requestFont(family) {
    if (seen.has(family)) return;
    seen.add(family);
    const query = ON_DEMAND[primaryFont(family)];
    if (!query || typeof document === 'undefined' || !document.head) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.crossOrigin = 'anonymous';               // sw.js keeps only answers whose status it may read
    link.href = `https://fonts.googleapis.com/css2?display=swap&family=${query}`;
    document.head.appendChild(link);
}
