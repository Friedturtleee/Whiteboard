/**
 * MarkdownElement — a Markdown note on the canvas.
 *
 * Markdown → HTML (marked 12, highlight.js, KaTeX; raw HTML is escaped) → MarkdownLayout, which lets the
 * browser lay the HTML out once and then paints it as real canvas text. No bitmap is involved.
 *
 * Size: the user controls the width; text reflows and the height always follows the content.
 *   renderWidth  column width in layout pixels (at `fontSize`)
 *   width / renderWidth  scale of the note (boards saved by older versions are usually below 1)
 */
import { Element } from '../core/Element.js';
import { scanLines } from '../core/MarkdownEditing.js';
import { i18n } from '../ui/I18n.js';
import { layoutMarkdown, paintMarkdown, canLayoutMarkdown, getFontEpoch } from './MarkdownLayout.js';
import { getLibraryEpoch, librariesPending, loadMarkdownLibraries } from './MarkdownLibraries.js';

const MAX_LAYOUT_HEIGHT = 120_000;
const MIN_RENDER_WIDTH = 80;
const MAX_RENDER_WIDTH = 10_000;
/** Above this, a drag-resize reflows once at the end instead of on every pointer move. */
const LIVE_REFLOW_BUDGET_MS = 40;
const MAX_IMAGES = 64;
/** Enough for one long note; a smaller cache would drop every entry before it is needed again. */
const MAX_FORMULAS = 2_000;
const MAX_CODE_BLOCKS = 300;
const SPECIAL_IMAGE_SCHEME = /^(?:mailto|tel):/i;

/** Languages offered by the editor; also the candidates for auto-detection of untagged code. */
export const CODE_LANGUAGES = [
    ['cpp', 'C++'], ['c', 'C'], ['python', 'Python'], ['java', 'Java'], ['javascript', 'JavaScript'],
    ['go', 'Go'], ['rust', 'Rust'], ['kotlin', 'Kotlin'], ['bash', 'Shell'], ['text', 'Text']
];
const LANGUAGE_NAMES = new Map(CODE_LANGUAGES);
const LANGUAGE_ALIASES = {
    'c++': 'cpp', js: 'javascript', ts: 'typescript', py: 'python', rb: 'ruby', cs: 'csharp', 'c#': 'csharp',
    sh: 'bash', shell: 'bash', yml: 'yaml', md: 'markdown', kt: 'kotlin', rs: 'rust', hs: 'haskell', txt: 'text'
};
export const normalizeCodeLanguage = name => {
    const key = String(name ?? '').trim().toLowerCase();
    return LANGUAGE_ALIASES[key] || key;
};

/** Small first-in-first-out cache: retyping one line must not re-highlight or re-typeset the rest. */
function cached(cache, limit, key, create) {
    if (cache.has(key)) return cache.get(key);
    const value = create();
    if (cache.size >= limit) cache.delete(cache.keys().next().value);
    cache.set(key, value);
    return value;
}
const formulaCache = new Map();
const highlightCache = new Map();

/**
 * External images are fetched with anonymous CORS only, so they can never taint the canvas;
 * one that is refused or still loading is shown as its alt text. The oldest leave this cache first,
 * but every note keeps the ones it shows (`_images`), so a relayout never loads them again.
 */
const images = new Map();
function loadImage(url) {
    let entry = images.get(url);
    if (!entry) {
        entry = { image: new Image(), ready: false };
        if (images.size >= MAX_IMAGES) images.delete(images.keys().next().value);
        images.set(url, entry);
        entry.image.crossOrigin = 'anonymous';
        entry.image.onload = () => {
            entry.ready = entry.image.naturalWidth > 0 && entry.image.naturalHeight > 0;
            window.appInstance?.renderer.markDirty();
        };
        entry.image.src = url;
    }
    return entry;
}

function exceedsRenderLineLimit(text, limit) {
    let lines = 1;
    for (let index = 0; index < text.length; index++) {
        if (text.charCodeAt(index) === 10 && ++lines > limit) return true;
    }
    return false;
}

function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
}

