# 匯入系統與外部 API（給 Chrome 插件）

> 本文件說明白板的匯入架構、使用者匯入方式，以及之後 Chrome 插件可使用的 `window.CPWhiteboard` API 與 `postMessage` 協定。程式在 `js/import/`；遇到差異時以程式碼與 `tests/import.test.js` 為準。

## 架構

```text
payload / 檔案 / 剪貼簿
  → ImportInput.normalizeImportInput()   統一成 { kind, text|json|html|file|dataUrl, hint, options }
  → ImportService.resolveInput()         讀檔（圖片 → data URL、JSON → 物件、文字檔 → 文字）
  → ImportRegistry.rank()                每個 importer 的 detect() 回傳 0..1 信心值，取最高者
  → importer.parse()                     產生元素（Element 實例或序列化資料）
  → ImportService.materialize()          全部經 WhiteboardElementValidation 驗證、重新給 id
  → 放到視窗中心（或拖放點）、選取、History.pushAdd（一次 undo）
```

| 檔案 | 責任 |
| --- | --- |
| `js/import/index.js` | `installImport(app)`：建立 registry、service、UI、貼上／拖放、外部 API。`app.importer` 為控制物件。 |
| `js/import/ImportInput.js` | payload 正規化、型別與大小上限（`IMPORT_LIMITS`）。 |
| `js/import/ImportRegistry.js` | importer 註冊、排序（`rank`）。 |
| `js/import/ImportService.js` | 匯入流程、驗證、擺放、undo、取代白板、「匯入為」切換、批次匯入。 |
| `js/import/importers/*.js` | 內建 importer：`board`、`graph`、`tree`、`matrix`、`stack`、`queue`、`image`、`svg`、`markdown`、`html`、`text`。 |
| `js/import/PasteDrop.js` | Ctrl/⌘+V 與拖放。 |
| `js/import/ImportUI.js` | 上方工具列「匯入」按鈕、匯入對話框、結果 toast 與「匯入為：」切換。 |
| `js/import/ExternalBridge.js` | `window.CPWhiteboard` 與 `message` bridge。 |
| `js/elements/ImageElement.js` | 圖片元素（PNG／JPEG／WebP／GIF data URL）。 |

`js/app.js` 只有四個接點：`installImport(this)`、`ELEMENT_TYPE_MAP` 的 `image`、Ctrl+V keydown 交給 `importer.handlePasteShortcut()` 決定是否讓原生 `paste` 事件執行，以及 `_copyToClipboard()` 呼叫 `importer.onElementsCopied()`。

## 使用者功能

- **貼上（Ctrl/⌘+V）**：在畫布上（未編輯文字、未選取矩陣儲存格時）貼上系統剪貼簿的文字、圖片、HTML 或檔案。複製白板物件（Ctrl+C）時，物件也會以 `cp-whiteboard/clipboard` JSON 寫入系統剪貼簿，因此：
  - 貼回同一個白板 → 走原本的物件貼上（位移 20、保留連線）。
  - 貼到另一個分頁的白板 → 以白板 JSON 合併匯入。
  - 若瀏覽器拒絕寫入剪貼簿（例如非 HTTPS），且之後沒有在頁面內再複製其他東西，則維持舊行為：白板物件優先。
  - 矩陣儲存格的複製／貼上不受影響（`_bindMatrixClipboard` 先處理）。
- **拖放**：把圖片、`.json`、`.txt`／`.in`／`.csv`／`.tsv`／`.md`、`.svg` 檔或文字拖到畫布，會放在放開的位置。網頁上的遠端圖片不會被下載（請先下載或複製圖片）。
- **匯入對話框**：上方「檔案」選單的「貼上或匯入資料…」（`#btn-import`）。可選類型（自動偵測／圖論／樹／矩陣…），貼上文字、選檔或把檔案拖進對話框；對話框中貼上圖片會直接匯入。
- **匯入為：…**：自動偵測遇到多種可能（例如 `5 4` 加 4 行邊可能是圖或樹）時，結果 toast 會列出其他類型；點擊會以該類型重新匯入並取代剛剛匯入的物件（仍是一次 undo）。只在該次匯入仍是最新一步時可切換。
- 「匯入 JSON」按鈕仍是「取代整個白板」；新的匯入預設是「合併」。

### 自動偵測的文字格式

