# Whiteboard 專案地圖（給 AI 快速接手）

> 本文件是維護時的快速導覽，不取代程式碼。遇到差異時，以目前程式碼與測試為準；修改前先看 `git status`，保留既有未提交變更。

若接手帳號、白板分享或多人協作，先讀 [協作實作規劃](collaboration-plan.md)；程式已在本機以真正的 Worker 驗證，部署步驟見 `server/DEPLOYMENT.md`。

## 專案概況

這是一個原生 JavaScript ES module 的 Canvas 白板，沒有前端 bundler，也沒有 TypeScript。入口是根目錄的 `index.html`，主要應用程式在 `js/app.js`。免登入本機模式仍是預設；帳號與雲端白板入口在 `js/network/CloudBoards.js`，Yjs 連線在 `js/network/BoardCollaboration.js`，Worker/D1 API 在 `server/`；`js/core/WhiteboardElementValidation.js` 是 JSON 匯入與雲端元素共用的純資料驗證。雲端功能需要外部設定；未填 `js/cloud-config.js` 時不會載入 Clerk/Yjs 或發出雲端請求。

Node 開發指令：

```sh
npm test
npm run test:browser
```

目前沒有設定 lint、format、build 指令。瀏覽器測試使用 Puppeteer；若涉及 UI、Canvas 或互動，除了單元測試也應跑 browser smoke test。

## 從哪裡開始讀

- `index.html`：頁面 DOM、工具列／面板容器、CDN 函式庫與載入流程；最後由 loader 載入 `js/app.js`。
  - 自己的 JS／CSS 一律以 `檔名?v=發布時間` 載入（`<head>` 第一段 script：用頁面的 Last-Modified 產生 import map 與 preload），因為 Cloudflare 會讓瀏覽器保留檔案 4 小時。**import 不要自己加 `?v=`**，同一個檔案會變成兩份。新增、刪除或改名 `js/` 的檔案後執行 `node tools/module-list.mjs`（`upload-to-github.cmd` 也會執行），新增 CSS 則加進 `STYLES`；`tests/page-files.test.js` 會檢查。
  - 圖示字型只下載 `icon_names` 列出的圖示，用到新圖示要按字母順序加進去。文字物件專用的字型由 `js/core/WebFonts.js` 用到才下載。
  - 啟動失敗時先自動重新下載所有檔案一次，仍失敗才顯示錯誤畫面；啟動後的錯誤只顯示提示，不蓋住白板。
