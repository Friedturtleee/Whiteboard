import assert from 'node:assert/strict';

/** Markdown layout, the editor and SVG import, where only a browser can tell. Leaves the board empty. */
export async function checkMarkdown(page) {
    const result = await page.evaluate(async () => {
        const { MarkdownElement } = await import('/js/elements/MarkdownElement.js');
        const { MermaidElement } = await import('/js/elements/MermaidElement.js');
        const { layoutMarkdown } = await import('/js/elements/MarkdownLayout.js');
        const app = window.__whiteboard, checks = {};
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        const waitFor = async done => { for (let i = 0; i < 100 && !done(); i++) await wait(50); return done(); };
        const clear = () => { app.elements = []; app.selectionManager.clear(); app.history.clear(); };
        clear();

        // More images than the shared cache holds: each is loaded once, and all of them stay.
        const { marked } = window, NativeImage = window.Image;
        let created = 0;
        window.Image = function () { created++; return new NativeImage(); };
        window.marked = { Renderer: class {}, parse: (text, { renderer }) => text.split(' ').map(url => renderer.image(url, null, 'alt')).join('') };
        try {
            const urls = from => Array.from({ length: 50 }, (_, index) => `${location.origin}/icon.svg?check=${from + index}`).join(' ');
            const notes = [new MarkdownElement(0, 0, urls(0)), new MarkdownElement(20, 20, urls(50))];
            app.elements.push(...notes);
            app.renderer.markDirty();
            const shown = () => notes.reduce((sum, note) => sum + note._layout.ops.filter(op => op.kind === 'image').length, 0);
            checks.imagesShown = await waitFor(() => shown() === 100);
            const layout = notes[0]._layout;
            await wait(200);
            checks.imagesSettle = created === 100 && notes[0]._layout === layout;
        } finally {
            window.Image = NativeImage;
            if (marked) window.marked = marked; else delete window.marked;
            clear();
        }

        // Full-width spaces are drawn where the browser put them.
        const runs = html => layoutMarkdown(html, { width: 420, fontSize: 15, maxHeight: 1e5 }).ops.map(op => op.text);
        checks.fullWidthSpaces = runs('<p>\u3000\u3000甲</p>')[0] === '\u3000\u3000甲' &&
            runs('<p><b>甲</b>\u3000乙</p>')[1] === '\u3000乙' && runs('<p>\n a  b \n</p>')[0] === 'a b';

        // Opening a note and closing it again is no edit, whatever its line ends are.
        checks.untouched = ['# A\nb\n', '# A\r\nb\r\nc', '\n# A'].every(text => {
            clear();
            const note = new MarkdownElement(0, 0, text);
            app.elements.push(note);
            app.history.redoStack.push({ undo() {}, redo() {} });
            app._showMarkdownDialog(note);
            app._markdownDialogConfirm();
            return note.markdownText === text && !app.history.undoStack.length && app.history.redoStack.length === 1;
        });

        // Pasted HTML: only the text around code is tidied.
        const { htmlToMarkdown } = await import('/js/core/MarkdownEditing.js');
        const toMarkdown = html => htmlToMarkdown(new DOMParser().parseFromString(html, 'text/html').body);
        checks.pastedCode = toMarkdown('<p>a </p><p> </p><ul><li>b<pre>x  \n```\n\n\n\ny</pre></li></ul><p>c</p>') ===
            'a\n\n- b\n\n  ~~~~\n  x  \n  ```\n\n\n\n  y\n  ~~~~\n\nc';
        const started = performance.now();
        toMarkdown('<ul><li>a' + '<br>'.repeat(3000) + 'b</li></ul>' + '<br>```x'.repeat(20000));
        checks.pasteIsFast = performance.now() - started < 1500;

        // SVG markup from a web page has no namespaces and still becomes a picture, without its active parts.
        const inline = '<svg viewBox="0 0 40 20" onload="x()"><script>x()<' + '/script><path id="a" d="M0 0h9v9z"/><use xlink:href="#a"/>' +
            '<use xlink:href="https://tracker.example/a#a"/><g style="fill:url( \'https://tracker.example/b#a\')">a&nbsp;b</g></svg>';
        const picture = new MermaidElement(0, 0, inline);
        checks.inlineSvg = await waitFor(() => Boolean(picture.img?.complete && picture.img.width));
        checks.inlineSvgIsSafe = !/script|onload|tracker/.test(picture.svgString) && picture.svgString.includes('xlink:href="#a"');
        checks.oneSvgOnly = !new MermaidElement(0, 0, `${inline}${inline}`).svgString && !new MermaidElement(0, 0, `<p>${inline}</p>`).svgString;

        // Imported HTML: its text comes before its icons, and tables keep empty cells.
        const icon = '<button><svg viewBox="0 0 16 16"><title>Copy</title><path d="M0 0h9v9z"/></svg></button>';
        const importHtml = async html => {
            clear();
            await window.CPWhiteboard.import({ kind: 'html', html });
            return app.elements[0];
        };
        checks.textBeforeIcon = (await importHtml(`<div>3 2<br>1 2<br>2 3 ${icon}</div>`)).type === 'graph';
        checks.svgWithoutText = (await importHtml(`<div>${icon}</div>`)).type === 'mermaid';
        checks.tableCells = JSON.stringify((await importHtml('<table>\n <tr>\n  <td></td>\n  <td>a</td>\n </tr>\n <tr>\n  <td>b</td>\n  <td>1</td>\n </tr>\n</table>')).data) === '[["","a"],["b","1"]]';
        clear();
        return checks;
    });
    assert.deepEqual(Object.keys(result).filter(name => result[name] !== true), [], 'Markdown and SVG checks: ' + JSON.stringify(result));
}