| 類型 | 辨識的輸入 |
| --- | --- |
| 圖論 `graph` | `N M` + M 行 `u v [w]`；`N` + N 行鄰接列表（`deg v1 … vdeg`）或 `a: b c`；無標頭的 `u v [w]`；`a -> b`、`a -- b`、`a->b: 5`；節點可用名稱（含空白時加雙引號）；0 起始編號與有向自動判斷。 |
| 樹 `tree` | `N` + N−1 行邊；`N` + 一行 N−1 個父節點（Codeforces `p2 … pN`）；`N` + 一行 N 個父節點（根為 0／-1）；每行一個父節點；`N N−1` 標頭；無標頭邊列表。單行數值建成 BST。 |
| 矩陣 `matrix` | 空白／逗號／Tab 分隔的多行；`R C` 標頭會去掉；`#..#` 字元網格（可有 `H W` 標頭）一格一字元；`N` + 一行 N 個值、或單行數值 → 1×N。 |
| 堆疊／佇列 | 只作為替代選項（一維數值清單），或以 `hint`／`as` 指定。 |
| Markdown | 含標題、程式碼區塊、`$$`、表格、清單等 Markdown 記號。 |
| SVG | `<svg …>` 文字或 `data:image/svg+xml`；經 `MermaidElement` 清除 script、事件屬性與外部資源。 |
| 文字 | 其他一般文字 → 文字方塊。 |

「`N M` 且 M = N−1」同時可能是圖與樹：預設為圖，樹作為「匯入為」選項。

圖與樹共用 `js/graph/StructureInput.js` 解析，也都建立 `graph` 元素：匯入為「圖論」時以一般圖排版，匯入為「樹」時 `layout` 為 `'tree'`（有根）。只有數值列表會建立 `tree` 元素（BST／AVL／紅黑樹／層序二元樹）。

## `window.CPWhiteboard`

```js
window.CPWhiteboard.version            // '1.0'
await window.CPWhiteboard.import(payload, options)   // 成功 resolve 結果；失敗 reject Error
window.CPWhiteboard.registerImporter(importer, { replace })  // 回傳 unregister()
window.CPWhiteboard.listImporters()    // [{ id, label }]
window.CPWhiteboard.canImport()        // 唯讀雲端白板為 false
```

注意：Chrome 插件的 content script 執行在 *isolated world*，看不到頁面的 `window.CPWhiteboard`。content script 請用下方 `postMessage` bridge；只有以 `chrome.scripting.executeScript({ world: 'MAIN' })` 注入的程式才能直接呼叫此物件。

### payload

`payload` 可以是字串（自動偵測）、`File`／`Blob`、單一物件，或最多 50 個 payload 的陣列（批次匯入，左右排列，一次 undo）。物件格式以 `kind` 區分：

```js
// 自動偵測文字
{ kind: 'text', text: '4 3\n1 2\n2 3\n3 4' }

// 指定類型（kind 即為 importer id；也可用 { kind: 'text', text, hint: 'graph' }）
{ kind: 'graph', text: '4 3\n1 2\n2 3 7\n3 4', options: { directed: true, zeroBased: false, mode: 'edge-list' } }
{ kind: 'graph', data: { n: 4, edges: [[1, 2], [2, 3, 7], { u: 3, v: 4 }], directed: false } }
{ kind: 'tree', text: '5\n1 1 2 2', options: { root: 1 } }            // treeType: 'euler' 會加上進出時間
{ kind: 'tree', data: { parents: [0, 1, 1, 2] } }
{ kind: 'tree', data: { n: 3, edges: [[1, 2], [1, 3]] } }
{ kind: 'tree', data: [5, 2, 8, 1], options: { treeType: 'bst' } }       // 數值列表：treeType 為 bst|avl|rb|binary（層序）；有 null 時預設為 binary
{ kind: 'matrix', text: '2 3\n1 2 3\n4 5 6' }
{ kind: 'matrix', data: [[1, 2], [3, null]] }                            // null → 空格
{ kind: 'array', data: [3, 1, 4, 1, 5] }                                 // 1×N 矩陣
{ kind: 'stack', data: [1, 2, 3] }
{ kind: 'queue', items: [1, 2, 3] }
{ kind: 'markdown', text: '# 題意\n\n$a_i \\le 10^9$' }
{ kind: 'svg', svg: '<svg xmlns="http://www.w3.org/2000/svg" …>…</svg>' }

// 圖片：僅接受 data URL（PNG／JPEG／WebP／GIF；其他格式會轉成 PNG/WebP）
{ kind: 'image', dataUrl: 'data:image/png;base64,iVBORw0…', name: 'sample.png' }

// HTML（例如題目中選取的範圍）：表格 → TSV、<pre> → 文字，再自動偵測；沒有文字時才匯入其中的圖片或 SVG
{ kind: 'html', html: '<pre>3 2\n1 2\n2 3</pre>' }

// 白板 JSON（預設合併；options.mode = 'replace' 取代整個白板，會跳出確認，雲端白板拒絕）
{ kind: 'board', json: { version: 1, elements: [ /* 匯出 JSON 的 elements */ ] } }
{ kind: 'json', json: { elements: [ … ] } }
```