- `js/app.js`：`App` 主控制器。建立所有 manager/UI 元件，負責指標／鍵盤事件分派與元素建立流程。其餘功能拆在 `js/app/`（見下方「App 模組與工具」）。
- `js/app/`：以 mixin 方式安裝到 `App.prototype` 的功能模組——`CameraView`（縮放動畫、滾輪、雙指）、`DataEditor`（側邊編輯器的共用流程與矩陣／堆疊／佇列）、`StructureEditor`（圖／樹編輯器與畫布上的節點操作）、`MarkdownEditor`（Markdown 側欄編輯器，文字操作在 `js/core/MarkdownEditing.js`）、`ElementDialogs`（關閉目前的編輯器）、`InlineEditing`（畫布上的文字與儲存格編輯器）、`MatrixCells`（儲存格選取、導覽、剪貼簿）、`MatrixMarks`（儲存格標記，存在 `highlights`）、`Settings`、`Autosave`；共用常數在 `constants.js`。
- `js/app/`：以 mixin 方式安裝到 `App.prototype` 的功能模組——`CameraView`（縮放動畫、滾輪、雙指）、`DataEditor`（側邊編輯器的共用流程與矩陣／堆疊／佇列）、`StructureEditor`（圖／樹編輯器與畫布上的節點操作）、`MarkdownEditor`（Markdown 側欄編輯器，文字操作在 `js/core/MarkdownEditing.js`）、`ElementDialogs`（關閉目前的編輯器）、`InlineEditing`（畫布上的文字與儲存格編輯器）、`MatrixCells`（儲存格選取、導覽、剪貼簿）、`LineConnections`（線段／箭頭的吸附、跟隨與脫離；端點停在節點圓周）、`SequenceKeys`（堆疊／佇列項目的鍵盤操作）、`Settings`、`Autosave`；共用常數在 `constants.js`。
- `js/tools/`：可插拔畫布工具（`ToolRegistry`）。畫筆 `PenTool`、橡皮擦 `EraserTool` 在這裡；新工具實作 `pointerDown/Move/Up/cancel` 後 `app.tools.register()` 即可，不必改 `app.js`。
- `js/import/`：匯入系統（貼上、拖放、匯入視窗、`window.CPWhiteboard` 與 postMessage 橋接），見 [匯入 API](import-api.md)。
- `js/canvas/Renderer.js`：dirty flag + `requestAnimationFrame` 繪圖循環；按照 `zIndex` 畫元素，再畫選取視覺效果。內容很多時，平移與縮放改由 `js/canvas/SceneCache.js` 移動上一張完整畫面，再分段重畫清晰版；停下 200 ms 後一定直接重畫一次。改變內容要呼叫 `markDirty()`，只改視角時呼叫 `requestFrame()`。
- `js/core/`：共用模型與狀態管理（元素基底、選取、圖層、變形、歷史紀錄、序列化）。
- `js/elements/`：一般形狀、文字、Markdown、筆跡、矩陣、Stack、Queue、Mermaid。
- `js/graph/`：圖與樹（以邊或父節點表示）的解析（`StructureInput.js`）、版面配置、繪製與元素狀態；逐步示範的演算法是純函式：圖在 `Algorithms.js`、矩陣在 `GridAlgorithms.js`，由 `js/ui/AlgorithmPlayer.js` 播放（顏色放在元素的 `overlay`，不存檔）；`js/tree/`：由數值建立的樹（BST／AVL／紅黑樹／層序二元樹）與舊存檔。
- `js/graph/`：圖與樹（以邊或父節點表示）的解析（`StructureInput.js`）、版面配置、繪製與元素狀態；`js/tree/`：由數值建立的樹（BST／AVL／紅黑樹／層序二元樹）與舊存檔。線段樹、二元堆積、樹狀陣列、Trie、並查集由 `js/graph/StructureGenerators.js` 產生一般的 `GraphElement`，輸入與選項存在 `source`；在畫布上手動改名、改權重或加邊後就清除 `source`，成為一般的圖。
- `js/import/`：匯入系統（貼上、拖放、「匯入」對話框、`window.CPWhiteboard` 與 Chrome 插件用的 `postMessage` bridge）；importer 可註冊擴充。格式與安全限制見 [匯入 API](import-api.md)。
- `js/ui/`：畫布外的介面。
  - `Toolbar.js`：左側九個按鈕（手機為底部列）。圖形與矩陣類是群組按鈕，`data-tool` 為最後使用的工具，其餘在 `Flyout.js` 選單；4 與 5 都是「圖 / 樹」（`graph`）。切換到繪圖工具會清除選取。
  - `ToolOptions.js`：工具列旁的「下一個物件」選項（色彩、粗細、透明度），設定值定義在 `ToolSettings.js`。`PropertyPanel.js` 只處理已選取的物件，沒有選取時隱藏。兩者都由 `propertyPanel.update()` 更新。
  - `palette.js`：唯一的預設色票、最近使用的自訂色與色碼轉換；`ColorPalette.js` 是色票元件。元素的 `color` 直接存色碼，改色票不會影響既有白板。
  - `LayerPanel.js`：圖層列表，入口是 `update()`；只渲染可見的列，收合時只更新數量。名稱、編號與筆跡分組的純邏輯在 `js/core/LayerNames.js`。使用者取的名稱存在 `element.label`；編號只在本次開啟期間固定，不會存檔。
  - `SidePanel.js`：所有編輯器共用的側欄外殼；`DataTextArea.js`：有行號與錯誤行標示的輸入框。
  - `I18n.js`：預設語言跟隨瀏覽器（任何 zh 為繁體中文，其餘英文），設定中選過語言後以 `wb_language` 為準。Clerk 的登入視窗不翻譯（`FOREIGN_UI`），它用自己的語言檔 `js/vendor/clerk-zh-TW.js`。
- `css/`：`colors.css` 是設計 token（觸控與手機尺寸也由 token 調整）；`main.css` 是整體基礎；`toolbar.css`、`panels.css` 是主要 UI；`side-panel.css`、`data-editor.css` 是編輯側欄；`arrange.css` 是對齊按鈕；`markdown.css` 是 Markdown 內容排版與編輯側欄。
- `tests/regression.test.js`：Node 原生測試，放資料解析、模型、幾何與 undo/redo 回歸案例。
- `test.js`：Puppeteer 瀏覽器 smoke/regression 測試。
- `server/`：獨立 Cloudflare Worker（Durable Object / Yjs / Clerk / D1 協作後端），不是前端靜態資產；未設定雲端時前端不會載入遠端 SDK 或呼叫它。`server/wrangler.toml` 的 Worker 部署與根目錄前端部署是兩件事。

