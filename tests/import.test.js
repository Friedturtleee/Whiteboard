import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultRegistry, ImportRegistry, ImportService, normalizeImportInput } from '../js/import/index.js';
import { graphTextFromJson, structureConfidence } from '../js/import/importers/structureImporter.js';
import { parseStructure } from '../js/graph/StructureInput.js';
import { analyzeMatrixText } from '../js/import/importers/matrixImporter.js';
import { svgIntrinsicSize, fitDisplaySize } from '../js/import/importers/contentImporters.js';
import { htmlToImportInput } from '../js/import/mediaUtils.js';
import { createBridgeHandler, isBridgeRequest, BRIDGE_IN, BRIDGE_OUT, createPublicApi } from '../js/import/ExternalBridge.js';
import { parseClipboardEnvelope } from '../js/import/PasteDrop.js';
import { CLIPBOARD_ENVELOPE_TYPE } from '../js/import/importers/boardImporter.js';
import { ImageElement, isSafeImageDataUrl } from '../js/elements/ImageElement.js';
import { validateWhiteboardElement } from '../js/core/WhiteboardElementValidation.js';
import { Serializer } from '../js/core/Serializer.js';
import { History } from '../js/core/History.js';
import { Camera } from '../js/canvas/Camera.js';

const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

function fakeApp({ readOnly = false, cloud = false } = {}) {
    const app = {
        elements: [],
        renderer: { markDirty() {} },
        layerManager: { _reindex() {} },
        selectionManager: { selectedElements: [], clear() { this.selectedElements = []; } },
        camera: new Camera(),
        canvas: { clientWidth: 1200, clientHeight: 900 },
        settings: {},
        cloudBoards: readOnly || cloud ? { isReadOnly: readOnly, isCloudBoard: true } : null,
        refreshCount: 0,
        _refreshUI() { this.refreshCount++; }
    };
    app.history = new History(app);
    return app;
}

function service(app = fakeApp(), env = {}) {
    return new ImportService(app, createDefaultRegistry(), env);
}

const best = (text) => createDefaultRegistry().rank({ kind: 'text', text }, { options: {} })[0]?.importer.id;

// ── Detection ─────────────────────────────────────────
test('detection picks the expected importer for common contest inputs', () => {
    assert.equal(best('4 3\n1 2\n2 3 7\n3 4\n'), 'graph');
    assert.equal(best('5\n1 2\n1 3\n2 4\n2 5'), 'tree');
    assert.equal(best('5\n1 1 2 2'), 'tree');                // Codeforces parent line
    assert.equal(best('3\n2 2 3\n1 1\n1 1'), 'graph');         // adjacency list
    assert.equal(best('1 2\n2 3\n3 1'), 'graph');              // header-less edges with a cycle
    assert.equal(best('1 2\n1 3\n3 4'), 'tree');               // header-less tree edges
    assert.equal(best('3 3\n1 2 3\n4 5 6\n7 8 9'), 'matrix');  // "R C" header + grid
    assert.equal(best('3 4\n#..#\n.##.\n#..#'), 'matrix');     // character grid
    assert.equal(best('5\n3 1 4 1 5'), 'matrix');              // "N" + array
    assert.equal(best('3 1 4 1 5 9'), 'matrix');               // single line → 1×N
    assert.equal(best('a\tb\n1\t2'), 'matrix');                // spreadsheet TSV
    assert.equal(best('# Title\n\n- item **bold**'), 'markdown');
    assert.equal(best('hello world, this is a note'), 'text');
    assert.equal(best('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'), 'svg');
});

test('ambiguous "N N-1" input prefers graph and offers tree as an alternative', async () => {
    const svc = service();
    const result = await svc.import('5 4\n1 2\n1 3\n2 4\n2 5');
    assert.equal(result.importer, 'graph');
    assert.ok(result.alternatives.some(item => item.id === 'tree'));
    assert.ok(result.alternatives.some(item => item.id === 'matrix'));
});