### options（`import()` 第二個參數，或 bridge 訊息的 `options`）

| 欄位 | 說明 |
| --- | --- |
| `as` | 強制使用某個 importer id（`graph`、`tree`、`matrix`、`stack`、`queue`、`markdown`、`svg`、`text`、`board`、`image`）。 |
| `at` | `{ x, y }` 世界座標；預設為目前畫布中心。 |
| `keepPosition` | `true` 時不移動（保留 JSON 中的座標）。 |
| `select` | 預設 `true`，匯入後選取。 |
| `fit` | 預設 `true`，物件大於畫面時自動縮放到全部可見。 |
| `directed`、`zeroBased`、`root`、`mode`、`treeType` | 傳給圖／樹 importer；`mode` 為 `edge-list`、`adj-list`、`edge`、`parent`、`rooted` 或 `values`，省略時自動偵測。 |
| `mode: 'replace'` | 白板 JSON 取代整個白板（需使用者確認、清除 undo 歷史）。 |

只接受布林、有限數值與 256 字以內的字串；其他值會被忽略。

### 結果

```js
{
  ok: true,
  mode: 'merge',              // 或 'replace'
  importer: 'graph',
  label: '圖論',
  count: 1,
  elementIds: ['…'],
  alternatives: [{ id: 'tree', label: '樹', confidence: 0.6 }]
}
```

## postMessage bridge

只處理**同一個 window** 發出（`event.source === window`）、且 `data.source === 'cp-whiteboard-extension'` 的訊息；其他 frame／視窗或 `source` 一律忽略。

```js
// 請求
window.postMessage({
  source: 'cp-whiteboard-extension',
  type: 'import',              // 或 'ping'
  requestId: 'abc-123',        // 字串（≤128 字）或整數，原樣回傳
  payload: { kind: 'graph', text: '3 2\n1 2\n2 3' },
  options: { directed: false }
}, window.location.origin);

// 回覆（送回同一個 window）
{ source: 'cp-whiteboard', type: 'import-result', requestId: 'abc-123', ok: true,
  result: { mode, importer, count, elementIds, alternatives: [{ id, label }] } }
{ source: 'cp-whiteboard', type: 'import-result', requestId: 'abc-123', ok: false, error: '唯讀白板無法匯入內容。' }
{ source: 'cp-whiteboard', type: 'pong', requestId, ok: true, version: '1.0' }
{ source: 'cp-whiteboard', type: 'ready', version: '1.0' }   // 白板載入完成時廣播一次
```

同時處理中的請求最多 16 個；匯入依序執行。結果也會在白板上顯示 toast（含「匯入為」切換）。

## Chrome 插件最小範例（Manifest V3）

想法：題目頁面的 content script 取出範例輸入 → background 找到（或開啟）白板分頁 → 白板頁面的 content script 以 `postMessage` 交給白板。

`manifest.json`

```json
{
  "manifest_version": 3,
  "name": "CP Whiteboard Importer",
  "version": "0.1.0",
  "permissions": ["tabs"],
  "background": { "service_worker": "background.js" },
  "content_scripts": [
    { "matches": ["https://codeforces.com/*", "https://atcoder.jp/*"], "js": ["problem.js"] },
    { "matches": ["https://cpw.friedturtleee.me/*"], "js": ["bridge.js"] }
  ]
}
```

`problem.js`（題目頁）

```js
// 取第一個範例輸入（Codeforces: .input pre；AtCoder: 第一個 <pre>）
const pre = document.querySelector('.sample-test .input pre, #task-statement pre');
if (pre) {
  const button = document.createElement('button');
  button.textContent = '送到白板';
  button.addEventListener('click', () => {
    // innerText 保留 Codeforces 每行的 <div> 換行
    chrome.runtime.sendMessage({ type: 'cp-import', payload: { kind: 'text', text: pre.innerText } });
  });
  pre.before(button);
}
```

`background.js`

