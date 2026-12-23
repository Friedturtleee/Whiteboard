/** Markdown notes and their editor, and importing Markdown, SVG, HTML and matrices. See also markdown-browser.js. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyEdit, cycleHeading, fenceAt, indentLines, insertTable, toggleList, toggleTask, toggleWrap
} from '../js/core/MarkdownEditing.js';
import { MarkdownElement } from '../js/elements/MarkdownElement.js';
import { createDefaultRegistry } from '../js/import/index.js';
import { analyzeMatrixText } from '../js/import/importers/matrixImporter.js';
import { svgIntrinsicSize } from '../js/import/importers/contentImporters.js';
import { htmlToImportInput } from '../js/import/mediaUtils.js';

/** '|' marks the caret, or both ends of the selection. */
function run(command, marked, ...rest) {
    const start = marked.indexOf('|'), last = marked.lastIndexOf('|');
    const text = marked.replaceAll('|', '');
    const edit = command(text, start, last === start ? start : last - 1, ...rest);
    if (!edit) return null;
    const next = applyEdit(text, edit);
    return edit.start === edit.end ? next.slice(0, edit.start) + '|' + next.slice(edit.start)
        : next.slice(0, edit.start) + '|' + next.slice(edit.start, edit.end) + '|' + next.slice(edit.end);
}

/** The formulas KaTeX gets for a note. */
function formulasIn(markdown) {
    const formulas = [];
    globalThis.katex = { renderToString: tex => { formulas.push(tex); return '<i></i>'; } };
    try { MarkdownElement.renderToHTML(markdown); } finally { delete globalThis.katex; }
    return formulas;
}

function assertFast(action, name) {
    const started = performance.now();
    action();
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 700, `${name}: ${Math.round(elapsed)} ms`);
}

test('escaped dollars and code inside a formula reach KaTeX as written', () => {
    assert.deepEqual(formulasIn('Price $x = \\$5$ now'), ['x = \\$5']);
    assert.deepEqual(formulasIn('$$\n\\text{cost} = \\$6\n$$'), ['\\text{cost} = \\$6']);
    assert.deepEqual(formulasIn('$$a `b` c$$ and `$d$`'), ['a `b` c']);
});

test('a code block in a numbered list ends where it ends', () => {
    const text = '1. ```cpp\n   int $a$;\n   ```\n2. price $b$\n- [ ] task';
    assert.deepEqual(formulasIn(text), ['b']);
    assert.equal(fenceAt(text, text.indexOf('int')).language, 'cpp');
    assert.equal(fenceAt(text, text.length), null);
    assert.equal(applyEdit(text, toggleTask(text, 0, 1)), text.replace('[ ]', '[x]'));
});

test('quotes are limited to five levels, but ">" inside code stays', () => {
    const limit = text => MarkdownElement._limitBlockquoteDepth(text, 5);
    const conflict = '```\n<<<<<<< ours\na\n>>>>>>> theirs\n```';
    assert.equal(limit(conflict), conflict);
    assert.equal(limit(conflict.replace(/^/gm, '> ')), conflict.replace(/^/gm, '> '));
    assert.equal(limit(conflict + '\n>>>>>>> quote'), conflict + '\n> > > > > quote');
    assert.equal(limit('>>>>>>> ```\n>>>>>>> >>a\n>>>>>>> ```'), '> > > > > ```\n> > > > > >>a\n> > > > > ```');
});

