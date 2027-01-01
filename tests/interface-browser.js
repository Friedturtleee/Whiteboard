import assert from 'node:assert/strict';
import { translateText } from '../js/ui/I18n.js';

const fillInput = (page, selector, text) => page.$eval(selector, (input, value) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
}, text);

/** Reproduce canvas gestures, modal retries, and constrained window layouts. */
export async function checkInterface(page) {
    const fill = (selector, text) => fillInput(page, selector, text);
    await page.setViewport({ width: 1000, height: 700 });
    await page.evaluate(() => window.__whiteboard.layerPanel.setOpen(false));
    const locale = await page.evaluate(() => document.documentElement.lang);
    const translated = value => translateText(value, locale);
    assert.equal(await page.$eval('#settings-language option[value=\"zh-TW\"]', element => element.textContent),
        translated('繁體中文'));
    for (const [selector, label] of [
        ['#btn-undo', '復原'],
        ['#btn-redo', '取消復原'],
        ['#btn-export-json', '匯出 JSON'],
        ['#btn-import-json', '匯入 JSON'],
        ['#btn-export-png', '匯出 PNG'],
        ['#btn-cloud-boards', '雲端白板與分享'],
        ['#btn-settings', '設定'],
        ['[data-tool="select"]', '選取'],
        ['[data-tool="pan"]', '平移'],
        ['[data-tool="rectangle"]', '矩形'],
        ['[data-tool="circle"]', '圓形'],
        ['[data-tool="line"]', '線段'],
        ['[data-tool="arrow"]', '箭頭'],
        ['[data-tool="text"]', '文字'],
        ['[data-tool="markdown"]', 'Markdown'],
        ['[data-tool="pen"]', '畫筆'],
        ['[data-tool="matrix"]', '矩陣'],
        ['[data-tool="stack"]', '堆疊'],
        ['[data-tool="queue"]', '佇列'],
        ['[data-tool="graph"]', '圖 / 樹'],
        ['#btn-import', '匯入'],
        ['#btn-zoom-out', '縮小'],
        ['#zoom-display', '重置縮放為 100%'],
        ['#btn-zoom-in', '放大'],
        ['#btn-fit-view', '顯示全部'],
        ['#toggle-layers', '展開圖層']
    ]) {
        assert.equal(await page.$eval(selector, element => element.getAttribute('aria-label')), translated(label),
            `${selector} must have a localized accessible name`);
    }
    const alternateLocale = locale === 'zh-TW' ? 'en' : 'zh-TW';
    const languageLabels = [
        ['#btn-fit-view', '顯示全部'],
        ['[data-tool="select"]', '選取'],
        ['#btn-settings', '設定'],
        ['#prop-x', 'X 位置']
    ];
    const setLanguage = language => page.evaluate(value => {
        const selector = document.getElementById('settings-language');
        selector.value = value;
        selector.dispatchEvent(new Event('change', { bubbles: true }));
    }, language);
    await page.evaluate(async () => {
        const { ShapeElement } = await import('/js/elements/ShapeElement.js');
        const app = window.__whiteboard;
        const layer = new ShapeElement('rectangle', 20, 20);
        layer.label = '設定';
        app.elements.push(layer);
        app.layerManager._reindex();
        app.layerPanel.setOpen(true);
    });
    const userLayerName = await page.$eval('.layer-name', element => element.textContent);
    const layerActionNames = [
        ['.layer-visibility', '圖層可見 '],
        ['.layer-lock', '圖層鎖定 ']
    ];
    for (const [selector, prefix] of layerActionNames) {
        assert.equal(await page.$eval(selector, element => element.getAttribute('aria-label')),
            translateText(prefix + userLayerName, locale));
    }
    assert.equal(await page.$eval('.layer-name', element => element.getAttribute('title')), userLayerName);
    await setLanguage(alternateLocale);
    assert.equal(await page.evaluate(() => document.documentElement.lang), alternateLocale);
    for (const [selector, label] of languageLabels) {
        assert.equal(await page.$eval(selector, element => element.getAttribute('aria-label')),
            translateText(label, alternateLocale), `${selector} must update its accessible name after a language change`);
    }
    for (const [selector, prefix] of layerActionNames) {
        assert.equal(await page.$eval(selector, element => element.getAttribute('aria-label')),
            translateText(prefix + userLayerName, alternateLocale));
    }
    assert.equal(await page.$eval('.layer-name', element => element.getAttribute('title')), userLayerName,
        'A language change must leave the user-defined layer name unchanged.');
    await setLanguage(locale);
    for (const [selector, prefix] of layerActionNames) {
        assert.equal(await page.$eval(selector, element => element.getAttribute('aria-label')),
            translateText(prefix + userLayerName, locale));
    }
    for (const [id, label] of [
        ['prop-x', 'X 位置'],
        ['prop-y', 'Y 位置'],
        ['prop-w', '寬度'],
        ['prop-h', '高度'],
        ['prop-rot', '旋轉角度']
    ]) {
        assert.equal(await page.$eval('#' + id, element => element.getAttribute('aria-label')), translated(label));
        assert.deepEqual(await page.$eval('#' + id, element =>
            [...element.parentElement.querySelectorAll('.num-spinners button')]
                .map(button => button.getAttribute('aria-label'))),
        [translated('增加' + label), translated('減少' + label)]);
    }
    for (const [id, label] of [
        ['settings-grid-spacing', '格線間距'],
        ['settings-pen-size', '預設筆刷大小'],
        ['settings-pen-smoothing', '筆刷平滑度'],
        ['settings-stroke-width', '預設線寬']
    ]) {
        assert.equal(await page.$eval('#' + id, element => element.getAttribute('aria-label')), translated(label));
    }
    for (const [id, label] of [
        ['ctx-edit-data', '編輯資料'],
        ['ctx-graph-root', '設為根'],
        ['ctx-graph-relayout', '重新排版'],
        ['ctx-rename', '重新命名'],
        ['ctx-duplicate', '建立副本'],
        ['ctx-copy-image', '複製成圖片'],
        ['ctx-copy-svg', '複製成 SVG'],
        ['ctx-matrix-prefix', '轉換為前綴和'],
        ['ctx-matrix-diff', '轉換為差分'],
        ['ctx-layer-up', '上移一層'],
        ['ctx-layer-down', '下移一層'],
        ['ctx-bring-front', '移至最上層'],
        ['ctx-send-back', '移至最下層'],
        ['ctx-delete', '刪除']
    ]) {
        assert.equal(await page.$eval('#' + id + ' .ctx-label', element => element.textContent), translated(label));
    }
    await page.evaluate(async () => {
        const app = window.__whiteboard;
        app._dismissPendingDialogs();
        app._cancelPointerInteraction();
        app.elements = [];
        app.history.clear();
        app.camera.x = app.camera.y = 0;
        app.camera.zoom = 1;
        app.toolbar.setTool('select');
        const { MatrixElement } = await import('/js/elements/MatrixElement.js');
        const matrix = new MatrixElement(100, 100);
        matrix.setFromText('1 2 3\n4 5 6\n7 8 9');
        app.elements.push(matrix);
        app.selectionManager.clear();
        app.layerManager._reindex();
        app._refreshUI();
    });
    await page.mouse.move(131, 131);
    await page.mouse.down();
    await page.mouse.move(215, 215, { steps: 5 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__whiteboard.elements[0].selectedCells.size), 9,
        'Dragging across a matrix must select its rectangular cell range.');
    assert.equal(await page.$eval('#selected-cells-status', el => el.textContent), translated('已選取 9 格'));
    await page.keyboard.press('Enter');
    const batchOpened = await page.evaluate(() => ({
        open: Boolean(document.querySelector('.side-panel textarea')),
        tool: window.__whiteboard.toolbar.currentTool,
        selected: [...window.__whiteboard.elements[0].selectedCells],
        target: document.elementFromPoint(131, 131)?.id,
        active: document.activeElement.id
    }));
    assert.equal(batchOpened.open, true, JSON.stringify(batchOpened));
    await fill('.side-panel textarea', '42');
    await page.click('.side-panel-primary');
    assert.equal(await page.evaluate(() => window.__whiteboard.elements[0].data.flat().every(value => value === '42')), true,
        'Enter must edit the complete selection.');
    await page.mouse.click(173, 131, { count: 2 });
    await page.keyboard.type('5');
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.__whiteboard.elements[0].data[0]), ['42', '5', '42'],
        'A double-click edits only its own cell, also right after the whole range was edited.');
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');

    await page.click('#edit-element-data');
    await fill('.side-panel textarea', '6 7');
    await page.waitForFunction(() => window.__whiteboard.elements[0].cols === 2);
    await page.keyboard.press('Escape');
    assert.equal(await page.$('.side-panel'), null);
    assert.equal(await page.evaluate(() => window.__whiteboard.elements[0].data.flat().every(value => value === '42')), true,
        'Cancelling a matrix dialog must restore the saved data.');
    await page.evaluate(() => {
        const app = window.__whiteboard;
        app.selectionManager.select(app.elements[0]);
        app._refreshUI();
    });
    await page.click('#property-panel .color-swatch-custom');
    await page.waitForSelector('.color-popover');
    assert.equal(await page.$eval('.color-popover', element => element.getAttribute('aria-label')), translated('自訂顏色'));
    assert.deepEqual(await page.$$eval('.color-area, .color-hue, .color-hex', elements =>
        elements.map(element => element.getAttribute('aria-label'))),
    ['彩度與亮度', '色相', '十六進位色碼'].map(translated));
    const elementColor = () => page.evaluate(() => window.__whiteboard.elements[0].color);
    const beforeColor = await elementColor();
    await fill('.color-hex', '#xyzxyz');
    assert.equal(await page.$eval('.color-done', button => button.disabled), true);
    assert.equal(await elementColor(), beforeColor);
    await fill('.color-hex', '#ff0000');
    assert.equal(await elementColor(), '#ff0000', 'The custom colour must preview on the selection.');
    await page.keyboard.press('Escape');
    assert.equal(await elementColor(), beforeColor, 'Escape must restore the previous colour.');
    await page.click('#property-panel .color-swatch-custom');
    await fill('.color-hex', 'abc');
    await page.keyboard.press('Enter');
    assert.equal(await elementColor(), '#aabbcc');
    assert.equal(await page.$('.color-popover'), null);
    assert.equal(await page.$eval('#color-grid .selected', element => element.dataset.color), '#aabbcc',
        'A custom colour must join the recent colours and be marked as current.');
    await checkChrome(page, translated);

    await page.evaluate(() => window.__whiteboard._createGraph(350, 100));
    // Graph / tree editor: the board is the preview, errors name their line, a click on the board closes.
    const graphOf = () => page.evaluate(() => {
        const element = window.__whiteboard.elements.at(-1);
        return { type: element.type, nodes: element.nodes?.size, edges: element.edges?.length, rooted: element.isRooted, directed: element.directed };
    });
    const status = () => page.$eval('.side-panel-status', element => element.textContent);
    const settle = () => new Promise(resolve => setTimeout(resolve, 250));
    await page.evaluate(() => { window.__whiteboard._panelOpenedAt = 0; });     // not part of a double click
    assert.equal(await page.$eval('.side-panel h2', element => element.lastChild.textContent), translated('圖 / 樹'));
    assert.equal(await page.$eval('.side-panel textarea', input => input === document.activeElement), true);
    await fill('.side-panel textarea', '3 2\n1 2\n2 3');
    await settle();
    assert.deepEqual(await graphOf(), { type: 'graph', nodes: 3, edges: 2, rooted: true, directed: false });
    await fill('.side-panel textarea', '4 3\n1 2\n2 3\n3 9');
    await settle();
    assert.equal(await status(), translated('第 4 行節點編號須介於 1 至 4。'));
    assert.equal(await page.$eval('.data-text-error', element => !element.hidden && element.style.getPropertyValue('--line')), '3');
    assert.deepEqual((await graphOf()).nodes, 3, 'An invalid line must keep the last valid drawing.');
    await page.mouse.click(300, 640);
    assert.ok(await page.$('.side-panel'), 'Invalid input must keep the editor open.');
    await fill('.side-panel textarea', '3 3\n1 2\n2 3\n3 1');
    await settle();
    await page.click('.side-panel [data-value="tree"]');
    assert.equal((await graphOf()).rooted, true);
    await page.click('.side-panel [data-value="auto"]');
    assert.equal((await graphOf()).rooted, false);
    await page.mouse.move(300, 640);
    await page.mouse.wheel({ deltaY: 40 });
    assert.ok(await page.$('.side-panel'), 'Panning must keep the editor open.');
    await page.mouse.click(300, 640);
    assert.equal(await page.$('.side-panel'), null, 'A click on the board keeps the result and closes the editor.');
    assert.equal((await graphOf()).edges, 3);

    const centerStable = await page.evaluate(() => {
        const app = window.__whiteboard;
        app.camera.x = 250; app.camera.y = -100; app.camera.zoom = 3;
        const before = app.camera.screenToWorld(500, 350);
        document.getElementById('zoom-display').click();
        const after = app.camera.screenToWorld(500, 350);
        return app.camera.zoom === 1.5 && Math.hypot(before.x - after.x, before.y - after.y) < 1e-8;
    });
    assert.equal(centerStable, true, 'Resetting zoom must keep the visible board center fixed.');
    await page.evaluate(() => {
        const app = window.__whiteboard;
        const matrix = app.elements[0];
        app._editMatrixCell(matrix, 0, 0);
        document.getElementById('text-edit-overlay').value = 'zoom-safe edit';
        app.canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, bubbles: true, cancelable: true }));
    });
    // The editor goes along with its cell when the board is panned or zoomed.
    for (let index = 0; index < 3; index++) await page.evaluate(() => window.__whiteboard.canvas.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, clientX: 400, clientY: 300, bubbles: true, cancelable: true })));
    await page.waitForFunction(() => !window.__whiteboard._cameraAnimation && !window.__whiteboard.renderer.needsRedraw);
    const following = await page.evaluate(() => {
        const app = window.__whiteboard, matrix = app.elements[0], box = document.getElementById('text-edit-overlay').getBoundingClientRect();
        const cell = matrix.toWorldPoint(matrix.x + 10 + matrix.cellSize / 2, matrix.y + 10 + matrix.cellSize / 2);
        const at = app.camera.worldToScreen(cell.x, cell.y), canvas = app.canvas.getBoundingClientRect();
        return { open: app._inlineEdit?.element === matrix, off: Math.hypot(box.x + box.width / 2 - canvas.left - at.x, box.y + box.height / 2 - canvas.top - at.y) };
    });
    assert.ok(following.open && following.off < 1, JSON.stringify(following));
    await page.evaluate(() => window.__whiteboard._finishInlineEditing());
    assert.equal(await page.evaluate(() => window.__whiteboard.elements[0].data[0][0]), 'zoom-safe edit');
    assert.equal(await page.$eval('#text-edit-overlay', el => el.style.display), 'none');
    await page.evaluate(() => {
        const app = window.__whiteboard;
        app.selectionManager.select(app.elements[0]); app._refreshUI();
    });
    // The numbers are folded away until asked for.
    assert.equal(await page.$eval('#geometry-fields', element => element.hidden), true);
    await page.click('#toggle-geometry');
    await page.focus('#prop-x');
    await page.keyboard.down('Control'); await page.keyboard.press('A'); await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    assert.equal(await page.evaluate(() => window.__whiteboard.elements[0].x), 100,
        'An empty coordinate field must not move an element to zero.');
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#prop-x', input => input.value), '100');
    await page.focus('#prop-x');
    await page.focus('#main-canvas');
    await page.evaluate(() => {
        const app = window.__whiteboard;
        app.selectionManager.select(app.elements[1]); app._refreshUI();
    });
    await page.focus('#prop-x');
    await fill('#prop-x', '370');
    await page.$eval('#prop-x', input => input.dispatchEvent(new Event('change', { bubbles: true })));
    assert.deepEqual(await page.evaluate(() => window.__whiteboard.elements.map(el => el.x)), [100, 370],
        'Refocusing a coordinate after switching selection must edit the newly selected object.');
    await fill('#prop-x', '450');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.__whiteboard.elements[1].x), 370,
        'Escape must cancel the current property preview without changing its prior commit.');

    for (const viewport of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
        await page.setViewport(viewport);
        const layout = await page.evaluate(async () => {
            const app = window.__whiteboard;
            const { ShapeElement } = await import('/js/elements/ShapeElement.js');
            app.elements = Array.from({ length: 25 }, (_, index) => new ShapeElement('rectangle', index * 10, 20, 50, 50));
            app.selectionManager.select(app.elements[0]);
            app.layerManager._reindex(); app.layerPanel.setOpen(false); app._refreshUI();
            const rect = id => document.getElementById(id).getBoundingClientRect();
            const toolbar = rect('toolbar'), property = rect('property-panel'), layer = rect('layer-panel');
            const top = rect('top-bar'), zoom = rect('zoom-bar');
            const separate = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
            return {
                toolbarBounded: toolbar.top >= 0 && toolbar.bottom <= innerHeight,
                panelsSeparate: separate(property, layer),
                toolsReachable: [...document.querySelectorAll('.toolbar-btn')].every(button => {
                    const r = button.getBoundingClientRect();
                    return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
                }),
                toolbarClear: [property, layer, top, zoom].every(other => separate(toolbar, other)),
                topClear: separate(top, property) && separate(top, layer),
                zoomClear: separate(zoom, property) && separate(zoom, layer)
            };
        });
        assert.ok(Object.values(layout).every(Boolean), JSON.stringify({ viewport, layout }));
        // Narrow screens start with the properties drawer collapsed, wide ones expanded.
        const initiallyExpanded = await page.$eval('#toggle-properties', el => el.getAttribute('aria-expanded'));
        await page.click('#toggle-properties');
        assert.equal(await page.$eval('#toggle-properties', el => el.getAttribute('aria-expanded')),
            initiallyExpanded === 'true' ? 'false' : 'true');
        if (initiallyExpanded === 'true') await page.click('#toggle-properties');
        await page.$eval('[data-tool="graph"]', el => el.scrollIntoView({ block: 'nearest' }));
        await page.hover('[data-tool="graph"]');
        assert.equal(await page.$eval('.app-tooltip', el => {
            const r = el.getBoundingClientRect();
            return !el.hidden && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
        }), true);
        await page.keyboard.press('Escape');
        await page.$eval('[data-tool="pen"]', button => button.click());
        assert.equal(await page.evaluate(() => {
            const a = document.getElementById('toolbar').getBoundingClientRect();
            const b = document.getElementById('tool-options').getBoundingClientRect();
            return b.top >= 0 && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight &&
                (a.right <= b.left || b.bottom <= a.top);
        }), true, 'The tool options must sit beside or above the toolbar, inside the window.');
        await page.click('#tool-palette .color-swatch-custom');
        await page.waitForSelector('.color-popover');
        assert.equal(await page.$eval('.color-popover', el => {
            const r = el.getBoundingClientRect();
            return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
        }), true, 'The custom color editor must stay inside short and narrow windows.');
        await page.keyboard.press('Escape');
        await page.evaluate(() => window.__whiteboard.toolbar.setTool('select'));
        await page.evaluate(() => window.__whiteboard.layerPanel.setOpen(true));
        const stableLayers = await page.evaluate(() => {
            const list = document.getElementById('layer-list');
            list.scrollTop = list.scrollHeight;
            window.__whiteboard.layerPanel.update();
            const before = list.scrollTop;
            const button = list.querySelector('.layer-item[aria-rowindex="25"] .layer-lock');
            const id = button.closest('.layer-item').dataset.elId;
            button.focus(); button.click();
            return Math.abs(before - list.scrollTop) <= 1 &&
                document.activeElement.classList.contains('layer-lock') &&
                document.activeElement.closest('.layer-item').dataset.elId === id;
        });
        assert.equal(stableLayers, true, 'Updating a layer must preserve scroll position and keyboard focus.');
    }
    await page.setViewport({ width: 844, height: 390 });
    await page.evaluate(async () => {
        const app = window.__whiteboard;
        const { MatrixElement } = await import('/js/elements/MatrixElement.js');
        app.camera.x = app.camera.y = 0; app.camera.zoom = 1;
        const matrix = new MatrixElement(400, 280); matrix.setFromText('1 2 3\n4 5 6');
        app.elements = [matrix]; app.selectionManager.clear(); app.layerManager._reindex(); app._refreshUI();
    });
    await page.mouse.click(450, 320, { button: 'right' });
    assert.equal(await page.$eval('#context-menu', el => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
    }), true, 'The full matrix context menu must remain within the viewport.');
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'ctx-delete');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'ctx-edit-data');
    await page.keyboard.press('Escape');
    await page.setViewport({ width: 390, height: 844 });
    await page.evaluate(() => window.__whiteboard._createMarkdown(100, 100));
    assert.equal(await page.$eval('.markdown-source', element => element.getAttribute('aria-label')), translated('Markdown 原始碼'));
    assert.equal(await page.$eval('.markdown-source', element => element.getAttribute('placeholder')),
        translated('輸入 Markdown，白板會同步顯示'));
    assert.deepEqual(await page.$$eval('.markdown-templates button', buttons => buttons.map(button => button.textContent)),
        ['題目筆記', '複雜度表', '程式碼'].map(translated));
    await fill('.markdown-source', '# 題解\n[連結](https://example.com)\n\n```cpp\nint value = 1;\n```');
    await page.waitForFunction(() => window.__whiteboard.elements.at(-1)._layout?.ops.some(op => op.text === '題解'));
    assert.equal(await page.evaluate(() => {
        const panel = document.querySelector('.side-panel').getBoundingClientRect();
        const editor = document.querySelector('.markdown-source').getBoundingClientRect();
        const footer = document.querySelector('.side-panel-footer').getBoundingClientRect();
        return panel.top > innerHeight * 0.3 && editor.height > 80 && editor.bottom <= footer.top && footer.bottom <= innerHeight;
    }), true, 'On narrow windows the Markdown editor must leave the board visible above it.');
    await page.keyboard.press('Escape');
    const playerRows = await page.evaluate(async () => {
        const app = window.__whiteboard;
        const { GraphElement } = await import('/js/graph/GraphElement.js');
        const graph = new GraphElement(0, 0);
        graph.buildFromText('4 3\n1 2\n2 3\n3 4', { layout: 'general' });
        app.elements = [graph]; app.layerManager._reindex();
        app.algorithmPlayer.open(graph);
        const player = document.getElementById('algorithm-player'), outer = player.getBoundingClientRect();
        const rows = selector => {
            const middles = [...player.querySelectorAll(selector)].map(control => {
                const r = control.getBoundingClientRect();
                return r.left >= outer.left && r.right <= outer.right ? Math.round((r.top + r.bottom) / 2) : NaN;
            });
            return Math.max(...middles) - Math.min(...middles) <= 2;
        };
        const result = [rows('.algo-range, .algo-keep'), rows('.algo-controls > .algo-btn, .algo-controls > select')];
        app.algorithmPlayer.close();
        return result;
    });
    assert.deepEqual(playerRows, [true, true], 'On phones the algorithm steps need two rows of controls, not more.');
    await page.click('#btn-settings');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-close');
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#settings-modal', el => el.classList.contains('open')), false);
    assert.equal(await page.$eval('#toolbar', el => el.inert), false);
    await page.evaluate(() => {
        const app = window.__whiteboard;
        app._cancelPointerInteraction(); app.elements = []; app.selectionManager.clear();
        app.history.clear(); app.layerManager._reindex(); app._refreshUI();
    });
    await page.setViewport({ width: 1000, height: 700 });
    await checkMultilineText(page);
    await checkDataStructureDialogs(page, locale);
    await checkCellEditing(page);
    await checkCellsByMouseAndKeyboard(page);
    await checkShortcutsAfterClicks(page);
    await checkValuesAndPlayer(page);
    await checkMatrixClipboard(page);
    await checkFitView(page);
}

