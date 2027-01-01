/**
 * The web fonts of an SVG file, as CSS to put into it: a file that is opened elsewhere cannot load them. Only the
 * slices that hold the characters in use are taken, and they come from the browser's cache: the board shows them already.
 * Not for Chinese, Japanese and Korean: a single title would make the file two megabytes, and every system has a font
 * for them, with characters of the same width.
 */
const MAX_FONT_BYTES = 1024 * 1024;
const MAX_FACE_BYTES = 160 * 1024;           // a few signs are in slices that are full of Chinese characters
const FIRST_WIDE_CHARACTER = 0x2e80;

const nameOf = family => family.trim().replace(/^['"]|['"]$/g, '').toLowerCase();
const weightsOf = text => String(text || '400').replace('normal', '400').replace('bold', '700').split(/\s+/).map(Number);

/** 'U+30-39, U+4??' as [[from, to], …]; no range at all means every character. */
export function parseUnicodeRange(text) {
    const ranges = [...String(text ?? '').matchAll(/u\+([\da-f]*)(\?*)(?:-([\da-f]+))?/gi)].map(([, start, open, end]) =>
        [parseInt(start + '0'.repeat(open.length), 16), parseInt(end ?? start + 'f'.repeat(open.length), 16)]);
    return ranges.length ? ranges : [[0, 0x10ffff]];
}

function pageFaces() {
    const faces = [];
    for (const sheet of document.styleSheets) {
        let rules;
        try { rules = sheet.cssRules; } catch { continue; }             // from another server, without permission to read it
        for (const rule of rules) {
            if (!(rule instanceof CSSFontFaceRule)) continue;
            const read = name => rule.style.getPropertyValue(name), url = /url\(\s*["']?([^"')]+)/.exec(read('src'))?.[1];
            if (url) faces.push({
                family: read('font-family').trim().replace(/^['"]|['"]$/g, ''), style: read('font-style') || 'normal', weight: read('font-weight') || '400',
                range: read('unicode-range'), url: new URL(url, sheet.href || document.baseURI).href
            });
        }
    }
    return faces;
}

/** The faces that `texts` (font → characters) needs: the first font of each list that has a character shows it. */
export function facesFor(texts, faces) {
    const chosen = new Set();
    for (const [font, characters] of texts) {
        const [, before, list] = /^(.*?)[\d.]+px\S*\s+(.+)$/.exec(font) ?? [];
        if (!list) continue;
        const weight = Number(/\b[1-9]00\b/.exec(before)?.[0] ?? (/\bbold\b/.test(before) ? 700 : 400)), isItalic = /italic|oblique/.test(before);
        const distance = face => {
            const [low, high = low] = weightsOf(face.weight);
            return Math.max(low - weight, weight - high, 0) + ((face.style !== 'normal') === isItalic ? 0 : 1000);
        };
        let missing = [...characters].map(character => character.codePointAt(0)).filter(code => code < FIRST_WIDE_CHARACTER);
        for (const family of list.split(',').map(nameOf)) {
            const own = faces.filter(face => face.family.toLowerCase() === family), nearest = Math.min(...own.map(distance));
            for (const face of own.filter(candidate => distance(candidate) === nearest)) {
                const ranges = parseUnicodeRange(face.range), isIn = code => ranges.some(([from, to]) => code >= from && code <= to);
                if (!missing.some(isIn)) continue;
                chosen.add(face);
                missing = missing.filter(code => !isIn(code));
            }
        }
    }
    return [...chosen];
}

const toDataUrl = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
});

/** CSS with the fonts inside. A font that cannot be had is left out: its text then shows in another one. */
export async function fontCss(texts) {
    const loaded = await Promise.all(facesFor(texts, pageFaces()).map(async face => {
        try {
            const answer = await fetch(face.url);
            return answer.ok ? { face, blob: await answer.blob() } : null;
        } catch { return null; }
    }));
    let bytes = 0, css = '';
    for (const { face, blob } of loaded.filter(item => item && item.blob.size <= MAX_FACE_BYTES)) {
        if ((bytes += blob.size) > MAX_FONT_BYTES) break;
        const data = (await toDataUrl(blob)).replace(/^data:[^;,]*/, 'data:font/woff2');
        css += `@font-face{font-family:"${face.family}";font-style:${face.style};font-weight:${face.weight};` +
            `${face.range ? `unicode-range:${face.range};` : ''}src:url(${data})}`;
    }
    return css;
}
