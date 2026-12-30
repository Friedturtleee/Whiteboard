import assert from 'node:assert/strict';

const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Longer than the autosave delay (js/app/constants.js), so a pending save has been written. */
const SAVE_MS = 1500;

/** Two fingers keep the selection, a tap clicks nothing that comes up under it, and a finger that rests opens the menu. */
async function checkTouch(page, touch, settle) {
    await page.evaluate(async () => {
        const { MatrixElement } = await import('/js/elements/MatrixElement.js');
        const app = window.__whiteboard, matrix = new MatrixElement(300, 200);
        matrix.setFromText('1 2 3 4');
        app.toolbar.setTool('select'); app.elements = [matrix]; app.layerManager._reindex();
        app.camera.x = app.camera.y = 0; app.camera.zoom = 1;
        app.selectionManager.select(matrix);
        matrix.selectedCells = new Set(['0,1', '0,2']);
        matrix._activeCellKey = '0,2';
        app._refreshUI();
    });
    const cells = () => page.evaluate(() => { const app = window.__whiteboard; return [app.selectionManager.selectedElements.length, [...app.elements[0].selectedCells].join(' ')]; });
    for (const [x, y] of [[331, 231], [500, 500]]) {             // on another cell, and on the empty board
        await touch('touchStart', [[1, x, y]]);
        await touch('touchStart', [[1, x, y], [2, 700, 500]]);
        await touch('touchMove', [[1, x - 10, y], [2, 720, 500]]);
        await touch('touchEnd', [[2, 720, 500]]);
        await touch('touchEnd', []);
        await settle(60);
        assert.deepEqual(await cells(), [1, '0,1 0,2'], 'two fingers only move the board');
        await page.evaluate(() => { const { camera } = window.__whiteboard; camera.x = camera.y = 0; camera.zoom = 1; });
    }
    await touch('touchStart', [[1, 331, 231]]);
    await page.waitForFunction(() => document.getElementById('context-menu').style.display === 'block');
    await touch('touchEnd', []);
    await settle(100);
    assert.equal(await page.$eval('#context-menu', menu => menu.style.display), 'block', 'the menu stays when the finger is lifted');
    await page.evaluate(() => window.__whiteboard._hideContextMenu());

    // A long press or a touch the system takes away is no click on the tree node under it.
    const [nodeX, nodeY] = await page.evaluate(async () => {
        const { TreeElement } = await import('/js/tree/TreeElement.js');
        const app = window.__whiteboard, tree = new TreeElement(300, 200), box = app.canvas.getBoundingClientRect();
        tree.treeType = 'bst';
        tree.buildFromText('8 3 10', 'values');
        app.elements = [tree]; app.layerManager._reindex(); app.selectionManager.clear(); app._refreshUI();
        const { offsetX, offsetY } = tree._getCurrentOffsets(), point = app.camera.worldToScreen(tree.root.x + offsetX, tree.root.y + offsetY);
        return [box.left + point.x, box.top + point.y];
    });
    const isMarked = () => page.evaluate(() => Boolean(window.__whiteboard.elements[0].root.meta?.selected));
    await touch('touchStart', [[1, nodeX, nodeY]]);
    assert.equal(await isMarked(), true);
    await touch('touchCancel', []);
    assert.equal(await isMarked(), false);
    await touch('touchStart', [[1, nodeX, nodeY]]);
    await page.waitForFunction(() => document.getElementById('context-menu').style.display === 'block');
    await touch('touchEnd', []);
    assert.equal(await isMarked(), false);
    await page.evaluate(() => window.__whiteboard._hideContextMenu());

    const clicked = await page.evaluateHandle(() => { const list = []; document.addEventListener('click', event => list.push(event.target.className || event.target.tagName), true); return list; });
    for (const tool of ['markdown', 'graph']) {
        await page.evaluate(tool => window.__whiteboard.toolbar.setTool(tool), tool);
        await touch('touchStart', [[1, 800, 300]]);
        await touch('touchEnd', []);
        await page.waitForSelector('.side-panel');
        await settle(100);
        assert.deepEqual(await clicked.jsonValue(), [], `the tap that opens the panel presses nothing in it (${tool})`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('.side-panel'));
    }

    // On a phone the sheet with the properties folds when it would hide what was just made.
    await page.setViewport({ width: 390, height: 780, hasTouch: true });
    const fold = await page.evaluate(async () => {
        const { ShapeElement } = await import('/js/elements/ShapeElement.js');
        const app = window.__whiteboard, panel = document.getElementById('property-panel'), result = [];
        const add = (y, id) => { const shape = Object.assign(new ShapeElement('rectangle', 60, y, 80, 60), { id }); app.elements.push(shape); app.selectionManager.select(shape); app._refreshUI(); };
        app.camera.x = app.camera.y = 0; app.camera.zoom = 1;
        if (panel.classList.contains('collapsed')) document.getElementById('toggle-properties').click();
        for (const [y, id] of [[150, 'high'], [650, 'low']]) { add(y, id); result.push(panel.classList.contains('collapsed')); }
        document.getElementById('toggle-properties').click();
        app._refreshUI();
        return [...result, panel.classList.contains('collapsed')];
    });
    assert.deepEqual(fold, [false, true, false], 'opened by hand it stays open');
}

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
        await checkTouch(page, touch, settle);

        // A click on another board while a name is being typed keeps the name and opens that board.
        await page.setViewport({ width: 1000, height: 700, hasTouch: true });
        await page.evaluate(() => window.__whiteboard._addLocalBoard());
        const boards = () => page.evaluate(() => { const { localBoards } = window.__whiteboard; return [localBoards.current, ...localBoards.list()].map(board => window.__whiteboard._boardTitle(board)); });
        const entry = async text => (await page.evaluateHandle(text => [...document.querySelectorAll('#boards-menu button')].find(button => button.textContent.includes(text)), text)).click();
        const [added, other] = await boards();
        await page.click('#btn-boards');
        await entry('edit');                     // the icon of "rename"
        await page.keyboard.type('graphs');
        await entry('edit');                     // once more: goes on with the new name
        await page.keyboard.press('End');
        await page.keyboard.type(' 2');
        await entry(other);
        await page.waitForFunction(added => window.__whiteboard._boardTitle() !== added, {}, 'graphs 2');
        assert.deepEqual(await boards(), [other, other, 'graphs 2'], `renamed from ${added}`);
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
    }
}