/** Tool groups, tool options, the 檔案 menu and the layer list. */
async function checkChrome(page, translated) {
    const state = () => page.evaluate(() => {
        const app = window.__whiteboard;
        const group = document.querySelector('[data-group="shapes"]');
        return {
            tool: app.toolbar.currentTool, group: group.dataset.tool, active: group.classList.contains('active'),
            flyout: !document.getElementById('shapes-flyout').hidden, expanded: group.getAttribute('aria-expanded'),
            options: !document.getElementById('tool-options').hidden, selected: app.selectionManager.selectedElements.length
        };
    });
    const board = await page.evaluate(() => {
        const app = window.__whiteboard;
        window.__chromeElements = app.elements;
        app.elements = [];
        app.toolbar.setTool('select');
        app.selectionManager.clear(); app._refreshUI();
        return app.history.undoStack.length;
    });
    await page.focus('#main-canvas');
    await page.keyboard.press('r');
    assert.deepEqual(await state(), { tool: 'rectangle', group: 'rectangle', active: true, flyout: false, expanded: 'false', options: true, selected: 0 });
    await page.click('[data-group="shapes"]');
    assert.deepEqual([(await state()).flyout, (await state()).expanded], [true, 'true'], 'A second click opens the group.');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.deepEqual(await state(), { tool: 'circle', group: 'circle', active: true, flyout: false, expanded: 'false', options: true, selected: 0 });
    await page.click('[data-group="shapes"]');
    await page.keyboard.press('Escape');
    assert.equal((await state()).flyout, false);
    assert.equal((await state()).tool, 'circle', 'Escape in a flyout only closes the flyout.');
    await page.focus('#main-canvas');
    await page.keyboard.press('4');
    assert.equal(await page.$eval('[data-tool="graph"]', button => button.classList.contains('active')), true);
    await page.keyboard.press('c');

    // Without a selection a colour is for the next object, with one it recolours the selection.
    await page.click('#tool-palette [data-color="#69c46d"]');
    await page.mouse.click(600, 420);
    await page.waitForFunction(() => window.__whiteboard.elements.length === 1);
    assert.deepEqual(await page.evaluate(() => window.__whiteboard.elements.map(el => [el.type, el.color])), [['circle', '#69c46d']]);
    assert.equal((await state()).options, false, 'A selected object is edited in the right-hand panel.');
    await page.click('#color-grid [data-color="#f06a6a"]');
    assert.equal(await page.evaluate(() => window.__whiteboard.elements[0].color), '#f06a6a');
    await page.evaluate(() => { window.__whiteboard.history.undo(); window.__whiteboard._refreshUI(); });
    assert.equal(await page.evaluate(() => window.__whiteboard.elements[0].color), '#69c46d');

    // Strokes share one row; the row selects all of them.
    await page.evaluate(async () => {
        const { PenElement } = await import('/js/elements/PenElement.js');
        const app = window.__whiteboard;
        for (let i = 0; i < 5; i++) {
            const pen = new PenElement();
            pen.addPoint(20 + i * 10, 20); pen.addPoint(25 + i * 10, 40);
            app.elements.push(pen);
        }
        app.layerManager._reindex(); app.layerPanel.setOpen(true); app._refreshUI();
    });
    const rows = () => page.$$eval('.layer-item', items => items
        .sort((a, b) => a.getAttribute('aria-rowindex') - b.getAttribute('aria-rowindex'))
        .map(item => item.querySelector('.layer-name').textContent));
    const zh = translated('矩形') === '矩形';
    const circle = zh ? '圓形 1' : 'Circle 1', strokes = zh ? '筆跡 ×5' : 'Strokes ×5';
    assert.deepEqual(await rows(), [strokes, circle]);
    await page.click('.layer-item.layer-group .layer-name');
    assert.equal((await state()).selected, 5);
    await page.keyboard.press('ArrowRight');
    assert.equal((await rows()).length, 7);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.down('Alt'); await page.keyboard.press('ArrowDown'); await page.keyboard.up('Alt');
    assert.deepEqual(await rows(), [circle, strokes], 'Alt+Down moves the focused row back.');
    await page.click('.layer-item:not(.layer-group) .layer-name', { count: 2 });
    await page.keyboard.type('起點');
    await page.keyboard.press('Enter');
    assert.deepEqual(await rows(), ['起點', strokes]);
    assert.equal(await page.evaluate(() => window.__whiteboard.elements.at(-1).label), '起點');

    // 檔案 menu
    await page.click('#btn-file');
    assert.deepEqual(await page.$$eval('#file-menu [role="menuitem"]', items => items.map(item => item.id)),
        ['btn-import', 'btn-import-json', 'btn-export-json', 'btn-export-png', 'btn-export-svg', 'btn-copy-image', 'btn-copy-svg', 'btn-search']);
    await page.click('#btn-import');
    await page.waitForSelector('.import-dialog');
    assert.equal(await page.$eval('#file-menu', menu => menu.hidden), true);
    await page.keyboard.press('Escape');

    await page.evaluate(size => {
        const app = window.__whiteboard;
        app.elements = window.__chromeElements;
        delete window.__chromeElements;
        app.history.undoStack.length = size;
        app.layerManager._reindex();
        app.selectionManager.select(app.elements[0]);
        app.layerPanel.setOpen(false);
        app._refreshUI();
    }, board);
}