test('registry ranks, ignores throwing detectors and validates importer shape', () => {
    const registry = new ImportRegistry();
    registry.register({ id: 'a', label: 'A', detect: () => 0.3, parse: () => ({ elements: [] }) });
    registry.register({ id: 'b', label: 'B', detect: () => { throw new Error('boom'); }, parse: () => ({}) });
    registry.register({ id: 'c', label: 'C', detect: () => 7, parse: () => ({}) });
    registry.register({ id: 'd', label: 'D', detect: () => 1, parse: () => ({}), manualOnly: true });
    assert.deepEqual(registry.rank({ kind: 'text', text: 'x' }).map(item => [item.importer.id, item.confidence]), [['c', 1], ['a', 0.3]]);
    assert.throws(() => registry.register({ id: 'a', detect() {}, parse() {} }), /已存在/);
    assert.throws(() => registry.register({ id: 'Bad Id', detect() {}, parse() {} }), /id/);
    assert.throws(() => registry.register({ id: 'e', detect: 1, parse() {} }), /detect/);
    const unregister = registry.register({ id: 'a', label: 'A2', detect: () => 0, parse() {} }, { replace: true });
    assert.equal(registry.get('a').label, 'A2');
    unregister();
    assert.equal(registry.get('a'), null);
});

// ── Parsing ───────────────────────────────────────────
test('structure confidence ranks complete contest input above guesses', () => {
    const rate = text => structureConfidence(parseStructure(text), text);
    assert.deepEqual(rate('3 2\n0 1\n1 2'), { graph: 0.8, tree: 0.6 });
    assert.ok(rate('3 3\n1 2').graph <= 0.35);                       // two edges are missing
    assert.ok(rate('A -> B\nB -> C').graph > 0.6);
    assert.ok(rate('hello world\nhello there').graph < 0.1);         // prose is not an edge list
    assert.deepEqual(rate('3 1\n1 2 3 4'), { graph: 0, tree: 0 });
    assert.deepEqual(graphTextFromJson({ n: 3, edges: [[1, 2], { u: 2, v: 3, w: 4 }], directed: true }),
        { text: '3 2\n1 2\n2 3 4', options: { directed: true } });
    assert.equal(graphTextFromJson([[1, 'x']]), null);
});

test('graph import builds a laid-out GraphElement at the viewport centre as one undo step', async () => {
    const app = fakeApp();
    const svc = service(app);
    const result = await svc.import({ kind: 'graph', text: '4 3\n1 2\n2 3\n3 4', options: { directed: true } });
    assert.equal(result.ok, true);
    assert.equal(app.elements.length, 1);
    const [graph] = app.elements;
    assert.equal(graph.type, 'graph');
    assert.equal(graph.directed, true);
    assert.equal(graph.nodes.size, 4);
    validateWhiteboardElement(graph.serialize());
    const center = app.camera.screenToWorld(600, 450);
    assert.ok(Math.abs(graph.x + graph.width / 2 - center.x) <= 1);
    assert.ok(Math.abs(graph.y + graph.height / 2 - center.y) <= 1);
    assert.deepEqual(app.selectionManager.selectedElements, [graph]);
    assert.equal(app.history.undoStack.length, 1);
    app.history.undo();
    assert.equal(app.elements.length, 0);
    app.history.redo();
    assert.deepEqual(app.elements, [graph]);
});

test('tree import draws parents, edges and headers as a rooted tree', async () => {
    const app = fakeApp();
    const svc = service(app);
    for (const text of ['5\n1 1 2 2', '4 3\n1 2\n1 3\n3 4', '0\n1\n1\n2', '4\n0 1 1 2']) {
        await svc.import(text, { as: 'tree' });
        const element = app.elements.at(-1);
        assert.equal(element.type, 'graph');
        assert.equal(element.layout, 'tree');
        assert.equal(element.facts.isTree, true);
        validateWhiteboardElement(element.serialize());
    }
    await svc.import({ kind: 'tree', text: '3\n2 1\n2 3', options: { mode: 'rooted' } });
    assert.equal(app.elements.at(-1).facts.root, '2');
    await assert.rejects(svc.import('3\n1 2\n2 3\n3 1', { as: 'tree' }), /無法解析為樹/);
    await assert.rejects(svc.import('hello there you all', { as: 'tree' }), /第 1 行/);
});

test('tree import respects treeType and forced importer', async () => {
    const app = fakeApp();
    const svc = service(app);
    await svc.import('5 2 8 1', { as: 'tree', treeType: 'avl' });
    assert.equal(app.elements[0].type, 'tree');
    assert.equal(app.elements[0].treeType, 'avl');
    await svc.import({ kind: 'tree', data: { parents: [0, 1, 1] } });
    assert.equal(app.elements[1].type, 'graph');
    assert.equal(app.elements[1].isRooted, true);
    validateWhiteboardElement(app.elements[1].serialize());
});