## 執行期資料流

1. `App` 收到 DOM／Canvas 事件，經 `Camera` 將螢幕座標換成世界座標。
2. `HitTest`、各元素自己的 hit-test 與 `SelectionManager` 決定互動目標。
3. `App`、`Transform` 或 UI 元件更新元素模型；完成一次使用者操作時，把可逆命令送進 `History`。
4. 呼叫 `renderer.markDirty()`，由 `Renderer` 在下一幀重繪。
5. 應用程式會將白板資料存入 localStorage；使用者也可透過 `Serializer` 匯入／匯出 JSON 或 PNG。

常見呼叫鏈：

```text
index.html → App(js/app.js)
           → Camera / SelectionManager / Transform / History / LayerManager
           → Element subclasses
           → Renderer → Canvas
```

座標原則：元素模型通常存世界座標；事件處理要使用 `Camera` 轉換。繪製與 hit-test 都需考慮元素旋轉，修改其中一側時要檢查另一側是否仍與視覺位置一致。尺寸變更也可能改變元素內部幾何，需查看 `onResizeStart`、`onResize` 與 resize-state hook。

## 核心模組責任

- `core/Element.js`：所有元素共用的 id、bounds、旋轉座標、連接埠、樣式與基本 `serialize/deserialize`。
- `core/SelectionManager.js`：選取陣列是 `selectedElements`；提供 `select`、`toggleSelect`、`addToSelection`、`clear` 等方法，沒有 `remove()`。
- `core/History.js`：命令式 undo/redo。新增自訂歷史時，undo 與 redo 都要完整恢復模型、畫面依賴資料及相關連接線；push/undo/redo 也會排程自動儲存。若命令拋錯，命令應留在原堆疊，方便診斷／重試。
- `core/Transform.js`：拖曳、縮放、旋轉、線端點操作的起始快照與完成資訊；App 在完成操作後建立 History 命令。拖曳與矩形類縮放可吸附到其他物件（`update()` 的 `snap` 參數；設定 `snapGuides`，按住 Alt／Ctrl 暫停）：對齊目標在手勢開始時收集一次，略過手寫筆跡與已連接的線；純幾何在 `core/Snapping.js`，輔助線由 `Renderer._drawGuides()` 畫。
- `app/Arrange.js`：屬性面板的對齊／均分按鈕。`app/ImageExport.js`：匯出 PNG 與複製成圖片，有選取時只輸出選取的物件；兩者共用 `Serializer.js` 的 `renderElements()`。
- `core/LayerManager.js`：圖層順序與 `zIndex` 重排，並建立對應歷史紀錄。
- `core/Serializer.js`：JSON 匯入會先驗證並建立完整的新元素集合，成功後才取代目前畫布；成功匯入會清除舊歷史，避免 undo 操作到舊畫布。`core/WhiteboardElementValidation.js` 提供匯入與 Worker 共用的元素 schema 驗證；匯入限制為 25 MB、10,000 個元素、每筆跡 100,000 點，並限制座標和尺寸以避免資源耗盡。
- `canvas/Camera.js`、`Grid.js`、`HitTest.js`：鏡頭座標、格線與共用命中測試。

### 新增一種白板元素時

通常需一起更新：

1. 新增 `js/elements/<Name>Element.js`，繼承 `Element`，定義繪製、資料狀態、序列化；若尺寸會重排內部內容，定義 resize hook/state。
2. 在 `js/app.js` import 類別，接上工具按鈕／建立流程、編輯入口及適當的 undo 命令。
3. 在 `js/core/Serializer.js` 的 `TYPE_MAP` 加入 type 和 class，確保 JSON 匯入可重建該元素；處理特殊資料驗證。
4. 視需求更新 `index.html`、`js/ui/Toolbar.js`、屬性面板、Canvas hit-test／Renderer 或 CSS。
5. 在 `tests/regression.test.js` 加模型、解析與 undo/redo 測試；在 `test.js` 加瀏覽器繪製／互動 smoke test。

不要只加 Toolbar 按鈕或只加 `TYPE_MAP`：互動建立、JSON round-trip、繪製和 undo 是不同路徑。

## App 模組與工具