async function checkDataStructureDialogs(page, locale) {
    for (const [type, title] of [['matrix', '矩陣'], ['stack', '堆疊'], ['queue', '佇列']]) {
        const count = await page.evaluate(type => {
            const app = window.__whiteboard;
            app._createDataStructure(type, 180, 180);
            return app.elements.length;
        }, type);
        assert.equal(await page.$eval('.side-panel h2', element => element.lastChild.textContent), translateText(title, locale));
        assert.equal(await page.$eval('.side-panel textarea', element => element.getAttribute('aria-label')),
            translateText(`${title}內容`, locale));
        await page.keyboard.press('Escape');
        assert.equal(await page.$('.side-panel'), null);
        assert.equal(await page.evaluate(() => window.__whiteboard.elements.length), count - 1);
    }

    await page.evaluate(async () => {
        const { MatrixElement } = await import('/js/elements/MatrixElement.js');
        const app = window.__whiteboard;
        const matrix = new MatrixElement(180, 180);
        matrix.setFromText('1 2\n3 4');
        matrix.selectedCells = new Set(['0,0', '0,1', '1,0']);
        app.elements.push(matrix);
        app._editSelectedMatrixCells(matrix);
    });
    assert.equal(await page.$eval('.side-panel h2', element => element.lastChild.textContent), translateText('編輯選取的 3 格', locale));
    assert.equal(await page.$eval('.side-panel-status', element => element.textContent),
        translateText('輸入 1 個值套用全部，或輸入 3 個值。', locale));
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
        const app = window.__whiteboard;
        app.elements = [];
        app.layerManager._reindex();
        app._refreshUI();
    });
}

