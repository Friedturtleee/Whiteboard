import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyEdit, continueLine, cycleHeading, fenceAt, indentLines, insertBlock, insertCode, insertLink, toggleList, toggleTask, toggleWrap
} from '../js/core/MarkdownEditing.js';
import { MarkdownElement } from '../js/elements/MarkdownElement.js';
import { Transform } from '../js/core/Transform.js';
import { validateWhiteboardElement } from '../js/core/WhiteboardElementValidation.js';

/** '|' marks the caret, or both ends of the selection. */
function run(command, marked, ...rest) {
    const start = marked.indexOf('|');
    const last = marked.lastIndexOf('|');
    const text = marked.replaceAll('|', '');
    const edit = command(text, start, last === start ? start : last - 1, ...rest);
    if (!edit) return null;
    const next = applyEdit(text, edit);
    return edit.start === edit.end ? next.slice(0, edit.start) + '|' + next.slice(edit.start)
        : next.slice(0, edit.start) + '|' + next.slice(edit.start, edit.end) + '|' + next.slice(edit.end);
}

test('bold, italic and code wrap the selection and unwrap it again', () => {
    assert.equal(run(toggleWrap, 'a |word| b', '**'), 'a **|word|** b');
    assert.equal(run(toggleWrap, 'a **|word|** b', '**'), 'a |word| b');
    assert.equal(run(toggleWrap, 'a |**word**| b', '**'), 'a |word| b');
    assert.equal(run(toggleWrap, 'a |word | b', '`'), 'a `|word|`  b');
    assert.equal(run(toggleWrap, 'a **|word|** b', '*'), 'a ***|word|*** b', 'italic must not eat half of a bold marker');
    assert.equal(run(toggleWrap, '|', '$'), '$|$');
});

test('the heading button cycles through sizes', () => {
    assert.equal(run(cycleHeading, 'ti|tle'), '## ti|tle');
    assert.equal(run(cycleHeading, '## ti|tle'), '### ti|tle');
    assert.equal(run(cycleHeading, '### ti|tle'), '# ti|tle');
    assert.equal(run(cycleHeading, '# ti|tle'), 'ti|tle');
});

test('list buttons convert between kinds and toggle off', () => {
    assert.equal(run(toggleList, '|a\nb|', 'ordered'), '|1. a\n2. b|');
    assert.equal(run(toggleList, '|1. a\n2. b|', 'task'), '|- [ ] a\n- [ ] b|');
    assert.equal(run(toggleList, '|- [x] a\n- [ ] b|', 'task'), '|a\nb|');
    assert.equal(run(toggleList, '  x|', 'bullet'), '  - x|');
    assert.equal(run(toggleList, '|a\n\nb|', 'quote'), '|> a\n> \n> b|');
});

test('Tab indents every selected line, Shift+Tab reverses it', () => {
    assert.equal(run(indentLines, 'a|b\nc|d'), '    a|b\n    c|d');
    assert.equal(run(indentLines, '    a|b\n    c|d', true), 'a|b\nc|d');
    assert.equal(run(indentLines, 'ab|'), 'ab  |');
    assert.equal(run(indentLines, '- x|'), '    - x|');
    assert.equal(run(indentLines, 'ab|', true), null);
});

test('Enter continues lists and quotes, ends them on an empty item and keeps code indentation', () => {
    assert.equal(run(continueLine, '- a|'), '- a\n- |');
    assert.equal(run(continueLine, '  9. a|'), '  9. a\n  10. |');
    assert.equal(run(continueLine, '- [x] a|'), '- [x] a\n- [ ] |');
    assert.equal(run(continueLine, '> a|'), '> a\n> |');
    assert.equal(run(continueLine, '- a\n- |'), '- a\n|');
    assert.equal(run(continueLine, '- a\n    - |'), '- a\n- |');
    assert.equal(run(continueLine, 'plain|'), null);
    assert.equal(run(continueLine, '```cpp\n    if (x) {|'), '```cpp\n    if (x) {\n        |');
    assert.equal(run(continueLine, '```\n- a|\n```'), null, 'list markers mean nothing inside code');
});

test('fences are found with their language, also while they are unfinished', () => {
    const text = 'x\n```cpp\nint a;\n```\ny';
    assert.equal(fenceAt(text, text.indexOf('int')).language, 'cpp');
    assert.equal(fenceAt(text, text.length), null);
    assert.equal(fenceAt(text, 0), null);
    assert.equal(fenceAt('~~~py\nx', 7).language, 'py');
});

test('blocks are inserted on their own lines', () => {
    assert.equal(run(insertCode, 'a|', 'cpp'), 'a\n\n```cpp\n|\n```\n\n');
    assert.equal(run(insertCode, '|x = 1|', 'python'), '```python\n|x = 1|\n```\n\n');
    assert.equal(run(insertBlock, 'a\n|\nb', 'T'), 'a\n\nT|\n\nb');
    assert.equal(run(insertLink, '|https://a.b|'), '[|](https://a.b)');
    assert.equal(run(insertLink, '|text|'), '[text](|https://|)');
});

test('ticking a task changes only that box and ignores boxes inside code', () => {
    const text = '- [ ] a\n```\n- [ ] code\n```\n> 1. [x] b\n- [ ]no';
    assert.equal(applyEdit(text, toggleTask(text, 0, 2)), text.replace('- [ ] a', '- [x] a'));
    assert.equal(applyEdit(text, toggleTask(text, 1, 2)), text.replace('[x] b', '[ ] b'));
    assert.equal(toggleTask(text, 0, 3), null, 'never guess when source and rendering disagree');
});

test('a note keeps its text scale and its top edge when a corner is dragged', () => {
    const note = new MarkdownElement(10, 20);
    note.deserialize({ x: 10, y: 20, width: 320, height: 100, renderWidth: 600, fontSize: 15, markdownText: 'x' });
    const transform = new Transform({ renderer: { markDirty() {} } });
    transform.startResize(330, 120, 2, note);
    transform.update(410, 300);
    const info = transform.finish();
    assert.equal(note.width, 400);
    assert.equal(Math.round(note.renderWidth), 750);
    assert.deepEqual([note.x, note.y], [10, 20]);
    assert.equal(info.fromResizeState.renderWidth, 600);
    transform.startResize(410, 120, 5, note);
    transform.update(-1000, 120);
    transform.finish();
    assert.equal(note.renderWidth, 80, 'the column has a minimum width');
});

test('a shared board sees the text from before the edit until the edit is finished', () => {
    const note = new MarkdownElement(0, 0);
    note.markdownText = 'draft';
    note._sharedDraft = { markdownText: 'before', height: 48 };
    assert.equal(note.serialize().markdownText, 'before');
    note._sharedDraft = null;
    assert.equal(note.serialize().markdownText, 'draft');
    assert.ok(validateWhiteboardElement(note.serialize()));
    assert.deepEqual(Object.keys(note.serialize()).filter(key => key.startsWith('_') || key === 'autoHeight'), []);
});