test('tabs in code stop at the same column after <, > and &', () => {
    const code = line => MarkdownElement._highlightCodeBlocks(`<pre><code>${line}\n</code></pre>`).match(/hljs">(.*)<\/code>/)[1];
    assert.equal(code('ab\t|'), 'ab  |');
    assert.equal(code('a&lt;\t|'), 'a&lt;  |');
    assert.equal(code('a&amp;&amp;\t|'), 'a&amp;&amp; |');
    assert.equal(code('\t&quot;\t|'), '    &quot;   |');
});

test('commands work on an empty first line', () => {
    assert.equal(run(cycleHeading, '|\nabc'), '## |\nabc');
    assert.equal(run(toggleList, '|\nabc', 'bullet'), '- |\nabc');
    assert.equal(run(toggleList, '|\nabc', 'quote'), '> |\nabc');
    assert.equal(run(indentLines, '|\nabc'), '    |\nabc');
});

test('the heading button leaves blank lines between paragraphs alone', () => {
    assert.equal(run(cycleHeading, '|a\n\nb|'), '|## a\n\n## b|');
    assert.equal(run(cycleHeading, '|\n## a\n\n## b|'), '|\n### a\n\n### b|');
    assert.equal(run(cycleHeading, '|# a\n\n# b|'), '|a\n\nb|');
});

test('marks go around the text of every selected line and come off again', () => {
    for (const [plain, bold] of [
        ['|- a\n- b|', '- |**a**\n- **b**|'],
        ['|a\n\nb|', '|**a**\n\n**b**|'],
        ['|> 1. a \n> 2. [ ] b\n# c|', '> 1. |**a** \n> 2. [ ] **b**\n# **c**|']
    ]) {
        assert.equal(run(toggleWrap, plain, '**'), bold);
        assert.equal(run(toggleWrap, bold, '**').replaceAll('|', ''), plain.replaceAll('|', ''));
    }
    assert.equal(run(toggleWrap, '|- a|\n- b', '**'), '- **|a|**\n- b', 'one whole line keeps its bullet too');
    assert.equal(run(toggleWrap, '|**a**\nb|', '**'), '**a**\n**|b|**', 'only what is not bold yet');
    assert.equal(run(toggleWrap, '|**a**\n**b**|', '*'), '|***a***\n***b***|');
});

test('marks skip code, formulas, tables and rules inside a longer selection', () => {
    const rest = '\n```\ncode\n```\n$$\nx\n$$\n---\n';
    const select = text => toggleWrap(text, 0, text.length, '**');
    assert.equal(applyEdit(`a${rest}b`, select(`a${rest}b`)), `**a**${rest}**b**`);
    const table = '| a |\n| --- |\n| b |';
    assert.equal(select(table), null);
    assert.equal(select('\n\n'), null);
});

test('the table button keeps the selected text', () => {
    assert.equal(run((text, start, end) => insertTable(text, start, end, ['欄位', '說明']), '|hello|'), 'hello\n\n| 欄位 | 說明 |\n| --- | --- |\n|  |  |\n\n'.replace('欄位', '|欄位|'));
});

test('a matrix keeps its empty cells when it is imported as text', () => {
    const rows = text => analyzeMatrixText(text)?.rows;
    assert.deepEqual(rows('\u3000 2 3\n4 5 6\n7 8 9'), [['', '2', '3'], ['4', '5', '6'], ['7', '8', '9']]);
    assert.deepEqual(rows('\u3000 2\n3 4'), [['', '2'], ['3', '4']]);
    assert.deepEqual(rows('1 2\n3 \u3000'), [['1', '2'], ['3', '']]);
    assert.deepEqual(rows('1 2\n\u3000 \u3000\n3 4'), [['1', '2'], ['', ''], ['3', '4']]);
    assert.deepEqual(rows(' 1 2 \n\u00a03 4\u00a0\n5 6\n'), [['1', '2'], ['3', '4'], ['5', '6']], 'other spaces around a line mean nothing');
    assert.deepEqual(rows('2 2\n0 1\n1 0'), [['0', '1'], ['1', '0']], 'a plain header is still dropped');
    assert.deepEqual(htmlToImportInput('<table><tr><td></td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>'),
        { kind: 'text', text: '\t2\n3\t4' });
});

test('indented Chinese paragraphs are text, not a matrix', () => {
    const best = text => createDefaultRegistry().rank({ kind: 'text', text })[0].importer.id;
    assert.equal(best('\u3000\u3000床前明月光\n\u3000\u3000疑是地上霜'), 'text');
    assert.equal(best('\u3000 a b\na 0 1\nb 1 0'), 'matrix');
});

test('an SVG is recognised behind any mix of comments and a doctype', () => {
    const isSvg = text => createDefaultRegistry().get('svg').detect({ kind: 'text', text }) > 0;
    const root = '<svg viewBox="0 0 24 24">';
    assert.ok(isSvg(`<?xml version="1.0"?>\n<!-- a --><!-- b -->\n<!DOCTYPE svg PUBLIC "a" "b" [<!ENTITY c "d">]>\n<!-- e -->${root}</svg>`));
    assert.ok(!isSvg('<!-- a --> hello <svg>'));
    assert.ok(!isSvg('<!-- <svg> -->'));
    assert.deepEqual(svgIntrinsicSize(`<!-- <svg width="9"> -->${root}`), { width: 24, height: 24 });
    assert.deepEqual(svgIntrinsicSize('<svg width="1em" height="100%" viewBox="0 0 30 20">'), { width: 30, height: 20 });
});

test('recognising pasted text takes no longer when the text is hostile', () => {
    const registry = createDefaultRegistry();
    for (const [name, text] of Object.entries({
        comments: '<!-- a -->\n'.repeat(27) + 'hello',
        'blank lines': 'a' + '\n'.repeat(30_000) + 'a',
        spaces: '1' + ' '.repeat(60_000) + '2',
        brackets: '['.repeat(60_000),
        links: '[a]('.repeat(20_000),
        digits: '1'.repeat(60_000) + 'a'
    })) assertFast(() => registry.rank({ kind: 'text', text }), name);
});

test('a hostile note cannot freeze the page', () => {
    assertFast(() => formulasIn('$' + '`'.repeat(30_000) + 'x'.repeat(30_000)), 'backticks');
    assertFast(() => toggleTask(' '.repeat(60_000) + 'x\n- [ ] a', 0, 1), 'spaces');
    assertFast(() => MarkdownElement._limitBlockquoteDepth('~'.repeat(60_000) + '`\n' + '>'.repeat(60_000), 5), 'fence and quotes');
});