async function checkFitView(page) {
    await page.setViewport({ width: 1000, height: 700 });
    await page.evaluate(() => window.__whiteboard._createGraph(100, 100));
    await fillInput(page, '.side-panel textarea', ['7', ...Array.from({ length: 6 }, (_, i) => `1 ${i + 2} ${i + 1}000000000`)].join('\n'));
    await page.click('.side-panel-primary');
    const framed = () => page.evaluate(() => {
        const app = window.__whiteboard;
        const left = document.getElementById('toolbar').getBoundingClientRect().right;
        const right = document.getElementById('right-panels').getBoundingClientRect().left;
        const top = document.getElementById('top-bar').getBoundingClientRect().bottom;
        const bottom = document.getElementById('zoom-bar').getBoundingClientRect().top;
        return app.elements.filter(el => !el.hidden).every(el => {
            const b = el.getRotatedBounds();
            const p = app.camera.worldToScreen(b.x, b.y), q = app.camera.worldToScreen(b.x + b.w, b.y + b.h);
            return p.x >= left && q.x <= right && p.y >= top && q.y <= bottom;
        });
    });
    assert.equal(await framed(), true, 'Confirming a large weighted tree must immediately show its complete frame.');
    const before = await page.evaluate(async () => {
        const app = window.__whiteboard;
        const { MatrixElement } = await import('/js/elements/MatrixElement.js');
        const matrix = new MatrixElement(-4000, 3000); matrix.rotation = 0.4;
        app.elements.push(matrix); app._refreshUI();
        const state = app.elements.map(el => el.serialize());
        app.camera.x = 10000; app.camera.y = -10000;
        return JSON.stringify(state);
    });
    await page.click('#btn-fit-view');
    // "Show all" glides the camera; wait for the short animation to land.
    await page.waitForFunction(() => !window.__whiteboard._cameraAnimation);
    assert.equal(await framed(), true, 'Show all must include distant and rotated objects.');
    assert.equal(await page.evaluate(() => JSON.stringify(window.__whiteboard.elements.map(el => el.serialize()))), before,
        'Fitting the view must change only the camera, preserving every element proportion.');
    await page.evaluate(() => {
        const app = window.__whiteboard;
        app.elements = []; app.history.clear(); app.selectionManager.clear(); app.camera.reset(); app._refreshUI();
    });
}

async function checkMatrixClipboard(page) {
    const result = await page.evaluate(async () => {
        const app = window.__whiteboard;
        const { MatrixElement } = await import('/js/elements/MatrixElement.js');
        const matrix = new MatrixElement(100, 100);
        matrix.setFromText('1 2 3\n4 5 6\n7 8 9'); app.elements.push(matrix);
        app.selectionManager.select(matrix); app._refreshUI(); app.canvas.focus();
        const event = (type, text = '') => {
            const data = new DataTransfer(); data.setData('text/plain', text);
            app.canvas.dispatchEvent(new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }));
            return data.getData('text/plain');
        };
        matrix.selectedCells = new Set(['0,0', '0,1', '1,0', '1,1']);
        const copied = event('copy');
        event('paste', '11\t12\n13\t14');
        const pasted = matrix.data.map(row => [...row]);
        event('cut');
        const cutClearedOnlyCells = matrix.data[0][0] === '' && matrix.data[1][1] === '' &&
            matrix.rows === 3 && matrix.cols === 3 && matrix.data[2][2] === '9';
        app.history.undo();
        const cutUndo = matrix.data[0][0] === '11' && matrix.data[1][1] === '14';
        matrix.selectedCells = new Set(['0,0']);
        event('paste', '21\t\t23\n24\ttext with spaces\t26');
        const rectangle = matrix.data.map(row => [...row]);
        const beforeGrowing = JSON.stringify(matrix.data);
        matrix.selectedCells = new Set(['2,2']);
        event('paste', '1 2 3');
        const grown = matrix.rows === 3 && matrix.cols === 5 && matrix.data[2].join() === '7,8,1,2,3';
        app.history.undo();
        const shrunk = matrix.cols === 3 && JSON.stringify(matrix.data) === beforeGrowing;
        app.elements = []; app.history.clear(); app.selectionManager.clear(); app._refreshUI();
        return { copied, pasted, cutClearedOnlyCells, cutUndo, rectangle, grown, shrunk };
    });
    assert.equal(result.copied, '1\t2\n4\t5');
    assert.deepEqual(result.pasted, [['11', '12', '3'], ['13', '14', '6'], ['7', '8', '9']]);
    assert.equal(result.cutClearedOnlyCells && result.cutUndo, true);
    assert.deepEqual([result.grown, result.shrunk], [true, true], 'Pasting past the edge enlarges the matrix, in one undo step.');
    assert.deepEqual(result.rectangle, [['21', '', '23'], ['24', 'text with spaces', '26'], ['7', '8', '9']]);
}