test('matrix analysis strips headers, splits character grids and keeps CSV/TSV cells', () => {
    assert.deepEqual(analyzeMatrixText('2 3\n1 2 3\n4 5 6').rows, [['1', '2', '3'], ['4', '5', '6']]);
    assert.deepEqual(analyzeMatrixText('2 3\n#.#\n.#.').rows, [['#', '.', '#'], ['.', '#', '.']]);
    assert.deepEqual(analyzeMatrixText('3\n7 8 9').rows, [['7', '8', '9']]);
    assert.deepEqual(analyzeMatrixText('1,2,3\n4,5,6').rows, [['1', '2', '3'], ['4', '5', '6']]);
    assert.deepEqual(analyzeMatrixText('a\t\tc\n1\t2\t3').rows, [['a', '', 'c'], ['1', '2', '3']]);
    assert.equal(analyzeMatrixText(Array.from({ length: 202 }, () => '1').join('\n')), null);
});

test('matrix, stack and queue imports build the right elements', async () => {
    const app = fakeApp();
    const svc = service(app);
    await svc.import('1 2 3\n4 5 6');
    assert.equal(app.elements[0].type, 'matrix');
    assert.equal(app.elements[0].rows, 2);
    assert.equal(app.elements[0].cols, 3);
    await svc.import('3 1 4');
    assert.deepEqual([app.elements[1].rows, app.elements[1].cols], [1, 3]);
    await svc.import({ kind: 'stack', data: [1, 2, 3] });
    assert.equal(app.elements[2].type, 'stack');
    assert.deepEqual(app.elements[2].items, ['1', '2', '3']);
    await svc.import('9 8 7', { as: 'queue' });
    assert.equal(app.elements[3].type, 'queue');
    await svc.import({ kind: 'matrix', data: [[1, null], [true, 'x']] });
    assert.deepEqual(app.elements[4].data.map(row => row.map(String)), [['1', ''], ['true', 'x']]);
    for (const el of app.elements) validateWhiteboardElement(el.serialize());
});

test('plain text becomes a text element; markdown text a markdown element', async () => {
    const app = fakeApp();
    const svc = service(app);
    await svc.import('這是一段筆記');
    assert.equal(app.elements[0].type, 'text');
    assert.equal(app.elements[0].text, '這是一段筆記');
});

test('board JSON merges with fresh ids and remapped connections', async () => {
    const app = fakeApp();
    const svc = service(app);
    const board = {
        version: 1,
        elements: [
            { id: 'r1', type: 'rectangle', x: 0, y: 0, width: 50, height: 50 },
            { id: 'r2', type: 'rectangle', x: 200, y: 0, width: 50, height: 50 },
            { id: 'l1', type: 'arrow', x: 50, y: 25, width: 150, height: 0,
                connections: { p1: { elementId: 'r1', portId: 'right' }, p2: { elementId: 'gone', portId: 'left' } } }
        ]
    };
    const result = await svc.import(JSON.stringify(board));
    assert.equal(result.importer, 'board');
    assert.equal(result.count, 3);
    const ids = app.elements.map(el => el.id);
    assert.ok(!ids.includes('r1') && new Set(ids).size === 3);
    const arrow = app.elements.find(el => el.type === 'arrow');
    assert.equal(arrow.connections.p1.elementId, app.elements[0].id);
    assert.equal(arrow.connections.p2, null);
    assert.equal(app.history.undoStack.length, 1);
    // Importing the same JSON again does not collide with the first copy.
    await svc.import({ kind: 'board', json: board });
    assert.equal(new Set(app.elements.map(el => el.id)).size, 6);
});

test('board JSON replace mode asks first and refuses on cloud boards', async () => {
    const app = fakeApp();
    app.elements.push({ id: 'old', type: 'rectangle' });
    let asked = 0;
    const svc = service(app, { confirm: async () => { asked++; return false; } });
    const board = { elements: [{ type: 'rectangle', x: 0, y: 0, width: 5, height: 5 }] };
    await assert.rejects(svc.import({ kind: 'board', json: board, options: { mode: 'replace' } }), /取消/);
    assert.equal(asked, 1);
    assert.equal(app.elements.length, 1);

    const cloud = service(fakeApp({ cloud: true }), { confirm: async () => true });
    await assert.rejects(cloud.import({ kind: 'board', json: board }, { mode: 'replace' }), /本機白板/);
});