function safeMarkdownURL(rawURL) {
    if (rawURL == null) return null;
    const url = String(rawURL ?? '').trim();
    if (!url) return null;
    const normalized = url.replace(/[\u0000-\u0020\u007f]/g, '');
    const scheme = normalized.match(/^([a-z][a-z\d+.-]*):/i)?.[1]?.toLowerCase();
    if (scheme && !['http', 'https', 'mailto', 'tel'].includes(scheme)) return null;
    return url;
}

/** Tabs become spaces up to the next multiple of four, because canvas text has no tabs. */
function expandTabs(code) {
    if (!code.includes('\t')) return code;
    let column = 0, out = '';
    for (const char of code) {
        const width = char === '\t' ? 4 - column % 4 : 1;
        out += char === '\t' ? ' '.repeat(width) : char;
        column = char === '\n' ? 0 : column + width;
    }
    return out;
}

export class MarkdownElement extends Element {
    static MAX_SOURCE_LENGTH = 1_000_000;
    static MAX_RENDER_LINES = 2_000;

    constructor(x = 0, y = 0, markdownText = '') {
        super('markdown', x, y, 420, 48);
        this.markdownText = markdownText;
        this.label = 'Markdown';
        this.fontSize = 15;
        this.renderWidth = 420;
        this.autoHeight = true;          // Transform / HitTest: only the width can be dragged
        this._layout = null;
        this._images = new Map();        // URL → image of the last layout
        this._layoutCost = 0;
        this._renderLimitNotice = false;
        this._resizeScale = 0;           // > 0 while a resize is in progress
        this._trustHeight = false;       // the height came from a saved board
        this._sharedDraft = null;        // see serialize()
        if (markdownText) this._render();
    }

    // ═════════════════════════════════════════════════════
    // Static: Markdown → HTML
    // ═════════════════════════════════════════════════════

    /** Why this source is not rendered, or ''. */
    static sizeError(md) {
        if (md.length > MarkdownElement.MAX_SOURCE_LENGTH) return 'Markdown 資料不得超過 1 MB。';
        if (exceedsRenderLineLimit(md, MarkdownElement.MAX_RENDER_LINES)) return 'Markdown 最多顯示 2,000 行，請縮短內容。';
        return '';
    }

    /**
     * Full pipeline: Markdown → HTML with code highlighting, LaTeX, blockquote limit.
     * @param {string} md - raw markdown
     * @returns {string} rendered HTML
     */
    static renderToHTML(md) {
        if (typeof md !== 'string' || !md.trim()) return '';
        const sizeError = MarkdownElement.sizeError(md);
        if (sizeError) return `<p>${sizeError}</p>`;

        // 1. Limit blockquote nesting to 5 levels
        md = MarkdownElement._limitBlockquoteDepth(md, 5);

        // 2. Process LaTeX ($…$ inline, $$…$$ display) — protect code first
        const { text: processed, katexOutputs } = MarkdownElement._processLatex(md);

        // 3. Parse with marked
        let html;
        if (typeof marked !== 'undefined') {
            const renderer = new marked.Renderer();
            // Pinned marked@12 calls html(string); marked >= 13 passes a token
            // object ({ text, raw }). Accept both and always escape the result.
            renderer.html = token => escapeHTML(typeof token === 'string'
                ? token
                : (token?.text ?? token?.raw ?? ''));
            renderer.link = function (token, titleArg, textArg) {
                const { href, title, text, tokens } = typeof token === 'string'
                    ? { href: token, title: titleArg, text: textArg }
                    : (token || {});
                const safeURL = safeMarkdownURL(href);
                const label = Array.isArray(tokens) ? this.parser.parseInline(tokens) : String(text ?? '');
                if (safeURL === null) return label;
                const titleAttr = title ? ` title="${escapeHTML(title)}"` : '';
                return `<a href="${escapeHTML(safeURL)}"${titleAttr}>${label}</a>`;
            };
            renderer.image = function (token, titleArg, textArg) {
                const { href, title, text, tokens } = typeof token === 'string'
                    ? { href: token, title: titleArg, text: textArg }
                    : (token || {});
                const safeURL = safeMarkdownURL(href);
                const alt = text ?? (Array.isArray(tokens) ? this.parser.parseInline(tokens) : '');
                if (safeURL === null) return escapeHTML(alt);
                const titleAttr = title ? ` title="${escapeHTML(title)}"` : '';
                return `<img src="${escapeHTML(safeURL)}" alt="${escapeHTML(alt)}"${titleAttr}>`;
            };
            html = marked.parse(processed, { breaks: true, gfm: true, renderer });
        } else {
            html = `<pre style="white-space:pre-wrap">${escapeHTML(processed)}</pre>`;
        }

        // 4. Highlight code blocks. Formulas that ended up inside code or an attribute go back to their source.
        const toSource = text => text.replace(/\uE000KATEX_(\d+)D?\uE001/g,
            (match, index) => katexOutputs[Number(index)]?.source ?? match);
        html = html.replace(/<(pre|code)>[\s\S]*?<\/\1>/g, toSource);
        html = MarkdownElement._highlightCodeBlocks(html);

        // 5. Insert the formulas; a display formula is a block, so line breaks around it go away
        return html.replace(/(<br>\s*)?\uE000KATEX_(\d+)(D?)\uE001(\s*<br>)?|<[^<>]*>/g,
            (match, before, index, display, after) => {
                if (index === undefined) return toSource(match);
                const formula = katexOutputs[Number(index)];
                if (!formula) return match;
                return display ? formula.html : (before || '') + formula.html + (after || '');
            });
    }