async function checkCellEditing(page) {
    const results = await page.evaluate(async () => {
        const app = window.__whiteboard;
        app.camera.x = app.camera.y = 0; app.camera.zoom = 1.5;
        const { MatrixElement } = await import('/js/elements/MatrixElement.js');
        const { StackElement } = await import('/js/elements/StackElement.js');
        const { QueueElement } = await import('/js/elements/QueueElement.js');
        const results = [];
        for (const ElementClass of [MatrixElement, StackElement, QueueElement]) {
            const element = new ElementClass(100, 100);
            element.setFromText('1 2 3'); app.elements.push(element);
            const size = { width: element.width, height: element.height };
            if (element.type === 'matrix') app._editMatrixCell(element, 0, 0);
            else app._editSequenceItem(element, 0);
            const editor = document.getElementById('text-edit-overlay');
            const shortFont = Number.parseFloat(editor.style.fontSize);
            const longValue = 'a value much longer than one cell';
            editor.value = longValue; editor.dispatchEvent(new Event('input', { bubbles: true }));
            const longFont = Number.parseFloat(editor.style.fontSize);
            editor.value = 'first row\nsecond row\nthird row';
            editor.dispatchEvent(new Event('input', { bubbles: true }));
            const multilineFits = Number.parseFloat(editor.style.lineHeight) * 3 <= editor.clientHeight;
            editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
            const composingKeptOpen = app._inlineEdit?.element === element;
            app._finishInlineEditing();
            const value = element.type === 'matrix' ? element.data[0][0] : element.items[0];
            const stable = element.width === size.width && element.height === size.height;
            app.history.undo();
            const restored = (element.type === 'matrix' ? element.data[0][0] : element.items[0]) === '1';
            results.push({ type: element.type, shortFont, longFont, value, stable, restored, composingKeptOpen, multilineFits });
        }
        app.elements = []; app.history.clear(); app.selectionManager.clear(); app._refreshUI();
        return results;
    });
    for (const result of results) {
        assert.ok(result.longFont > 0 && result.longFont < result.shortFont, JSON.stringify(result));
        assert.equal(result.value, 'first row\nsecond row\nthird row');
        assert.equal(result.stable && result.restored && result.composingKeptOpen && result.multilineFits, true, JSON.stringify(result));
    }
}

/** Tab goes on to the next value, a drag is no click, and the player keeps the arrow keys. */
async function checkValuesAndPlayer(page) {
    await page.setViewport({ width: 1000, height: 700 });
    const place = (kind, text) => page.evaluate(async (kind, text) => {
        const app = window.__whiteboard;
        const [path, name] = { queue: ['elements/QueueElement.js', 'QueueElement'], tree: ['tree/TreeElement.js', 'TreeElement'], graph: ['graph/GraphElement.js', 'GraphElement'] }[kind];
        const element = new (await import(`/js/${path}`))[name](450, 250);
        if (kind === 'tree') { element.treeType = 'bst'; element.buildFromText(text, 'values'); }
        else if (kind === 'graph') element.buildFromText(text, {});
        else element.setFromText(text);
        app.toolbar.setTool('select'); app.selectionManager.clear(); app.elements = [element]; app.history.clear(); app.layerManager._reindex();
        app._cancelCameraAnimation();
        app.camera.x = app.camera.y = 0; app.camera.zoom = 1; app._refreshUI();
    }, kind, text);
    /** Where an item, a tree node or a graph node is on the screen. */
    const at = index => page.evaluate(index => {
        const app = window.__whiteboard, [el] = app.elements, box = app.canvas.getBoundingClientRect();
        let point;
        if (el.type === 'queue') point = el.toWorldPoint(el.x + 8 + (index + 0.5) * el.cellWidth, el.y + el.height / 2);
        else if (el.type === 'graph') point = el._nodeToWorld([...el.nodes.values()][index]);
        else {
            const nodes = [el.root], { offsetX, offsetY } = el._getCurrentOffsets();
            for (let i = 0; i < nodes.length; i++) nodes.push(...(nodes[i].children || []).filter(Boolean));
            point = el.toWorldPoint(nodes[index].x + offsetX, nodes[index].y + offsetY);
        }
        const { x, y } = app.camera.worldToScreen(point.x, point.y);
        return [box.left + x, box.top + y];
    }, index);
    const click = async (index, count = 1) => page.mouse.click(...await at(index), { count });
    const keys = async (...names) => { for (const name of names) await page.keyboard.press(name); };

    await place('queue', '1 2 3');
    await click(0); await click(0);
    await keys('5', 'Tab', '6', 'Tab', '7', 'Enter', '8', 'Enter');
    assert.deepEqual(await page.evaluate(() => { const [el] = window.__whiteboard.elements; return [el.items.join(' '), [...el.selectedIndices]]; }), ['5 6 8', [2]],
        'the selection goes on with Tab');

    // Push and pop in the property panel: the field keeps the keyboard, the buttons do not.
    await click(0);
    await page.click('#push-value');
    await page.keyboard.type('4'); await keys('Enter');
    await page.keyboard.type('1 2'); await keys('Enter');
    await page.click('#pop-item');
    assert.deepEqual(await page.evaluate(() => [window.__whiteboard.elements[0].items.join(' '), document.activeElement.id, document.getElementById('push-value').value]), ['6 8 4 1 2', 'main-canvas', '']);
    // A value that was not pushed does not stay for the next object.
    await page.type('#push-value', '55');
    assert.equal(await page.evaluate(() => { const app = window.__whiteboard; app.selectionManager.clear(); app._refreshUI(); return document.getElementById('push-value').value; }), '');
    // Copied pictures have a white background with dark lines; an SVG is real text and can be read as a picture.
    const copied = await page.evaluate(async () => {
        const app = window.__whiteboard, { clipboard } = navigator, items = [], write = Object.getOwnPropertyDescriptor(clipboard, 'write');
        Object.defineProperty(clipboard, 'write', { configurable: true, value: async list => { items.push(...list); } });
        try {
            await app._copyImage(app.elements);
            await app._copySVG(app.elements);
        } finally { if (write) Object.defineProperty(clipboard, 'write', write); else delete clipboard.write; }
        const picture = await createImageBitmap(await items[0].getType('image/png')), canvas = new OffscreenCanvas(picture.width, picture.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(picture, 0, 0);
        const { data } = ctx.getImageData(0, 0, picture.width, picture.height);
        let darkest = 255;
        for (let index = 0; index < data.length; index += 4) darkest = Math.min(darkest, data[index]);
        const svg = await (await items[1].getType('text/plain')).text(), image = new Image();
        image.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        await image.decode();
        return { corner: [...data.slice(0, 4)].join(), isInkDark: darkest < 60, sameSize: image.width * 2 === picture.width, numbers: svg.match(/>\d+<\/text>/g).length };
    });
    assert.deepEqual(copied, { corner: '255,255,255,255', isInkDark: true, sameSize: true, numbers: 5 });
    // A new column beside the selected cell takes its value at once.
    await page.evaluate(async () => {
        const { MatrixElement } = await import('/js/elements/MatrixElement.js');
        const app = window.__whiteboard, matrix = new MatrixElement(450, 250);
        matrix.setFromText('1 2 3');
        app.elements = [matrix]; app.layerManager._reindex(); app.selectionManager.select(matrix);
        matrix.selectedCells = new Set(['0,1']); matrix._activeCellKey = matrix._lastCellKey = '0,1';
        app._refreshUI();
    });
    const stepsBefore = await page.evaluate(() => window.__whiteboard.history.undoStack.length);
    await page.click('#matrix-grid-actions [data-axis="col"][data-do="after"]');
    await keys('7', 'Enter');
    await page.click('#matrix-grid-actions [data-axis="row"][data-do="after"]');
    assert.deepEqual(await page.evaluate(() => { const [el] = window.__whiteboard.elements; return [el.data.map(row => row.join(' ')).join('/'), [...el.selectedCells].join(), window.__whiteboard.history.undoStack.length]; }), ['1 2 7 3/   ', '1,2', stepsBefore + 3]);

    await place('tree', '8 3 10');
    await click(0, 2);
    await keys('9', 'Tab', '4', 'Enter');
    const [x, y] = await at(2);
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 40, y + 20, { steps: 4 }); await page.mouse.up();
    assert.deepEqual(await page.evaluate(() => { const { root } = window.__whiteboard.elements[0], [left, right] = root.children; return [root.value, left.value, right.value, Boolean(right.meta?.selected)].join(' '); }),
        '9 4 10 false', 'Tab edits the next node, and dragging the tree by a node does not colour it');

    // A double-click while marking keeps the colour from before.
    await place('graph', '4 3\n1 2\n2 3\n3 4');
    const { marked, buttons } = await page.evaluate(() => {
        const app = window.__whiteboard, [graph] = app.elements, node = [...graph.nodes.values()][0], undo = document.getElementById('btn-undo');
        const mark = color => { app._markColor = color; const { x, y } = graph._nodeToWorld(node); app._markAt(x, y); };
        app.selectionManager.select(graph);
        const marked = [], buttons = [];
        const doubleClick = color => { mark(color); mark(color); app._dropMarksOfDoubleClick(1000); marked.push(node.mark || null); app._updateHistoryButtons(); buttons.push(undo.disabled); };
        doubleClick('#58a6f5');
        mark('#f06a6a');
        app.history.undoStack.at(-1).timestamp -= 5000;
        doubleClick('#58a6f5');
        marked.push(app.history.undoStack.length);
        app._markColor = null;
        app.history.undo();
        return { marked, buttons };
    });
    assert.deepEqual([marked, buttons], [[null, '#f06a6a', 1], [true, false]]);
    await place('graph', '4 3\n1 2\n2 3\n3 4');
    await page.evaluate(() => { const app = window.__whiteboard; localStorage.setItem('wb_algorithm', 'bfs'); app.algorithmPlayer.open(app.elements[0]); });
    const player = () => page.evaluate(() => { const { algorithmPlayer, elements: [graph] } = window.__whiteboard; return [algorithmPlayer.isOpen, algorithmPlayer.at, algorithmPlayer.start, graph.x]; });
    const { 3: graphX } = await player();
    await page.evaluate(() => { const app = window.__whiteboard; app.selectionManager.select(app.elements[0]); app._refreshUI(); });
    await keys('ArrowRight', 'ArrowRight');
    assert.deepEqual(await player(), [true, 2, '1', graphX], 'the arrows step although the graph is selected');
    await click(1, 2);
    await page.waitForFunction(() => Boolean(window.__whiteboard._inlineEdit));
    await keys('9', 'Enter');
    assert.equal((await player())[2], '9', 'the start stays at the node that got another name');
    await keys('Escape');
    assert.equal((await player())[0], false);
    await page.evaluate(() => { const app = window.__whiteboard; localStorage.removeItem('wb_algorithm'); app.elements = []; app.history.clear(); app.selectionManager.clear(); app._refreshUI(); });
}