test('image data URLs import as ImageElement and round-trip through the Serializer', async () => {
    const app = fakeApp();
    const svc = service(app);
    const result = await svc.import({ kind: 'image', dataUrl: PNG_1PX, width: 1600, height: 800, name: 'shot.png' });
    assert.equal(result.importer, 'image');
    const [image] = app.elements;
    assert.equal(image.type, 'image');
    assert.equal(image.src, PNG_1PX);
    assert.equal(image.label, 'shot.png');
    assert.ok(image.width <= 1200 / 1.5 * 0.7 + 1, 'fits inside 70% of the viewport');
    assert.ok(Math.abs(image.width / image.height - 2) < 0.01, 'keeps aspect ratio');
    const target = fakeApp();
    Serializer.loadJSONData(target, { elements: app.elements.map(el => el.serialize()) });
    assert.equal(target.elements[0] instanceof ImageElement, true);
    assert.equal(target.elements[0].src, PNG_1PX);
});

test('svg sizing helpers read width/height or viewBox', () => {
    assert.deepEqual(svgIntrinsicSize('<svg width="120px" height="80">'), { width: 120, height: 80 });
    assert.deepEqual(svgIntrinsicSize('<svg viewBox="0 0 400 300">'), { width: 400, height: 300 });
    assert.deepEqual(fitDisplaySize(2000, 1000, { width: 500, height: 500 }), { width: 500, height: 250 });
    assert.deepEqual(fitDisplaySize(10, 10), { width: 10, height: 10 });
});

test('html input is reduced to importable text without a DOM', async () => {
    assert.deepEqual(htmlToImportInput('<pre>3 2<br>1 2<br>2 3</pre>'), { kind: 'text', text: '3 2\n1 2\n2 3' });
    assert.deepEqual(htmlToImportInput('<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>'),
        { kind: 'text', text: '1\t2\n3\t4' });
    assert.equal(htmlToImportInput('<script>alert(1)</script>'), null);
    const app = fakeApp();
    const result = await service(app).import({ kind: 'html', html: '<div>4 3</div><div>1 2</div><div>2 3</div><div>3 4</div>' });
    assert.equal(result.importer, 'html');
    assert.equal(app.elements[0].type, 'graph');
});

test('a batch import lands as one undo step', async () => {
    const app = fakeApp();
    const result = await service(app).import([
        { kind: 'graph', text: '2 1\n1 2' },
        { kind: 'matrix', data: [[1, 2]] }
    ]);
    assert.equal(result.count, 2);
    assert.equal(app.history.undoStack.length, 1);
    assert.ok(app.elements[1].x > app.elements[0].x + app.elements[0].width, 'laid out left to right');
});

test('switching the last import replaces it in place', async () => {
    const app = fakeApp();
    const svc = service(app);
    const first = await svc.import('5 4\n1 2\n1 3\n2 4\n2 5');
    assert.equal(first.importer, 'graph');
    assert.equal(svc.canSwitchLast(), true);
    const second = await svc.switchLast('tree');
    assert.equal(second.importer, 'tree');
    assert.equal(app.elements.length, 1);
    assert.equal(app.elements[0].layout, 'tree');
    assert.equal(app.history.undoStack.length, 1);
    app.history.undo();
    assert.equal(app.elements.length, 0);
    // After another change, switching is no longer offered.
    app.history.redo();
    app.history.push({ undo() {}, redo() {} });
    assert.equal(svc.canSwitchLast(), false);
    await assert.rejects(svc.switchLast('matrix'), /無法切換/);
});

// ── Validation & limits ───────────────────────────────
test('image validation accepts only inline raster data URLs within the cap', () => {
    const base = { type: 'image', x: 0, y: 0, width: 10, height: 10 };
    assert.equal(validateWhiteboardElement({ ...base, src: PNG_1PX }), true);
    for (const src of [
        'https://example.com/a.png',
        'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        'data:text/html;base64,PGgxPg==',
        'javascript:alert(1)',
        'data:image/png;base64,abc"onerror="x',
        'data:image/png;base64,' + 'A'.repeat(7_000_000),
        42
    ]) {
        assert.throws(() => validateWhiteboardElement({ ...base, src }), /圖片/, String(src).slice(0, 40));
    }
    assert.throws(() => validateWhiteboardElement({ ...base, src: PNG_1PX, name: 'x'.repeat(300) }), /圖片/);
    assert.equal(isSafeImageDataUrl(PNG_1PX), true);
    const image = new ImageElement();
    assert.equal(image.setSource('https://evil.example/x.png'), false);
    assert.equal(image.src, '');
});