- 新功能請放在 `js/app/<Feature>.js`（class 方法會被 `installAppModules()` 複製到 `App.prototype`，同名方法重複定義會在載入時直接拋錯）或 `js/tools/`，不要再讓 `app.js` 變長。
- 指標事件順序：`_onPointerDown` 先處理平移／右鍵，接著交給 `app.tools.pointerDown()`；被工具接手的手勢之後的 move/up 都只會送到該工具，`_cancelPointerInteraction()`（雙指縮放、失去 capture）會呼叫工具的 `cancel()`。
- `Renderer` 的 live layer：畫筆繪製、拖曳／縮放／旋轉時，其他元素先畫進離屏 bitmap，每幀只重畫正在變動的元素。若某個互動期間會改變「其他」元素的外觀，需呼叫 `renderer.endLiveLayer()` 或避免使用 live layer。
- 畫筆點為 `{ x, y, p? }`，`p` 是觸控筆壓力（0..1，滑鼠／觸控沒有）。外框由 `js/vendor/perfect-freehand.js`（MIT）產生並依幾何指紋快取成 `Path2D`。

- 匯入的物件放在畫面中央附近的空位（`js/core/FreeSpot.js`），不會疊在既有物件上；拖放則放在游標處。
- 筆跡外框以第一個點為原點快取，平移不會重新計算。
- 本機自動存檔：`js/core/AutosaveStore.js`（localStorage，約 5 MB）；放不下的大白板改存 IndexedDB（`js/core/BrowserDatabase.js`），localStorage 只留一筆指向它的記錄，讀回前載入畫面不會關閉。
- 備份與還原：`js/app/Backup.js` 與 `js/core/BackupFile.js`。支援 File System Access 的瀏覽器把每張改過的白板寫進使用者選的資料夾（一張一個 JSON，不覆寫不是自己建立的檔案，白板刪除後檔案保留）；其他瀏覽器下載全部白板。還原只會新增白板。
- Clerk 登入：以自己的 router 載入，登入登出都不重新整理頁面；用 Google 等方式登入會離開再回來，由 `CloudBoards._resumeSignIn()` 接續。
- 雲端同步：`js/network/CloudBoards.js`（帳號、清單、切換白板、狀態）、`SharePanel.js`（分享）、`BoardCollaboration.js`（Yjs 連線）、`PendingUpdates.js`（伺服器尚未確認的修改，存在瀏覽器的 IndexedDB，下次開啟該白板時補送）、`Presence.js`（協作者頭像與游標；ID 由伺服器指派，沒有其他人在場時不送訊息，唯讀訪客只能看）。`js/vendor/yjs.js` 是 Yjs 13.6.31 與 lib0 0.2.117 的單檔打包，版本必須與 `server/package.json` 相同；重新產生：以 esbuild 打包一個 `export * from 'yjs'` 並匯出 `lib0/encoding` 的 `createEncoder, writeVarUint, writeVarUint8Array, toUint8Array, length` 與 `lib0/decoding` 的 `createDecoder, readVarUint, readVarUint8Array, hasContent` 的檔案（`--bundle --format=esm --minify`）。

## 元素與資料結構

白板主要狀態是 `app.elements`，每一個元素以 `type` 區分並實作 `draw()`、`serialize()`；特殊元素另外負責自己的解析、hit-test 與重建。

- `ShapeElement`：矩形、圓形、橢圓、線與箭頭；線端點可連到其他元素的 connection port。元素改尺寸／位置後，檢查 `App._updateConnectedLines()` 是否需同步。
- `TextElement`：文字及自動尺寸。字型、粗體等變更可能影響寬高，undo/redo 也要重新量測並更新連接線。
- `MatrixElement`：矩陣內容、格線、儲存格選取／高亮與內嵌編輯。文字方向依矩陣旋轉角度吸附到最近的水平或垂直方向。
- `StackElement`、`QueueElement`：陣列式資料結構，共享 `core/DataTokens.js` 的 token 規則。
- `GraphElement`：所有以邊或父節點表示的圖與樹。`parseStructure()`（`js/graph/StructureInput.js`，純函式）自動判斷格式、編號起點、有向與帶權，回傳資料或帶行號的錯誤。`layout`（`auto`／`tree`／`general`）決定畫成有根樹或一般圖，`rootId` 為使用者指定的根（`null` 為自動），`eulerTour` 顯示進出時間，`inputFormat` 為指定的格式；這些欄位都可省略，沒有 `layout` 的舊存檔保留原本的位置。
  - 文字與畫面是同一份資料：畫布上改名、改權重、加邊後一律呼叫 `syncText()` 重寫 `inputText`（含空白或符號的名稱加雙引號）。節點 `id` 不隨改名變動，因為連接線以 `node_<id>` 對應；重複而無法寫進文字的名稱只留在節點的 `label`。
  - `relayout()` 會丟掉手動拖曳的位置；只改權重或標籤時 `setStructure()` 不會移動節點。