/** Shortcuts work wherever the last click was, and keys during a gesture do not change the tool. */
async function checkShortcutsAfterClicks(page) {
    await page.setViewport({ width: 1000, height: 700 });
    await page.evaluate(() => {
        const app = window.__whiteboard;
        app.toolbar.setTool('select'); app.selectionManager.clear(); app.elements = []; app.history.clear(); app.layerManager._reindex();
        app._cancelCameraAnimation();
        app.camera.x = app.camera.y = 0; app.camera.zoom = 1; app._refreshUI();
    });
    const state = () => page.evaluate(() => {
        const app = window.__whiteboard;
        return [app.elements.length, app.selectionManager.selectedElements.length, app.toolbar.currentTool, document.getElementById('context-menu').style.display !== 'none'];
    });
    await page.keyboard.press('r');
    await page.mouse.move(500, 200); await page.mouse.down(); await page.mouse.move(580, 260, { steps: 4 });
    await page.keyboard.down('Space');
    await page.mouse.move(620, 300, { steps: 3 }); await page.mouse.up(); await page.keyboard.up('Space');
    assert.deepEqual(await state(), [1, 1, 'select', false], 'Space while drawing does not bring the tool back afterwards');
    await page.mouse.move(500, 270); await page.mouse.down(); await page.mouse.move(530, 300, { steps: 4 });
    await page.keyboard.press('c');
    await page.mouse.up();
    assert.deepEqual(await state(), [1, 1, 'select', false], 'a letter while dragging does not choose a tool');
    await page.mouse.click(530, 300, { button: 'right' });
    await page.keyboard.down('Control');
    assert.equal((await state())[3], true);
    await page.keyboard.press('d'); await page.keyboard.up('Control');
    assert.deepEqual(await state(), [2, 1, 'select', false], 'the shortcuts shown in the context menu work while it is open');
    await page.mouse.click(530, 300, { button: 'right' });
    await page.keyboard.press('Delete');
    assert.deepEqual(await state(), [1, 0, 'select', false]);
    await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
    await page.evaluate(() => window.__whiteboard.layerPanel.setOpen(true));
    await page.click('#layer-panel .layer-visibility'); await page.click('#layer-panel .layer-visibility');
    await page.keyboard.press('Delete');
    assert.equal((await state())[0], 0, 'Delete works after a button of the layer panel');

    // The top bar gives the keyboard back too, and Ctrl+S saves what is still being typed.
    await page.click('#btn-boards'); await page.click('#btn-boards');
    assert.equal(await page.evaluate(() => document.activeElement.closest('#top-bar')), null);
    const saved = await page.evaluateHandle(async () => {
        const { MatrixElement } = await import('/js/elements/MatrixElement.js');
        const app = window.__whiteboard, matrix = new MatrixElement(300, 200), create = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
        matrix.setFromText('1 2');
        app.elements = [matrix]; app.layerManager._reindex(); app._refreshUI();
        const result = {};
        URL.createObjectURL = blob => { result.blob = blob; return create(blob); };
        HTMLAnchorElement.prototype.click = () => {};
        addEventListener('keydown', event => { if (event.key === 's') result.prevented = event.defaultPrevented; });
        result.end = () => { URL.createObjectURL = create; HTMLAnchorElement.prototype.click = click; };
        app._editMatrixCell(matrix, 0, 0);
        return result;
    });
    const save = async () => { await page.keyboard.down('Control'); await page.keyboard.press('s'); await page.keyboard.up('Control'); };
    await page.keyboard.type('42');
    await save();
    assert.deepEqual(await page.evaluate(async ({ prevented, blob }) => [prevented, /"42"/.test(await blob.text())], saved), [true, true]);
    await page.evaluate(result => { result.blob = null; const app = window.__whiteboard; app._startRename(app.elements[0]); }, saved);
    await page.keyboard.type('distances');
    await save();
    assert.equal(await page.evaluate(async ({ blob }) => /"distances"/.test(await blob.text()), saved), true, 'a name that is being typed is in the file');
    // Not in the middle of a drag, which Esc could still take back.
    await page.evaluate(result => { result.blob = null; }, saved);
    await page.mouse.move(303, 240); await page.mouse.down(); await page.mouse.move(360, 270, { steps: 4 });
    await save();
    await page.mouse.up();
    assert.equal(await page.evaluate(result => { result.end(); return result.blob; }, saved), null);
    await page.evaluate(() => { const app = window.__whiteboard; app.elements = []; app.history.clear(); app._refreshUI(); });
    await page.evaluate(() => { const app = window.__whiteboard; app.layerPanel.setOpen(false); app.history.clear(); app._refreshUI(); });
}