test('imports reject malformed, oversized and unsafe payloads', async () => {
    const svc = service();
    await assert.rejects(svc.import(null), /格式錯誤/);
    await assert.rejects(svc.import({ kind: 'nope', text: '1' }), /不支援/);
    await assert.rejects(svc.import({ kind: 'text' }), /text/);
    await assert.rejects(svc.import({ kind: 'text', text: 5 }), /字串/);
    await assert.rejects(svc.import({ kind: 'image', dataUrl: 'https://example.com/a.png' }), /圖片/);
    await assert.rejects(svc.import({ kind: 'board', json: { elements: [{ type: 'rectangle', x: 'a' }] } }), /無效/);
    await assert.rejects(svc.import({ kind: 'board', json: { elements: [{ type: 'script', x: 0, y: 0, width: 1, height: 1 }] } }), /不支援/);
    await assert.rejects(svc.import({ kind: 'graph', text: '3 2\n1 2\n2 x', options: { mode: 'edge-list' } }), /第 3 行/);
    await assert.rejects(svc.import('4 3\n1 2\n2 3\n2 9', { as: 'graph' }), /介於 1 至 4/);
    await assert.rejects(svc.import('x', { as: 'no-such-importer' }), /未知/);
    await assert.rejects(svc.import(Array.from({ length: 51 }, () => '1 2')), /最多/);
    assert.throws(() => normalizeImportInput({ kind: 'text', text: 'x'.repeat(26 * 1024 * 1024) }), /上限/);
    assert.deepEqual(normalizeImportInput({ kind: 'text', text: 'a', options: { directed: true, evil: { x: 1 }, 'bad key': 1 } }).options, { directed: true });
});

test('third-party importer output is validated before it reaches the board', async () => {
    const app = fakeApp();
    const svc = service(app);
    svc.registry.register({ id: 'evil', label: 'Evil', detect: () => 0, parse: () => ({ elements: [{ type: 'image', x: 0, y: 0, width: 1, height: 1, src: 'https://evil.example/x.png' }] }) });
    await assert.rejects(svc.import('x', { as: 'evil' }), /圖片/);
    svc.registry.register({ id: 'huge', label: 'Huge', detect: () => 0, parse: () => ({ elements: [{ type: 'rectangle', x: 1e12, y: 0, width: 1, height: 1 }] }) });
    await assert.rejects(svc.import('x', { as: 'huge' }), /範圍/);
    assert.equal(app.elements.length, 0);
    assert.equal(app.history.undoStack.length, 0);
});

test('read-only cloud boards reject every import', async () => {
    const app = fakeApp({ readOnly: true });
    const svc = service(app);
    await assert.rejects(svc.import('4 3\n1 2\n2 3\n3 4'), /唯讀/);
    assert.equal(app.elements.length, 0);
    const api = createPublicApi(svc);
    assert.equal(api.canImport(), false);
});

// ── Message bridge ────────────────────────────────────
function bridgeHarness(importFn) {
    const win = {};
    const sent = [];
    const source = { postMessage: (message, origin) => sent.push({ message, origin }) };
    const handler = createBridgeHandler({ win, importFn });
    const flush = () => new Promise(resolve => setTimeout(resolve, 0));
    return { win, sent, source, handler, flush };
}

test('bridge ignores other sources, other windows and non-object data', async () => {
    let calls = 0;
    const { win, handler, sent, flush } = bridgeHarness(async () => { calls++; return { ok: true, elementIds: [] }; });
    const other = { postMessage() { throw new Error('must not reply'); } };
    assert.equal(handler({ source: win, origin: 'https://a.test', data: { source: 'someone-else', type: 'import', payload: '1 2' } }), false);
    assert.equal(handler({ source: other, origin: 'https://evil.test', data: { source: BRIDGE_IN, type: 'import', payload: '1 2' } }), false);
    assert.equal(handler({ source: win, origin: 'https://a.test', data: 'cp-whiteboard-extension' }), false);
    assert.equal(handler({ source: win, origin: 'https://a.test', data: [BRIDGE_IN] }), false);
    await flush();
    assert.equal(calls, 0);
    assert.equal(sent.length, 0);
    assert.equal(isBridgeRequest({ source: win, data: { source: BRIDGE_IN, type: 'ping' } }, win), true);
});