- `TreeElement`：由數值建立的樹；`inputMode` 為 `values` 或 `level`（層序，`null` 表示空節點）。其他模式只為讀取舊存檔，第一次修改時由 `treeToGraph()` 換成同 id 的 `GraphElement`，復原會換回來。`TreeElement.deserialize()` 會重建節點物件，所以不要讓跨越重建的歷史命令只捕捉舊 node object；需使用路徑或可重建的識別方式。
- 資料編輯器：`_openElementEditor()`（`js/app/DataEditor.js`）負責預覽、確認（一步復原）與取消（完全還原），新元素在確認時才寫入歷史。新的資料編輯器只需提供 `mount`、`update`、`draft`。
- `PenElement`：自由筆跡幾何存在 `points`；移動／縮放 undo 必須同步點座標，而不只是 element bounds。
- `MarkdownElement`：Marked／KaTeX／highlight.js 產生 HTML，`MarkdownLayout` 讓瀏覽器排版一次後讀回每段文字、框線與公式的位置，直接以 Canvas 文字繪製（不是點陣圖）。使用者只控制寬度，高度永遠跟隨內容（`autoHeight`、`reflow()`）；`width / renderWidth` 是縮放比例，舊白板多半小於 1。
- `ImageElement`：只存 `data:image/(png|jpeg|webp|gif);base64` 圖片（約 5 MB 上限，匯入時大圖會縮小重編碼），不載入遠端網址；縮放固定比例（`keepAspectRatio`）。
- `MermaidElement`：將序列化的 SVG 字串經 DOMParser 清除 script、事件屬性和外部資源後載入為圖片繪製；重載內容時保留白板儲存的縮放尺寸，較舊的非同步圖片也不會覆蓋新資料。目前不呼叫 Mermaid runtime，也不支援 Markdown fenced `mermaid` code block。

### 輸入佔位符規則

`core/DataTokens.js` 將全形／表意空格 `\u3000` 視為「明確空欄位」；一般 ASCII 空格、tab、逗號是分隔符，不代表空欄位。不要改成會把保留佔位符字串誤認成空值的 sentinel 比較。修改矩陣或 Stack/Queue 解析時，補上開頭、結尾、連續空欄及字面上類似 sentinel 的資料測試。

### Markdown 能力與渲染路徑

- `index.html` 載入 Marked 12、Highlight.js 11.11.2、KaTeX 0.16.47 CDN；CDN 腳本與樣式使用 SHA-384 Subresource Integrity，更新版本或檔案時必須同步重新計算 integrity，否則瀏覽器會拒絕載入。Markdown 原始內容最多 1 MB、2,000 行。
- 流程：`MarkdownElement.renderToHTML()`（跳脫原始 HTML、只留安全 URL、KaTeX 前處理會先保護程式碼）→ `MarkdownLayout.layoutMarkdown()`（離屏容器 `.md-render-container`，樣式在 `css/markdown.css`）→ 繪圖指令清單 → `paintMarkdown()`。沒有第二條渲染路徑。
- `MarkdownLayout` 只讀取文字、顏色、背景、框線、圓角、透明度、底線／刪除線、KaTeX 的 SVG、核取方塊與圖片；陰影、漸層、transform 與 `::before` 之類不會畫出來。計算後樣式依「標籤＋class 路徑」快取，所以不要用 `:nth-child` 之類的選擇器改變顏色或框線（表格的 `td + td` 已特別處理）。
- 元素的 `color` 用於所有未指定顏色的文字，繪製時才套用，改色不必重排。
- 網頁字型或圖片較晚載入時會自動重排。讀取存檔後，高度差在 3% 內會保留原值，避免不同電腦的字型造成無意義的同步。
- 外部圖片只以匿名 CORS 載入，載入失敗時顯示替代文字，因此 PNG 匯出不會被污染。
- 編輯器：`js/app/MarkdownEditor.js`，純文字操作在 `js/core/MarkdownEditing.js`（可在 Node 測試）。文字一律用 `document.execCommand('insertText')` 改，瀏覽器的 Ctrl+Z 才有效。一次編輯只有一個復原步驟；本機會自動儲存輸入中的內容，雲端白板則在完成時才送出（`_sharedDraft`；新筆記用 `_live`）。
- 為安全起見，原始 HTML 會被 escape，連結／圖片 URL 僅允許安全 scheme；不要為了支援任意 HTML 而移除這些限制。Mermaid 目前是獨立的 SVG 圖片元素；未使用的 Mermaid runtime 不載入，避免擴大 CDN 攻擊面。