/** Select, type, colour and go on, as with a real mouse and keyboard: never "deselect and select again first". */
async function checkCellsByMouseAndKeyboard(page) {
    await page.setViewport({ width: 1000, height: 700 });
    const place = async (name, text) => {
        await page.evaluate(async (name, text) => {
            const app = window.__whiteboard;
            const Type = (await import(`/js/elements/${name}.js`))[name], element = new Type(200, 200);
            element.setFromText(text);
            app.toolbar.setTool('select');
            app.selectionManager.clear(); app.elements = [element]; app.history.clear(); app.layerManager._reindex();
            app._cancelCameraAnimation();           // left over from the editor that was closed before
            app.camera.x = app.camera.y = 0; app.camera.zoom = 1;
            app._refreshUI();
        }, name, text);
    };
    const at = (x, y) => page.evaluate((x, y) => {
        const app = window.__whiteboard, [element] = app.elements, canvas = app.canvas.getBoundingClientRect();
        const point = app.camera.worldToScreen(element.x + x, element.y + y);
        return [canvas.left + point.x, canvas.top + point.y];
    }, x, y);
    const cell = col => at(10 + (col + 0.5) * 42, 31);
    const click = async (col, options) => page.mouse.click(...await cell(col), options);
    const drag = async (from, to) => {
        await page.mouse.move(...from); await page.mouse.down();
        await page.mouse.move(...to, { steps: 5 }); await page.mouse.up();
    };
    const keys = async (...names) => { for (const name of names) await page.keyboard.press(name); };
    const state = () => page.evaluate(() => {
        const app = window.__whiteboard, [element] = app.elements;
        return [element?.data?.[0].join(' ') ?? element?.items.join(' '), [...(element?.selectedCells ?? element?.selectedIndices ?? [])].join(' '), app.toolbar.currentTool];
    });

    await place('MatrixElement', '1 2 3 4 5 6');
    await drag(await cell(1), await cell(3));
    await keys('7');
    assert.equal(await page.evaluate(() => window.__whiteboard.elements[0]._editedFill?.text), '7', 'the other cells show it while it is typed');
    await keys('Enter');
    assert.deepEqual(await state(), ['1 7 7 7 5 6', '0,1 0,2 0,3', 'select']);
    await click(2);
    await keys('9', 'Enter');
    assert.deepEqual(await state(), ['1 7 9 7 5 6', '0,2', 'select'], 'one click is one cell, also inside a selection of several');
    await keys('8', 'ArrowRight', '6', 'Enter');
    assert.deepEqual(await state(), ['1 7 8 6 5 6', '0,3', 'select'], 'an arrow key ends typing and goes on');
    await click(0);
    await page.click('#matrix-marks button');
    await keys('4', 'Enter', 'ArrowRight', 'Delete');
    assert.deepEqual(await state(), ['4  8 6 5 6', '0,1', 'select'], 'the keyboard still works after colouring a cell');
    await page.keyboard.down('Control'); await keys('z'); await page.keyboard.up('Control');
    await keys('3', 'Escape');
    assert.deepEqual(await state(), ['4 7 8 6 5 6', '0,1', 'select'], 'a digit after an undo is a value, not a tool');
    await drag(await cell(0), await cell(2));
    await page.click('#edit-selected-cells');
    await page.waitForSelector('.side-panel textarea');
    await page.keyboard.type('1 2 3');
    await page.keyboard.down('Control'); await keys('Enter'); await page.keyboard.up('Control');
    assert.deepEqual([await state(), await page.evaluate(() => document.activeElement.id)], [['1 2 3 6 5 6', '0,0 0,1 0,2', 'select'], 'main-canvas'],
        'the button that opened an editor does not get the keyboard back');
    await page.keyboard.down('Control'); await keys('z'); await page.keyboard.up('Control');
    await drag(await cell(0), await cell(2));
    await keys('5', 'Escape');
    assert.deepEqual(await state(), ['4 7 8 6 5 6', '0,0 0,1 0,2', 'select'], 'Escape gives up the value for all of them');

    await drag(await at(80, -6), await at(140, 44));
    assert.deepEqual(await page.evaluate(() => { const { x, y } = window.__whiteboard.elements[0]; return [Math.round(x), Math.round(y)]; }), [260, 250],
        'the frame can be grabbed from just outside');

    await page.mouse.click(...await at(80, -6));
    assert.equal(await page.evaluate(() => window.__whiteboard.selectionManager.selectedElements.length), 0, 'a click beside it lets go of it');

    await place('MatrixElement', '1 2 3 4');
    await drag(await cell(0), await cell(2));
    await keys('5');
    await page.keyboard.down('Control'); await keys('z'); await page.keyboard.up('Control');
    await keys('Enter');
    assert.deepEqual(await state(), ['1 2 3 4', '0,0 0,1 0,2', 'select'], 'undone while typing: the old value of one cell is not for the others');
    await page.evaluate(() => {
        const app = window.__whiteboard, [matrix] = app.elements;
        app._typeIntoCells(matrix);
        const box = document.getElementById('text-edit-overlay');
        box.value = '3'; box.dispatchEvent(new Event('input', { bubbles: true }));
        app._mergeIntoInlineEditor({ serialize: () => ({ ...matrix.serialize(), x: 210 }) });        // moved by somebody else
        app._finishInlineEditing();
        matrix.selectedCells = new Set(['0,2', '0,9']);                 // the last columns were deleted by somebody else
        app._typeIntoCells(matrix);
        box.value = '7'; box.dispatchEvent(new Event('input', { bubbles: true }));
        app._finishInlineEditing();
    });
    assert.deepEqual(await state(), ['3 3 7 4', '0,2', 'select']);

    await place('MatrixElement', '1 2 3 4 5 6');
    const hold = async (name, action) => { await page.keyboard.down(name); await action(); await page.keyboard.up(name); };
    await click(4);
    await hold('Shift', () => click(1));
    await hold('Shift', () => click(3));
    assert.equal((await state())[1], '0,3 0,4', 'Shift moves the end of the range, also back');
    await hold('Control', () => keys('a'));
    assert.equal((await state())[1].split(' ').length, 6, 'Ctrl+A: the matrix first');
    await click(1);
    await keys('p');
    assert.deepEqual((await state()).slice(1), ['', 'pen'], 'no cell keeps its frame when a tool takes over');
    await keys('v');
    await click(1);
    await hold('Control', () => keys('d'));
    assert.deepEqual(await page.evaluate(() => window.__whiteboard.elements.map(el => el.selectedCells.size)), [0, 0], 'nor when a copy is selected');
    // Both selected: a click on a cell is that cell of that matrix.
    await hold('Control', () => keys('a'));
    await page.evaluate(() => { window.__whiteboard.elements[1].y += 100; });
    await click(2);
    await keys('8', 'Enter');
    assert.deepEqual(await state(), ['1 2 8 4 5 6', '0,2', 'select']);

    await place('StackElement', '1 2 3');
    const top = await at(40, 25);
    await page.mouse.click(...top); await new Promise(resolve => setTimeout(resolve, 600)); await page.mouse.click(...top);
    await keys('Delete', 'Delete');
    assert.deepEqual(await state(), ['1', '0', 'select'], 'Delete twice removes two items, not the stack');

    await place('MatrixElement', '1 2 3');
    await click(0);
    await keys('Escape');
    await page.mouse.click(...await at(5, 5));
    await keys('Enter');
    assert.ok(await page.$('.side-panel'), 'Enter edits the selected object');
    await keys('Escape');
    await page.evaluate(() => {
        const app = window.__whiteboard;
        app.elements = []; app.history.clear(); app.selectionManager.clear(); app._refreshUI();
    });
}