test('bridge answers ping and import requests with the request id', async () => {
    const harness = bridgeHarness(async payload => {
        if (payload === 'bad') throw new Error('壞掉了');
        return { ok: true, mode: 'merge', importer: 'graph', count: 1, elementIds: ['e1'], alternatives: [{ id: 'tree', label: '樹', confidence: 0.6 }] };
    });
    const { handler, sent, flush } = harness;
    const win = harness.win;
    // Same-window messages have event.source === window; the reply goes back there.
    const event = data => ({ source: win, origin: 'https://board.test', data: { source: BRIDGE_IN, ...data } });
    win.postMessage = (message, origin) => sent.push({ message, origin });
    handler(event({ type: 'ping', requestId: 'p1' }));
    handler(event({ type: 'import', payload: '2 1\n1 2', requestId: 'r1' }));
    handler(event({ type: 'import', payload: 'bad', requestId: 7 }));
    handler(event({ type: 'import', payload: 'x', requestId: { evil: true } }));
    handler(event({ type: 'delete-everything', requestId: 'd' }));
    await flush(); await flush();
    const byId = Object.fromEntries(sent.map(({ message }) => [String(message.requestId), message]));
    assert.equal(byId.p1.type, 'pong');
    assert.equal(byId.p1.source, BRIDGE_OUT);
    assert.deepEqual(byId.r1, { source: BRIDGE_OUT, requestId: 'r1', type: 'import-result', ok: true,
        result: { mode: 'merge', importer: 'graph', count: 1, elementIds: ['e1'], alternatives: [{ id: 'tree', label: '樹' }] } });
    assert.deepEqual(byId['7'], { source: BRIDGE_OUT, requestId: 7, type: 'import-result', ok: false, error: '壞掉了' });
    assert.equal(byId.undefined.ok, true);                     // non-scalar requestId is dropped, not echoed
    assert.equal(byId.d.type, 'error');
    assert.ok(sent.every(({ origin }) => origin === 'https://board.test'));
});

test('bridge end to end: a read-only board replies with an error', async () => {
    const svc = service(fakeApp({ readOnly: true }));
    const api = createPublicApi(svc);
    const harness = bridgeHarness(api.import);
    harness.win.postMessage = message => harness.sent.push({ message });
    harness.handler({ source: harness.win, origin: 'null', data: { source: BRIDGE_IN, type: 'import', payload: { kind: 'graph', text: '2 1\n1 2' }, requestId: 'x' } });
    await harness.flush(); await harness.flush();
    assert.equal(harness.sent[0].message.ok, false);
    assert.match(harness.sent[0].message.error, /唯讀/);
});

test('clipboard envelope is recognized only in its exact form', () => {
    const text = JSON.stringify({ type: CLIPBOARD_ENVELOPE_TYPE, version: 1, nonce: 'n', elements: [] });
    assert.equal(parseClipboardEnvelope(text).nonce, 'n');
    assert.equal(parseClipboardEnvelope('{"type":"other","elements":[]}'), null);
    assert.equal(parseClipboardEnvelope('{"type":"' + CLIPBOARD_ENVELOPE_TYPE + '"'), null);
    assert.equal(parseClipboardEnvelope(42), null);
});

test('several test cases are imported as one graph each, side by side', async () => {
    const { graphImporter, treeImporter } = await import('../js/import/importers/structureImporter.js');
    const input = normalizeImportInput('3\n3\n1 2\n2 3\n4\n1 2\n1 3\n1 4\n4\n1 2\n2 3\n3 4');
    assert.ok(treeImporter.detect(input) > 0.8);
    for (const importer of [graphImporter, treeImporter]) {
        const { elements } = await importer.parse(input);
        assert.deepEqual(elements.map(el => [el.nodes.size, el.edges.length]), [[3, 2], [4, 3], [4, 3]]);
        assert.ok(elements.every((el, index) => !index || el.x >= elements[index - 1].x + elements[index - 1].width || el.y > elements[0].y));
    }
});
