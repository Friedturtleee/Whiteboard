/**
 * Pure text operations behind the Markdown editor (js/app/MarkdownEditor.js).
 * Each command takes (text, start, end) and returns an edit { from, to, insert, start, end }: replace
 * text[from, to) with `insert`, then select [start, end) of the new text. null means "nothing to do".
 */
export const INDENT = '    ';
const LIST_ITEM = /^([ \t]*(?:>[ \t]?)*[ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?/;
const TASK_LINE = /^([ \t]*(?:>[ \t]?)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\][ \t]/;

const lineStart = (text, index) => text.lastIndexOf('\n', index - 1) + 1;
const lineEnd = (text, index) => {
    const end = text.indexOf('\n', index);
    return end < 0 ? text.length : end;
};

/** The whole lines touched by a selection; a line whose first column merely ends the selection is not included. */
function selectedLines(text, start, end) {
    const from = lineStart(text, start);
    const last = end > start && text[end - 1] === '\n' ? end - 1 : end;
    const to = lineEnd(text, last);
    return { from, to, lines: text.slice(from, to).split('\n') };
}

/** The fenced code block around `index`: { open, contentStart, language, languageStart, languageEnd } or null. */
export function fenceAt(text, index) {
    let fence = null, offset = 0;
    for (const line of text.split('\n')) {
        if (offset > index) break;
        const match = line.match(/^([ \t>*+-]*)(`{3,}|~{3,})([^`]*)$/);
        if (match && !fence) {
            const languageStart = offset + match[1].length + match[2].length;
            const language = match[3].trim().split(/\s/)[0] || '';
            fence = { open: offset, mark: match[2], contentStart: offset + line.length + 1, language,
                languageStart, languageEnd: offset + line.length };
        } else if (match && !match[3].trim() && match[2][0] === fence.mark[0] && match[2].length >= fence.mark.length) {
            if (index <= offset + line.length && index >= offset) return null;
            fence = null;
        }
        offset += line.length + 1;
    }
    return fence && index >= fence.contentStart ? fence : null;
}

/** Bold, italic, code, inline math: wrap the selection, or unwrap it when it is wrapped already. */
export function toggleWrap(text, start, end, mark) {
    const size = mark.length;
    const selected = text.slice(start, end);
    const single = mark.length === 1 && mark === '*';
    const isWrapped = (from, to) => text.slice(from - size, from) === mark && text.slice(to, to + size) === mark &&
        !(single && text[from - 2] === '*' && text[from - 3] !== '*');
    if (isWrapped(start, end)) {
        return { from: start - size, to: end + size, insert: selected, start: start - size, end: end - size };
    }
    if (selected.length >= size * 2 && selected.startsWith(mark) && selected.endsWith(mark) &&
        !(single && selected.startsWith('**') && !selected.startsWith('***'))) {
        const inner = selected.slice(size, -size);
        return { from: start, to: end, insert: inner, start, end: start + inner.length };
    }
    // Markers must touch the text, so spaces at the edges of the selection stay outside.
    const lead = selected.length - selected.trimStart().length;
    const tail = selected.trim() ? selected.length - selected.trimEnd().length : 0;
    const from = selected.trim() ? start + lead : start, to = end - tail;
    return { from, to, insert: mark + text.slice(from, to) + mark, start: from + size, end: to + size };
}

/** Heading button: normal → ## → ### → # → normal, for the current line(s). */
export function cycleHeading(text, start, end) {
    const { from, to, lines } = selectedLines(text, start, end);
    const level = lines[0].match(/^(#{1,6})[ \t]+/)?.[1].length || 0;
    const next = { 0: '## ', 2: '### ', 3: '# ' }[level] ?? '';
    const insert = lines.map(line => next + line.replace(/^#{1,6}[ \t]+/, '')).join('\n');
    if (lines.length > 1) return { from, to, insert, start: from, end: from + insert.length };
    const caret = Math.max(from + next.length, end + insert.length - (to - from));
    return { from, to, insert, start: caret, end: caret };
}

/** kind: 'bullet' | 'ordered' | 'task' | 'quote'. Applying the same kind again removes the marker. */
export function toggleList(text, start, end, kind) {
    const { from, to, lines } = selectedLines(text, start, end);
    const used = lines.filter(line => line.trim());
    const kindOf = line => {
        if (kind === 'quote') return /^[ \t]*>/.test(line) ? 'quote' : '';
        const match = line.match(LIST_ITEM);
        return !match ? '' : match[6] ? 'task' : match[2] ? 'bullet' : 'ordered';
    };
    const remove = used.length > 0 && used.every(line => kindOf(line) === kind);
    let number = 1;
    const insert = lines.map(line => {
        if (!line.trim() && lines.length > 1 && kind !== 'quote') return line;
        const indent = line.match(/^[ \t]*/)[0];
        if (kind === 'quote') return remove ? line.replace(/^([ \t]*)>[ \t]?/, '$1') : `${indent}> ${line.slice(indent.length)}`;
        const content = line.replace(LIST_ITEM, '$1').slice(indent.length);
        if (remove) return indent + content;
        return indent + { bullet: '- ', ordered: `${number++}. `, task: '- [ ] ' }[kind] + content;
    }).join('\n');
    if (lines.length > 1) return { from, to, insert, start: from, end: from + insert.length };
    const caret = Math.max(from, end + insert.length - (to - from));
    return { from, to, insert, start: caret, end: caret };
}

/** Tab / Shift+Tab. A caret in plain text gets spaces up to the next stop; list items and selections move as lines. */
export function indentLines(text, start, end, outdent = false) {
    const { from, to, lines } = selectedLines(text, start, end);
    if (!outdent && start === end && !LIST_ITEM.test(lines[0])) {
        const insert = ' '.repeat(INDENT.length - (start - from) % INDENT.length);
        return { from: start, to: end, insert, start: start + insert.length, end: start + insert.length };
    }
    const changed = lines.map(line => outdent ? line.replace(/^(?: {1,4}|\t)/, '') : line.trim() ? INDENT + line : line);
    const insert = changed.join('\n');
    if (insert === text.slice(from, to)) return null;
    const shift = changed[0].length - lines[0].length;
    if (start === end) {
        const caret = Math.max(from, start + shift);
        return { from, to, insert, start: caret, end: caret };
    }
    return { from, to, insert, start: Math.max(from, start + shift), end: Math.max(from, end + insert.length - (to - from)) };
}

/** Enter: continue lists and quotes (an empty item ends them), keep the indentation inside code. */
export function continueLine(text, start, end) {
    const from = lineStart(text, start);
    const line = text.slice(from, start);
    const insertText = insert => ({ from: start, to: end, insert, start: start + insert.length, end: start + insert.length });
    if (fenceAt(text, start)) {
        const indent = line.match(/^[ \t]*/)[0] + (/[{(\[:]\s*$/.test(line) ? INDENT : '');
        return indent ? insertText('\n' + indent) : null;
    }
    const item = line.match(LIST_ITEM);
    const quote = !item && line.match(/^[ \t]*(?:>[ \t]?)+/);
    if (!item && !quote) return null;
    const prefix = item ? item[0] : quote[0];
    if (start === end && line.length === prefix.length && !text.slice(start, lineEnd(text, start)).trim()) {
        const outer = item ? item[1].replace(/(?: {1,4}|\t)$/, '') : '';
        const nested = item && outer !== item[1] && !outer.includes('>');
        const insert = nested ? prefix.replace(item[1], outer) : item && item[1].includes('>') ? item[1] : '';
        return { from, to: end, insert, start: from + insert.length, end: from + insert.length };
    }
    if (line.length < prefix.length) return null;
    if (quote) return insertText('\n' + prefix);
    const marker = item[2] || `${Number(item[3]) + 1}${item[4]}`;
    return insertText('\n' + item[1] + marker + item[5] + (item[6] ? '[ ] ' : ''));
}

/** Insert a block on its own lines. `select` = [offset, length] inside `block`. */
export function insertBlock(text, start, end, block, select = [block.length, 0]) {
    const before = text.slice(0, start), after = text.slice(end);
    const lead = !before.trim() || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const tail = !after.trim() ? '\n\n' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
    const position = start + lead.length + select[0];
    return { from: start, to: end, insert: lead + block + tail, start: position, end: position + select[1] };
}

export function insertCode(text, start, end, language) {
    const code = text.slice(start, end).replace(/^\n+|\n+$/g, '');
    const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`{3,}/g)].map(match => match[0].length + 1)));
    const open = `${fence}${language}\n`;
    return insertBlock(text, start, end, `${open}${code}\n${fence}`, [open.length, code.length]);
}

export function insertTable(text, start, end) {
    return insertBlock(text, start, end, '| 欄位 | 說明 |\n| --- | --- |\n|  |  |', [2, 2]);
}

export function insertMathBlock(text, start, end) {
    const formula = text.slice(start, end).trim();
    return insertBlock(text, start, end, `$$\n${formula}\n$$`, [3, formula.length]);
}

/** Link: the selection becomes the label, or the address when it looks like one. */
export function insertLink(text, start, end) {
    const selected = text.slice(start, end);
    if (/^https?:\/\/\S+$/.test(selected)) {
        return { from: start, to: end, insert: `[](${selected})`, start: start + 1, end: start + 1 };
    }
    const caret = start + 1 + selected.length;
    return selected
        ? { from: start, to: end, insert: `[${selected}](https://)`, start: caret + 2, end: caret + 10 }
        : { from: start, to: end, insert: '[](https://)', start: caret, end: caret };
}

/** Flip the n-th task-list checkbox. Returns an edit, or null when the source does not match `total` boxes. */
export function toggleTask(text, index, total) {
    const boxes = [];
    let offset = 0, fence = '';
    for (const line of text.split('\n')) {
        const mark = line.match(/^[ \t>*+-]*(`{3,}|~{3,})([^`]*)$/);
        if (mark && !fence) fence = mark[1];
        else if (mark && !mark[2].trim() && mark[1][0] === fence[0] && mark[1].length >= fence.length) fence = '';
        else if (!fence) {
            const task = line.match(TASK_LINE);
            if (task) boxes.push({ at: offset + task[1].length + 1, checked: task[2] !== ' ' });
        }
        offset += line.length + 1;
    }
    const box = boxes[index];
    if (!box || boxes.length !== total) return null;
    return { from: box.at, to: box.at + 1, insert: box.checked ? ' ' : 'x', start: box.at + 1, end: box.at + 1 };
}

export const applyEdit = (text, edit) => text.slice(0, edit.from) + edit.insert + text.slice(edit.to);

// ── HTML → Markdown (pasting a problem statement) ─────────────────────────────

const RICH_SELECTOR = 'h1, h2, h3, h4, h5, h6, ul, ol, table, pre, blockquote, strong, b, em, i, code, a[href], sub, sup, ' +
    '.katex, .MathJax, mjx-container, script[type^="math/tex"]';
const SKIPPED = new Set(['STYLE', 'NOSCRIPT', 'TEMPLATE', 'BUTTON', 'INPUT', 'SVG', 'IMG', 'IFRAME', 'OBJECT', 'HEAD', 'TITLE']);
const BLOCKS = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'DL', 'DT', 'DD', 'FIGURE', 'DETAILS', 'SUMMARY', 'CENTER']);

function convertNode(node) {
    if (node.nodeType === 3) {
        // Codeforces writes formulas as $$$x$$$
        return node.data.replace(/[ \t\r\n\f]+/g, ' ').replace(/\${3}([^$]+)\${3}/g, (_, tex) => `$${tex.trim()}$`);
    }
    if (node.nodeType !== 1) return '';
    const tag = node.tagName.toUpperCase();
    if (tag === 'SCRIPT') {
        const type = node.getAttribute('type') || '';
        if (!type.startsWith('math/tex')) return '';
        return type.includes('display') ? `\n\n$$\n${node.textContent.trim()}\n$$\n\n` : `$${node.textContent.trim()}$`;
    }
    if (SKIPPED.has(tag)) return '';
    const classes = node.classList;
    const formula = classes.contains('katex-display') || classes.contains('katex')
        ? node.querySelector('annotation[encoding="application/x-tex"]')?.textContent.trim() : '';
    if (formula) return classes.contains('katex-display') ? `\n\n$$\n${formula}\n$$\n\n` : `$${formula}$`;
    if (classes.contains('MathJax_Preview') || (classes.contains('MathJax') &&
        node.parentElement?.querySelector('script[type^="math/tex"]'))) return '';
    if (tag === 'PRE') {
        const copy = node.cloneNode(true);
        for (const br of copy.querySelectorAll('br')) br.replaceWith('\n');
        // Codeforces wraps every line of a sample in its own <div>.
        for (const row of copy.querySelectorAll('div')) row.append('\n');
        const language = /(?:language|lang)-([\w+#-]+)/.exec(`${node.className} ${node.querySelector('code')?.className || ''}`)?.[1] || '';
        const code = copy.textContent.replace(/\r/g, '').replace(/^\n+|\s+$/g, '');
        const fence = code.includes('```') ? '~~~~' : '```';
        return code ? `\n\n${fence}${language}\n${code}\n${fence}\n\n` : '';
    }
    if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP' || tag === 'TT') {
        const code = node.textContent.replace(/\s+/g, ' ').trim();
        return code ? (code.includes('`') ? `\`\` ${code} \`\`` : `\`${code}\``) : '';
    }
    if (tag === 'TABLE') {
        const rows = [...node.querySelectorAll('tr')].map(row => [...row.children]
            .map(cell => convertChildren(cell).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim()));
        const columns = Math.max(0, ...rows.map(row => row.length));
        if (!columns) return '';
        const line = row => `| ${Array.from({ length: columns }, (_, index) => row[index] || '').join(' | ')} |`;
        return `\n\n${[line(rows[0]), line(Array(columns).fill('---')), ...rows.slice(1).map(line)].join('\n')}\n\n`;
    }
    if (tag === 'UL' || tag === 'OL') {
        let number = tag === 'OL' ? node.start || 1 : 0;
        const items = [...node.children].filter(item => item.tagName === 'LI').map(item => {
            const marker = tag === 'OL' ? `${number++}. ` : '- ';
            return marker + convertChildren(item).trim().replace(/\n{2,}(?=\s*(?:[-*+]|\d+\.) )/g, '\n')
                .replace(/\n(?=[^\n])/g, '\n' + ' '.repeat(marker.length));
        });
        return `\n\n${items.join('\n')}\n\n`;
    }
    if (tag === 'BR') return '\n';
    if (tag === 'HR') return '\n\n---\n\n';
    const content = convertChildren(node);
    const inline = (mark, closing = mark) => {
        const text = content.trim();
        if (!text || text.includes('\n')) return content;
        return `${/^\s/.test(content) ? ' ' : ''}${mark}${text}${closing}${/\s$/.test(content) ? ' ' : ''}`;
    };
    if (/^H[1-6]$/.test(tag)) {
        const title = content.replace(/\s+/g, ' ').trim();
        return title ? `\n\n${'#'.repeat(Number(tag[1]))} ${title}\n\n` : '';
    }
    // Google Docs wraps the whole clipboard in <b style="font-weight:normal">
    if (tag === 'STRONG' || tag === 'B') return content.includes('**') || node.style?.fontWeight === 'normal' ? content : inline('**');
    if (tag === 'EM' || tag === 'I') return content.includes('*') ? content : inline('*');
    if (tag === 'DEL' || tag === 'S') return inline('~~');
    if (tag === 'SUP') return /^[\w+-]+$/.test(content.trim()) ? `^${content.trim()}` : content;
    if (tag === 'SUB') return /^[\w+-]+$/.test(content.trim()) ? `_${content.trim()}` : content;
    if (tag === 'A') {
        const href = node.getAttribute('href') || '';
        return /^https?:\/\/[^\s()<>]+$/i.test(href) && content.trim() ? inline('[', `](${href})`) : content;
    }
    if (tag === 'BLOCKQUOTE') return `\n\n${content.trim().replace(/\n{3,}/g, '\n\n').replace(/^/gm, '> ')}\n\n`;
    return BLOCKS.has(tag) ? `\n\n${content.trim()}\n\n` : content;
}

function convertChildren(node) {
    let out = '';
    for (const child of node.childNodes) out += convertNode(child);
    return out;
}

/** Convert a parsed (inert) HTML document; '' when it has no formatting worth keeping (e.g. code from an IDE). */
export function htmlToMarkdown(body) {
    if (!body?.querySelector?.(RICH_SELECTOR)) return '';
    // Trim stray spaces, but leave fenced code exactly as it was.
    return convertChildren(body).split(/(^(?:```|~~~~)[^\n]*\n[\s\S]*?\n(?:```|~~~~)$)/m)
        .map((part, index) => index % 2 ? part : part.replace(/[ \t]+$/gm, '').replace(/^ (?! )/gm, '').replace(/\n{3,}/g, '\n\n'))
        .join('').trim();
}