async function checkMultilineText(page) {
    const layout = await page.evaluate(async () => {
        const app = window.__whiteboard;
        const { TextElement } = await import('/js/elements/TextElement.js');
        app.camera.x = app.camera.y = 0; app.camera.zoom = 1.25;
        const text = new TextElement(100, 80);
        text.text = '多行文字 Hello\n第二行文字 abcdefghij\n第三行 0123456789';
        text.fontSize = 24; text.autoSize(app.ctx);
        text.width *= 1.2; text.height *= 1.5; text.rotation = 0.15;
        app.elements.push(text); app._startTextEditing(text);
        const editor = document.getElementById('text-edit-overlay');
        const style = getComputedStyle(editor);
        const matrix = new DOMMatrix(style.transform);
        const result = {
            fontSize: style.fontSize, lineHeight: style.lineHeight,
            scaleX: Math.hypot(matrix.a, matrix.b), scaleY: Math.hypot(matrix.c, matrix.d),
            color: style.color, whiteSpace: style.whiteSpace,
            width: text.width, height: text.height
        };
        app._finishTextEditing();
        result.stable = text.width === result.width && text.height === result.height;
        text.rotation = 0;
        app._startTextEditing(text);
        editor.value = Array.from({ length: 500 }, (_, i) => `第 ${i} 行文字`).join('\n');
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        editor.setSelectionRange(editor.value.length, editor.value.length);
        return result;
    });
    assert.equal(layout.fontSize, '24px');
    assert.equal(layout.whiteSpace, 'pre');
    assert.notEqual(layout.color, 'rgba(0, 0, 0, 0)');
    assert.ok(Math.abs(layout.scaleX - 1.5) < 1e-5);
    assert.ok(Math.abs(layout.scaleY - 1.875) < 1e-5);
    assert.equal(layout.stable, true, 'Committing multiline text must preserve its geometry.');
    await page.keyboard.press('End');
    await page.keyboard.type(' appended');
    const longText = await page.$eval('#text-edit-overlay', editor => ({
        scrolled: editor.scrollTop > 0,
        atEnd: editor.scrollHeight - editor.scrollTop - editor.clientHeight < 3,
        bounded: editor.getBoundingClientRect().bottom <= innerHeight,
        value: editor.value
    }));
    assert.equal(longText.scrolled && longText.atEnd && longText.bounded, true,
        'Hundreds of lines must keep the caret visible in a bounded scrolling editor.');
    assert.ok(longText.value.endsWith(' appended'));
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.__whiteboard.elements.at(-1).text.split('\n').length), 3,
        'Canceling a long edit must restore the original multiline text.');
    const pannedEditor = await page.evaluate(() => {
        const app = window.__whiteboard;
        const text = app.elements.at(-1);
        text.text = Array.from({ length: 500 }, (_, i) => `第 ${i} 行文字`).join('\n');
        text.autoSize(app.ctx);
        app.camera.y = 5000;
        app._startTextEditing(text);
        const editor = document.getElementById('text-edit-overlay');
        const bounds = editor.getBoundingClientRect();
        return { top: bounds.top, bottom: bounds.bottom, scrollTop: editor.scrollTop };
    });
    assert.ok(pannedEditor.top >= 0 && pannedEditor.bottom <= 700 && pannedEditor.scrollTop > 1000,
        'Reopening the visible middle of long text must keep the editor onscreen.');
    // Dragging right after typing: the value is saved first, as a step of its own.
    const node = id => page.evaluate(id => {
        const app = window.__whiteboard, graph = app.elements[0], bounds = app.canvas.getBoundingClientRect();
        const { x, y } = graph._nodeToWorld(graph.nodes.get(id)), at = app.camera.worldToScreen(x, y);
        return { x: at.x + bounds.left, y: at.y + bounds.top };
    }, id);
    await page.evaluate(async () => {
        const app = window.__whiteboard;
        app._finishTextEditing();
        const { GraphElement } = await import('/js/graph/GraphElement.js');
        const graph = new GraphElement(0, 0);
        graph.buildFromText('3 2\n1 2\n2 3', { layout: 'general' });
        app.elements = [graph];
        app.layerManager._reindex();
        app.history.clear();
        app.toolbar.setTool('select');
        app._fitView(undefined, { animate: false });
        app.selectionManager.select(graph);
    });
    const first = await node('1');
    await page.mouse.click(first.x, first.y, { count: 2 });
    await page.keyboard.type('99');
    const third = await node('3');
    await page.mouse.move(third.x, third.y);
    await page.mouse.down();
    await page.mouse.move(third.x + 30, third.y + 20, { steps: 3 });
    await page.mouse.up();
    assert.deepEqual(await page.evaluate(() => {
        const app = window.__whiteboard, label = () => app.elements[0].nodes.get('1').label, steps = app.history.undoStack.length;
        app.history.undo();
        const afterOne = label();
        app.history.undo();
        return [steps, afterOne, label()];
    }), [2, '99', '1'], 'Undoing the drag must not take back the value typed before it.');

    // The menu of local boards disappears with its button when a cloud board has been opened.
    assert.deepEqual(await page.evaluate(() => {
        const app = window.__whiteboard, menu = document.getElementById('boards-menu');
        document.getElementById('btn-boards').click();
        const wasOpen = !menu.hidden;
        app.cloudBoards.isCloudBoard = true;
        app._updateBoardName();
        app.cloudBoards.isCloudBoard = false;
        app._updateBoardName();
        return [wasOpen, menu.hidden];
    }), [true, true]);

    // The cloud dialog keeps the keyboard: a sync code pasted there must not land on the board behind it.
    await page.keyboard.press('Shift');                 // opened with the keyboard, so its button gets the focus back
    const cloudDialog = await page.evaluate(() => {
        const app = window.__whiteboard, cloud = app.cloudBoards;
        window.__cloudConfig = cloud.config;
        cloud.config = { apiBaseUrl: 'http://localhost:9' };         // without a sync code, nothing is requested
        app.toolbar.setTool('select');
        app.selectionManager.select(app.elements[0]);
        document.getElementById('btn-cloud-boards').focus();
        document.getElementById('btn-cloud-boards').click();
        return app.elements.length;
    });
    await page.waitForFunction(() => document.querySelector('.cloud-board-list .cloud-muted')?.textContent &&
        document.querySelector('.cloud-modal').contains(document.activeElement));
    // Messages stay usable: a click on one must not close the dialog under it.
    await page.evaluate(() => window.__whiteboard._toast('Behind the dialog?', Infinity));
    await page.evaluate(() => { document.querySelector('.cloud-modal button').click(); document.getElementById('btn-cloud-boards').click(); });
    const message = await page.evaluateHandle(() => [...document.querySelectorAll('#toast-region > *')].at(-1));
    await message.click();
    await page.waitForFunction(element => !element.isConnected, {}, message);
    assert.equal(await page.$eval('.cloud-modal', modal => modal.hidden), false);

    const boardAfterKeys = async loseFocus => {
        for (const key of ['Delete', 'KeyR']) {
            await page.keyboard.press(key);
            if (loseFocus) await page.evaluate(() => document.activeElement.blur());
        }
        await page.keyboard.press('Control');                       // of Ctrl+V
        return page.evaluate(() => {
            const clipboardData = new DataTransfer();
            clipboardData.setData('text/plain', '01234-56789-ABCDE-FGHJK-MNP10');
            document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
            const { elements, toolbar } = window.__whiteboard;
            return [elements.length, toolbar.currentTool];
        });
    };
    assert.deepEqual(await boardAfterKeys(), [cloudDialog, 'select']);
    // The focused control disappears when the list is drawn again.
    await page.evaluate(() => document.activeElement.blur());
    assert.deepEqual(await boardAfterKeys(true), [cloudDialog, 'select']);
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => {
        window.__whiteboard.cloudBoards.config = window.__cloudConfig;
        return [document.querySelector('.cloud-modal').hidden, document.activeElement.id, document.querySelectorAll('[inert]').length];
    }), [true, 'btn-cloud-boards', 0]);

    // A zoom that still glides belongs to the board it began on.
    const zooms = await page.evaluate(async () => {
        const app = window.__whiteboard;
        app._glideZoom(9, 300, 300);
        await app._showLocalBoard(app.localBoards.currentId);
        const { zoom } = app.camera;
        await new Promise(resolve => setTimeout(resolve, 200));
        return [zoom, app.camera.zoom];
    });
    assert.equal(zooms[0], zooms[1]);

    // Row and column numbers of a matrix: one undo step, and the next new matrix gets them too.
    const indices = await page.evaluate(async () => {
        const app = window.__whiteboard, { MatrixElement } = await import('/js/elements/MatrixElement.js');
        const matrix = new MatrixElement(0, 0), field = document.getElementById('matrix-index-base');
        matrix.setFromText('1 2 3');
        app.elements = [matrix];
        app.layerManager._reindex(); app.selectionManager.select(matrix); app._refreshUI();
        field.value = '0'; field.dispatchEvent(new Event('change'));
        const result = [matrix.indexBase, app._usualIndexBase()];
        app.history.undo();
        result.push(matrix.indexBase, field.value);
        localStorage.removeItem('wb_matrix_index');
        app.elements = []; app.history.clear(); app.selectionManager.clear(); app._refreshUI();
        return result;
    });
    assert.deepEqual(indices, [0, 0, null, '']);
    // A tablet, or a window beside the problem statement: the panel covers more than half, the graph is shown left of it.
    await page.setViewport({ width: 768, height: 1024 });
    const beside = await page.evaluate(async () => {
        const app = window.__whiteboard;
        const { GraphElement } = await import('/js/graph/GraphElement.js');
        const graph = new GraphElement(0, 0);
        graph.buildFromText('4 3\n1 2\n2 3\n3 4', { layout: 'general' });
        app.elements = [graph];
        app.layerManager._reindex();
        app._showGraphDialog(graph);
        app._fitView([graph], { animate: false });
        const bounds = graph.getRotatedBounds(), right = app.camera.worldToScreen(bounds.x + bounds.w, 0).x;
        const result = [app.camera.zoom > 0.5, right <= document.querySelector('.side-panel').getBoundingClientRect().left];
        document.querySelector('.side-panel-close').click();
        app.elements = []; app.history.clear(); app.selectionManager.clear(); app._refreshUI();
        return result;
    });
    await page.setViewport({ width: 1000, height: 700 });
    assert.deepEqual(beside, [true, true], 'The edited graph must stay visible beside a wide panel.');

    const player = await page.evaluate(async () => {
        const app = window.__whiteboard;
        const { GraphElement } = await import('/js/graph/GraphElement.js');
        const { generateStructure } = await import('/js/graph/StructureGenerators.js');
        const graph = new GraphElement(0, 0), source = { kind: 'segment', input: '5 3 8 1', options: { op: 'sum', zeroBased: false } };
        const found = generateStructure(source);
        graph.setStructure(found, { layout: 'tree', root: found.root, source });
        app.elements = [graph];
        app.layerManager._reindex();
        app.algorithmPlayer.open(graph);
        app.algorithmPlayer.startAt('6');
        const say = () => { app.algorithmPlayer.show(1e9); return document.querySelector('#algorithm-player .algo-text').textContent; };
        const result = [app.algorithmPlayer.algorithm, say()];
        // A change by hand makes it an ordinary graph: the player goes on with another algorithm.
        app._changeGraph(graph, 'Edit edge weight', () => { graph.edges[0].w = '5'; graph.syncText(); });
        app.algorithmPlayer.refresh();
        result.push(graph.source, app.algorithmPlayer.isOpen && app.algorithmPlayer.algorithm !== 'segquery');
        app.algorithmPlayer.close();
        app.elements = []; app.history.clear(); app.selectionManager.clear(); app._refreshUI();
        return result;
    });
    // Arrow keys step also when a field of the card was used last, instead of changing what was chosen in it.
    const keys = await page.evaluate(async () => {
        const app = window.__whiteboard, { algorithmPlayer } = app;
        const { GraphElement } = await import('/js/graph/GraphElement.js');
        const graph = new GraphElement(0, 0);
        graph.buildFromText('3 2\n1 2 4\n2 3 1', {});
        app.elements = [graph];
        app.layerManager._reindex();
        algorithmPlayer.open(graph);
        algorithmPlayer.startField.focus();
        const press = key => { const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(event); return event.defaultPrevented; };
        const result = [press('ArrowDown'), press('ArrowRight'), press('ArrowRight'), algorithmPlayer.at, press('Escape'), algorithmPlayer.isOpen];
        app.elements = []; app.history.clear(); app.selectionManager.clear(); app._refreshUI();
        return result;
    });
    assert.deepEqual(keys, [false, true, true, 2, true, false]);
    assert.equal(player[0], 'segquery');
    assert.match(player[1], /\[3,4\].* 9/);
    assert.deepEqual(player.slice(2), [null, true]);

    // Ctrl+K finds the algorithms that suit the only graph on the board, in both languages.
    const found = await page.evaluate(async () => {
        const app = window.__whiteboard, { GraphElement } = await import('/js/graph/GraphElement.js');
        const { rankCommands } = await import('/js/ui/CommandPalette.js');
        const graph = new GraphElement(0, 0);
        graph.buildFromText('3 2\n1 2 4\n2 3 1', {});
        app.elements = [graph];
        app.layerManager._reindex(); app.selectionManager.clear();
        const search = text => rankCommands(app.commandPalette._commands(), text).filter(command => command.icon === 'play_circle');
        const result = [search('dijk').length, search('最短路').length, search('topological').length];
        search('dijk')[0].run();
        result.push(app.algorithmPlayer.algorithm, app.algorithmPlayer.steps.length > 1);
        app.algorithmPlayer.close();
        app.elements = []; app.history.clear(); app.selectionManager.clear(); app._refreshUI();
        return result;
    });
    assert.deepEqual(found, [1, 2, 0, 'dijkstra', true]);
}
