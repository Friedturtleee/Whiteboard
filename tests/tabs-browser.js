import assert from 'node:assert/strict';

const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Longer than the autosave delay (js/app/constants.js), so a pending save has been written. */
const SAVE_MS = 1500;

/** The same board in two tabs, and gestures that end outside the canvas. Uses its own storage. */
export async function checkTabs(browser, url) {
    const context = await browser.createBrowserContext();
    const errors = [];
    const ready = async page => {
        await page.waitForFunction(() => Boolean(window.__whiteboard), { timeout: 15000 });
        await page.waitForFunction(() => !document.getElementById('loading-screen')?.getClientRects().length, { timeout: 15000 });
    };
    const openTab = async () => {
        const page = await context.newPage();
        page.on('pageerror', error => errors.push(error));
        page.on('dialog', dialog => dialog.dismiss());
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await ready(page);
        return page;
    };
    const add = (page, id, x, flush = false) => page.evaluate(async (id, x, flush) => {
        const { ShapeElement } = await import('/js/elements/ShapeElement.js');
        const app = window.__whiteboard, element = Object.assign(new ShapeElement('rectangle', x, 0, 80, 60), { id });
        app.elements.push(element);
        app.layerManager._reindex();
        app.history.pushAdd(app, element);
        if (flush) app._flushAutosave();
    }, id, x, flush);
    const ids = page => page.evaluate(() => window.__whiteboard.elements.map(element => element.id).join(' '));
    const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem(window.__whiteboard.autosaveKey)).elements);
    try {
        const first = await openTab();
        await add(first, 'base', 0, true);
        const second = await openTab();
        assert.equal(await ids(second), 'base');

        // The first tab saves while the second one still has unsaved work.
        await add(second, 'mine', 100);
        await add(first, 'theirs', 200, true);
        await settle(SAVE_MS);
        await add(second, 'more', 300);
        await settle(SAVE_MS);
        for (const page of [first, second]) {
            assert.deepEqual((await ids(page)).split(' ').sort(), ['base', 'mine', 'more', 'theirs'], 'Both tabs must show the work of both.');
        }
        await second.evaluate(() => window.__whiteboard.history.undo());
        assert.deepEqual((await ids(second)).split(' ').sort(), ['base', 'mine', 'theirs'], 'Undo must keep working after a merge.');
        await settle(SAVE_MS);

        // Closing a tab with an open editor must not bring back its older board.
        await first.evaluate(() => {
            const app = window.__whiteboard;
            app._startTextEditing(app._createOffsetCopy({ type: 'text', id: 'x', x: 0, y: 0, width: 60, height: 30, text: 'abc' }, 0, 0));
        });
        await add(second, 'late', 400, true);
        await first.close();
        await settle(300);
        assert.ok((await stored(second)).some(element => element.id === 'late'), 'Closing the other tab must not remove newer work.');

        // Ctrl+K inserts a link while writing Markdown instead of opening the command palette.
        const page = second;
        await page.bringToFront();
        await page.evaluate(async () => {
            const { MarkdownElement } = await import('/js/elements/MarkdownElement.js');
            const app = window.__whiteboard, note = new MarkdownElement(100, 100);
            note.markdownText = 'see ';
            app.elements.push(note);
            app._showMarkdownDialog(note);
        });
        await page.focus('.markdown-panel textarea');
        await page.keyboard.down('Control');
        await page.keyboard.press('k');
        await page.keyboard.up('Control');
        assert.equal(await page.$('.command-palette'), null);
        assert.match(await page.$eval('.markdown-panel textarea', field => field.value), /^see \[\]\(/);
        await page.keyboard.press('Escape');

        // A pinch whose first finger is lifted over the toolbar.
        await page.setViewport({ width: 1000, height: 700, hasTouch: true });       // may reload the page
        await settle(300);
        await ready(page);
        const cdp = await page.createCDPSession();
        const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([id, x, y]) => ({ id, x, y })) });
        const [x, y] = await page.$eval('#toolbar', bar => { const box = bar.getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; });
        await touch('touchStart', [[1, 400, 400]]);
        await touch('touchStart', [[1, 400, 400], [2, 600, 400]]);
        assert.equal(await page.evaluate(() => Boolean(window.__whiteboard._pinch)), true);
        await touch('touchMove', [[1, (400 + x) / 2, (400 + y) / 2], [2, 600, 400]]);
        await touch('touchMove', [[1, x, y], [2, 600, 400]]);
        await touch('touchEnd', [[2, 600, 400]]);
        await touch('touchEnd', []);
        await settle(100);
        assert.deepEqual(await page.evaluate(() => [window.__whiteboard._pointers.size, Boolean(window.__whiteboard._pinch)]), [0, false],
            'Every lifted finger must be forgotten, or one finger could no longer draw.');
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
    }
}