```js
const BOARD = 'https://cpw.friedturtleee.me/';
chrome.runtime.onMessage.addListener(async message => {
  if (message?.type !== 'cp-import') return;
  let [tab] = await chrome.tabs.query({ url: BOARD + '*' });
  if (!tab) {
    tab = await chrome.tabs.create({ url: BOARD });
    await new Promise(resolve => chrome.tabs.onUpdated.addListener(function done(id, info) {
      if (id === tab.id && info.status === 'complete') { chrome.tabs.onUpdated.removeListener(done); resolve(); }
    }));
  }
  await chrome.tabs.update(tab.id, { active: true });
  const result = await chrome.tabs.sendMessage(tab.id, message);
  console.log('import result', result);
});
```

`bridge.js`（白板頁的 content script）

```js
const pending = new Map();
window.addEventListener('message', event => {
  const data = event.data;
  if (event.source !== window || data?.source !== 'cp-whiteboard') return;
  if (data.type === 'import-result' && pending.has(data.requestId)) {
    pending.get(data.requestId)(data);
    pending.delete(data.requestId);
  }
});

function importToBoard(payload, options) {
  return new Promise(resolve => {
    const requestId = crypto.randomUUID();
    pending.set(requestId, resolve);
    // 白板模組可能還在載入：先 ping，收到 pong 後再送；這裡以重試簡化
    const send = () => window.postMessage(
      { source: 'cp-whiteboard-extension', type: 'import', requestId, payload, options },
      window.location.origin);
    if (document.readyState === 'complete') setTimeout(send, 500); else addEventListener('load', () => setTimeout(send, 500));
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'cp-import') return;
  importToBoard(message.payload, message.options).then(sendResponse);
  return true;   // 非同步回覆
});
```

圖片：插件可用 `fetch(img.src)`（插件權限內）→ `FileReader.readAsDataURL` 轉成 data URL 後送 `{ kind: 'image', dataUrl }`；白板本身不會下載任何遠端網址。

## 自訂 importer

```js
window.CPWhiteboard.registerImporter({
  id: 'cf-interactive',            // 小寫英數與 -，最多 64 字
  label: '互動題紀錄',
  detect(input) {                  // input: { kind, text?, json?, html?, dataUrl?, name?, hint?, options }
    return input.kind === 'text' && input.text.startsWith('? ') ? 0.9 : 0;
  },
  parse(input, ctx) {              // 可回傳 Promise
    const lines = input.text.split('\n');
    return { elements: [{ type: 'text', x: 0, y: 0, width: 200, height: 24 * lines.length, text: input.text }] };
  }
});
```

- `parse` 回傳 `{ elements: [...] }`：每項可以是序列化元素資料（同匯出 JSON 的格式）或 `Element` 實例。不是內建類別實例的項目一律以資料重建；所有結果都要通過 `validateWhiteboardElement`，否則整次匯入失敗、白板不變。
- `ctx` 提供 `options`、`viewport`（世界座標寬高）、`types`（type → class）、`parseNested(input)`（把轉換後的輸入交給其他 importer）。
- `manualOnly: true` 的 importer 不參與自動偵測，只能用 `as` 指定；`listed: false` 不顯示在對話框選單。

## 安全性與上限

- 外部資料一律視為不可信：先檢查型別與大小，元素再經 `WhiteboardElementValidation`（與雲端協作共用）驗證；不使用 `eval`／`Function`，HTML 只以 `DOMParser('text/html')` 解析成文字，不插入頁面。
- 圖片元素只接受 `data:image/(png|jpeg|webp|gif);base64,…`，上限約 5 MB（data URL 7,000,000 字元）；遠端網址、SVG data URL 或其他 MIME 會被拒絕。超過 2048 px 或約 1.1 MB 的圖片會先縮小／重新編碼，避免 localStorage 自動儲存爆量。SVG 走 `MermaidElement` 的清理流程。
- 文字來源（圖、樹、矩陣、Markdown、純文字）上限 1 MB；JSON 25 MB、10,000 個物件；HTML／SVG 2 MB；圖片檔 20 MB（轉存後仍須 ≤ 5 MB）；批次 50 項；選項 32 個鍵。
- bridge 只接受同 window 且 `source` 正確的訊息；回覆只送回 `event.source`。
- 雲端白板的單一物件上限 4 MB（協作伺服器限制），過大的圖片會被拒絕。
- 唯讀雲端白板拒絕所有匯入（API、bridge、貼上、拖放、對話框）。取代整個白板需要使用者確認，且在雲端白板上一律拒絕。
- 匯入的元素一律重新產生 id；線段只保留指向同批匯入物件的連線。

## 測試

```sh
node --test tests/import.test.js
```

涵蓋偵測、各 importer 解析、驗證拒絕、唯讀、undo／切換、bridge 訊息過濾。瀏覽器端（貼上、拖放、對話框、postMessage）需以實際頁面驗證。