    /** Limit `>` blockquote nesting to maxDepth. Inside fenced code only the `>` before the fence are quotes. */
    static _limitBlockquoteDepth(md, maxDepth) {
        const lines = [];
        scanLines(md, (line, offset, fence) => {
            const quotes = line.match(/^(?:>\s*)*/)[0].match(/>\s*/g) || [];
            if (fence) quotes.length = Math.min(quotes.length, fence.prefix.split('>').length - 1);
            lines.push(quotes.length > maxDepth ? '> '.repeat(maxDepth) + line.slice(quotes.join('').length) : line);
        });
        return lines.join('\n');
    }

    /** Extract and render LaTeX. Protects fenced/inline code (also an unfinished fence) and "\\$". */
    static _processLatex(md) {
        const katexOutputs = [];
        if (typeof katex === 'undefined' || !md.includes('$')) return { text: md, katexOutputs };

        const slots = [];
        const protect = value => { slots.push(value); return `\uFFFCCD${slots.length - 1}\uFFFC`; };
        let text = md
            .replace(/^(?:[ \t>*+-]|\d{1,9}[.)])*(```+(?=[^`\n]*$)|~~~+)[^\n]*(?:\n[\s\S]*?(?:\n[ \t>]*\1[`~]*[ \t]*$|(?![\s\S]))|(?![\s\S]))/gm, protect)
            // A run of backticks without a partner is skipped as a whole, or a long one would be tried from every position.
            .replace(/(`+)(?!`)(?:([^\n]*?[^`\n])\1(?!`))?/g, (match, mark, code) => code ? protect(match) : match)
            .replace(/\\\$/g, protect);

        const restore = value => value.replace(/\uFFFCCD(\d+)\uFFFC/g, (match, index) => slots[Number(index)] ?? match);
        const render = (protectedTex, display) => {
            const tex = restore(protectedTex);
            const html = cached(formulaCache, MAX_FORMULAS, (display ? 'D' : 'I') + tex, () => {
                try {
                    return katex.renderToString(tex.trim(), {
                        displayMode: display, throwOnError: false, output: 'html', strict: 'ignore', maxSize: 100, errorColor: '#ee7b84'
                    });
                } catch { return null; }
            });
            if (html === null) return null;
            katexOutputs.push({
                html: display ? `<span class="md-katex-display">${html}</span>` : html,
                source: escapeHTML(display ? `$$${tex}$$` : `$${tex}$`)
            });
            return `\uE000KATEX_${katexOutputs.length - 1}${display ? 'D' : ''}\uE001`;
        };
        // $$…$$, then $…$ (not next to a space, so "$5 and $6" stays text).
        text = text
            .replace(/\$\$([\s\S]+?)\$\$/g, (match, tex) => render(tex, true) ?? match)
            .replace(/(^|[^$])\$(?!\$|\s)([^$\n]*[^$\s])\$(?!\$|\d)/g,     // no lookbehind: Safari before 16.4 rejects the whole file
                (match, before, tex) => { const html = render(tex, false); return html == null ? match : before + html; });

        return { text: restore(text), katexOutputs };
    }

    /** Highlight fenced code; tagged blocks also get a language label. Tabs become spaces (canvas text has no tabs). */
    static _highlightCodeBlocks(html) {
        return html.replace(
            /<pre><code(?: class="language-([^"]+)")?>([\s\S]*?)<\/code><\/pre>/g,
            (match, tag, code) => {
                const language = tag ? normalizeCodeLanguage(tag) : '';
                const source = expandTabs(code.replace(/\n$/, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
                    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'));
                const body = typeof hljs === 'undefined' ? escapeHTML(source) : cached(highlightCache, MAX_CODE_BLOCKS, `${language}\n${source}`, () => {
                    if (language === 'text') return escapeHTML(source);
                    try {
                        if (!language) return hljs.highlightAuto(source, CODE_LANGUAGES.map(([id]) => id).filter(id => id !== 'text')).value;
                        return hljs.getLanguage(language) ? hljs.highlight(source, { language }).value : escapeHTML(source);
                    } catch { return escapeHTML(source); }
                });
                const label = tag ? `<span class="md-code-language">${LANGUAGE_NAMES.get(language) || tag}</span>` : '';
                return `<pre>${label}<code class="hljs${language ? ` language-${language}` : ''}">${body}</code></pre>`;
            }
        );
    }

    // ═════════════════════════════════════════════════════
    // Layout and size
    // ═════════════════════════════════════════════════════

    get scale() {
        return this._resizeScale || (this.width > 0 && this.renderWidth > 0 ? this.width / this.renderWidth : 1);
    }

    /** Content, font size or column width changed: lay out again and adopt the new height. */
    _render() {
        this._layout = null;
        this._trustHeight = false;
        this.ensureLayout();
        globalThis.window?.appInstance?.renderer?.markDirty();
    }

    /** Lay out when anything that affects the layout changed (cheap when nothing did). */
    ensureLayout() {
        if (!canLayoutMarkdown()) return null;
        const hasText = Boolean(this.markdownText?.trim());
        const current = this._layout;
        if (hasText) loadMarkdownLibraries();
        const epoch = getFontEpoch() + getLibraryEpoch();
        if (current && current.text === this.markdownText && current.width === this.renderWidth &&
            current.fontSize === this.fontSize && current.epoch === epoch &&
            !current.waiting.some(entry => entry.ready)) return current;
        if (current && this._resizeScale && this._layoutCost > LIVE_REFLOW_BUDGET_MS) return current;
        const started = performance.now();
        const images = new Map();
        const resolveImage = url => {
            if (!url || SPECIAL_IMAGE_SCHEME.test(url) || typeof Image === 'undefined') return null;
            const entry = this._images.get(url) || loadImage(url);
            images.set(url, entry);
            return entry.ready ? entry.image : null;
        };
        const options = { width: this.renderWidth, fontSize: this.fontSize, maxHeight: MAX_LAYOUT_HEIGHT, resolveImage };
        let layout = null, notice = '';
        if (hasText) {
            notice = i18n.t(MarkdownElement.sizeError(this.markdownText));
            if (!notice) {
                try {
                    layout = layoutMarkdown(MarkdownElement.renderToHTML(this.markdownText), options);
                    if (layout.tooLarge) notice = i18n.t('Markdown 內容過長，無法顯示，請縮短或拆成多個。');
                } catch (error) {
                    console.error('[Markdown] layout failed', error);
                    notice = i18n.t('Markdown 無法顯示，請檢查內容。');
                }
            }
        }
        this._renderLimitNotice = Boolean(notice);
        if (notice) layout = layoutMarkdown(`<p>${escapeHTML(notice)}</p>`, options);
        layout ||= { ops: [], tasks: [], height: this.fontSize * 1.6 + 12 };
        const waiting = [...images.values()].filter(entry => !entry.ready);
        Object.assign(layout, { text: this.markdownText, width: this.renderWidth, fontSize: this.fontSize, epoch, waiting });
        this._layout = layout;
        this._images = images;
        this._layoutCost = performance.now() - started;
        this._adoptHeight(layout.height * this.scale);
        return layout;
    }

    _adoptHeight(height) {
        const change = Math.abs(height - this.height);
        // Another computer's fonts may differ by a pixel or two, and web fonts arrive late. Keeping the saved
        // height then avoids meaningless edits on a shared board. The same goes for libraries that are not here yet,
        // and for the font stylesheets of index.html ("print" until they arrive): before them no font is 'loading'.
        if (this._trustHeight && (librariesPending() || document.fonts?.status === 'loading' ||
            document.querySelector?.('link[media="print"]') || change <= Math.max(2, height * 0.03))) return;
        if (change > 0.01) this._setHeight(height);
    }

    _setHeight(height) {
        const corner = this.toWorldPoint(this.x, this.y);
        this.height = height;
        const moved = this.toWorldPoint(this.x, this.y);   // the top-left corner stays put, also when rotated
        this.x += corner.x - moved.x;
        this.y += corner.y - moved.y;
        const app = globalThis.window?.appInstance;
        if (app?.elements?.includes(this)) app._updateConnectedLines?.([this.id]);
    }

    /** Undo / redo: the text was replaced and its height is known. */
    restoreHeight(height) {
        this._setHeight(height);
        this._trustHeight = true;
        globalThis.window?.appInstance?.renderer?.markDirty();
    }

    /** Reflow at a new width and return the resulting height (used while dragging a side or corner). */
    reflow(width) {
        const { scale } = this;
        this.renderWidth = Math.min(MAX_RENDER_WIDTH, Math.max(MIN_RENDER_WIDTH, width / scale));
        this.width = this.renderWidth * scale;
        this._trustHeight = false;
        this.ensureLayout();
        return this.height;
    }

    get minWidth() {
        return MIN_RENDER_WIDTH * this.scale;
    }

    onResizeStart() {
        this._resizeScale = 0;
        this._resizeScale = this.scale;
    }

    onResize(width) {
        this.reflow(width);
    }

    onResizeEnd() {
        const { scale } = this;
        this._resizeScale = 0;
        this.width = this.renderWidth * scale;
        this.ensureLayout();
    }

    captureResizeState() {
        return { renderWidth: this.renderWidth };
    }

    restoreResizeState(state) {
        this._resizeScale = 0;
        this.renderWidth = state.renderWidth;
        this._trustHeight = true;
        this.ensureLayout();
    }

    get taskCount() {
        return this._layout?.tasks.length || 0;
    }

    /** Index of the task-list checkbox at a world point, or -1. */
    hitTestTask(wx, wy) {
        const tasks = this._layout?.tasks;
        if (!tasks?.length) return -1;
        const point = this.toLocalPoint(wx, wy);
        const x = (point.x - this.x) / this.scale, y = (point.y - this.y) / this.scale;
        const slack = this.fontSize * 0.25;
        return tasks.findIndex(task => x >= task.x - slack && x <= task.x + task.size + slack &&
            y >= task.y - slack && y <= task.y + task.size + slack);
    }

    // ═════════════════════════════════════════════════════
    // Draw / serialize
    // ═════════════════════════════════════════════════════

    draw(ctx) {
        const layout = this.ensureLayout();
        if (!layout?.ops.length) return;
        this.applyStyle(ctx);
        ctx.save();
        if (this.rotation) {
            const { x, y } = this.getRotationCenter();
            ctx.translate(x, y);
            ctx.rotate(this.rotation);
            ctx.translate(-x, -y);
        }
        ctx.translate(this.x, this.y);
        ctx.scale(this.scale, this.scale);
        paintMarkdown(ctx, layout, this.getEffectiveColor(this.color));
        ctx.restore();
    }

    /**
     * While the note is being edited on a cloud board, `_sharedDraft` holds the text from before the edit,
     * so the shared document gets the whole edit at once (one undo step) and not every keystroke.
     */
    serialize() {
        return {
            ...super.serialize(),
            markdownText: this.markdownText,
            renderWidth: this.renderWidth,
            fontSize: this.fontSize,
            ...this._sharedDraft
        };
    }

    deserialize(data) {
        super.deserialize(data);
        this.markdownText = data.markdownText || '';
        this.renderWidth = data.renderWidth || 600;   // boards without the field used 600
        this.fontSize = data.fontSize || 15;
        this.autoHeight = true;
        this._resizeScale = 0;
        this._trustHeight = true;
        globalThis.window?.appInstance?.renderer?.markDirty();   // laid out when it is drawn
        return this;
    }

    static fromData(data) {
        return new MarkdownElement(data.x, data.y);
    }
}