## 修改慣例與高風險點

1. 先讀相關元素類別、其 Renderer/Parser、`App` 的事件入口和回歸測試；不要只改畫圖而忽略 hit-test 或反向操作。
2. 使用 `History` helper 或明確自訂命令。歷史命令必須對稱；重建模型時，避免保存會變成 stale reference 的物件引用。
3. 改尺寸時一起檢查內部幾何、文字尺寸、Pen 點座標、Tree/Graph 節點和連接線。
4. 改解析器時遵守現有上限與「輸入錯誤不可破壞舊資料」的行為；匯入 JSON 也需保留先驗證後提交的流程。
5. Canvas 繪製應使用 `save()/restore()` 隔離 context 狀態，並只在模型變更後標記 renderer dirty。
6. 修改 CSS 時先確認對應 DOM selector；樣式設計 token 優先放 `css/colors.css`，避免把外觀邏輯塞進模型。
7. 雲端程式一律經過 `CloudBoards` 與 Worker API；設定留空時必須保持本機免登入模式。

## 部署邊界

- 前端靜態資產位於 repository 根目錄（`index.html`、`js/`、`css/`）；`CNAME` 記錄自訂網域。repository 內沒有 Pages build workflow/config，因此只看 Git push 不能證明靜態網站已部署；應在實際託管平台確認該 commit 的部署狀態，必要時比對線上資產。
- Worker 設定位於 `server/wrangler.toml`，Worker 名稱為 `whiteboard-server`，入口 `server/src/index.js`。D1 migration 在 `server/migrations/`；D1 binding、Clerk secret、ticket secret、精確 CORS/authorized parties 與前端公開設定步驟見 `server/DEPLOYMENT.md`。
- `server/src/auth.mjs` 驗證 Clerk Bearer token 並限制 authorized parties；`server/src/api.mjs` 執行 board owner/member ACL、唯讀分享連結與單次 WebSocket ticket。Worker WebSocket 每個訊息重查 ACL，Durable Object 另以 alarm 檢查休眠後連線；不依賴記憶體 socket Map。尚未完成實際部署設定和雙使用者驗收時，不可稱為 production-ready。
- Worker 若使用手動 Wrangler 部署，Git push 不會自動發布 Worker；只有 Cloudflare Workers Builds 已連接此 repository/branch 時，push 才會觸發 Worker build。部署 Worker 可能影響線上服務，沒有使用者明確要求時只檢查、不部署。
- 前端雲端入口存在不代表生產設定或服務已部署。處理協作／資安需求時分別確認：`js/cloud-config.js` 是否設定、前端是否發請求、D1 migration 是否套用、Worker 是否部署及 ACL 是否通過負向測試。
- repository 沒有 `.gitignore`，而根目錄與 `server/` 的 `node_modules` 合計有 5,583 個已追蹤檔案；套件安裝／更新可能造成大量 vendor 差異。調整依賴前先檢查 `git status`，若要改善此結構，需另案移除已追蹤的依賴檔並新增 ignore 規則；單加 `.gitignore` 不會停止追蹤既有檔案。

## 驗證與接手流程

開始工作：

```sh
git status --short
```

先辨認使用者既有的 dirty files；除非任務要求，不覆寫、不重置、不順手提交。完成程式修改後：

```sh
npm test
npm run test:browser
git diff --check
```

瀏覽器差異（已在 Firefox 136 與 WebKitGTK 2.52 實測）：不要用正規表示式的 lookbehind（Safari 16.4 以前整個檔案會載入失敗，`tests/browser-differences.test.js` 會擋）；WebKit 的 `Range.getClientRects()` 會在換行處多回寬度 0 的方框；右鍵選單打開後不一定會收到 `pointerup`。

沒有 formatter/linter 腳本時，不要假稱跑過格式化；可用 `git diff --check`、`node --check <file>` 和測試驗證。只有使用者明確要求時才 commit/push。
