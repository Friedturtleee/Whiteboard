# Whiteboard 專案地圖（給 AI 快速接手）

> 本文件是維護時的快速導覽，不取代程式碼。遇到差異時，以目前程式碼與測試為準；修改前先看 `git status`，保留既有未提交變更。

若接手雲端白板、分享或多人協作，先讀 [協作實作規劃](collaboration-plan.md)；程式已在本機以真正的 Worker 驗證，部署步驟見 `server/DEPLOYMENT.md`。

## 專案概況

這是一個原生 JavaScript ES module 的 Canvas 白板，沒有前端 bundler，也沒有 TypeScript。入口是根目錄的 `index.html`，主要應用程式在 `js/app.js`。本機模式是預設；雲端白板不用帳號（以同步碼與分享連結分辨身分），入口在 `js/network/CloudBoards.js`，Yjs 連線在 `js/network/BoardCollaboration.js`，Worker/D1 API 在 `server/`；`js/core/WhiteboardElementValidation.js` 是 JSON 匯入與雲端元素共用的純資料驗證。雲端功能需要外部設定；未填 `js/cloud-config.js` 時不會載入 Yjs 或發出雲端請求。

Node 開發指令：

```sh
npm test
npm run test:browser
```

目前沒有設定 lint、format、build 指令。瀏覽器測試使用 Puppeteer；若涉及 UI、Canvas 或互動，除了單元測試也應跑 browser smoke test。

## 從哪裡開始讀

- `index.html`：頁面 DOM、工具列／面板容器與載入流程；最後由 loader 載入 `js/app.js`。
  - 自己的 JS／CSS 一律以 `檔名?v=發布時間` 載入（`<head>` 第一段 script：用頁面的 Last-Modified 產生 import map 與 preload），因為 Cloudflare 會讓瀏覽器保留檔案 4 小時。**import 不要自己加 `?v=`**，同一個檔案會變成兩份。新增、刪除或改名 `js/` 的檔案後執行 `node tools/module-list.mjs`（`upload-to-github.cmd` 也會執行），新增 CSS 則加進 `STYLES`；`tests/page-files.test.js` 會檢查。
  - 圖示字型只下載 `icon_names` 列出的圖示，用到新圖示要按字母順序加進去。文字物件專用的字型由 `js/core/WebFonts.js` 用到才下載。
  - 啟動失敗時先自動重新下載所有檔案一次，仍失敗才顯示錯誤畫面；啟動後的錯誤只顯示提示，不蓋住白板。
  - `window.__whiteboard` 必須在 `new App()` 之後才設定，載入流程以它判斷啟動完成。啟動後 `index.html` 才把 `WHITEBOARD_FILES` 送給 `sw.js`，整批檔案到齊後一次換成新的離線版本；不要改回逐檔取代。跨網域的樣式與字型要加 `crossorigin`，否則 `sw.js` 看不到狀態碼，就不會保存。`404.html` 會出現在任何深度的網址，連結必須以 `/` 開頭。
- 螢幕鍵盤蓋住頁面時，`js/ui/Interface.js` 的 `watchKeyboard()` 把高度寫進 CSS 變數 `--keyboard`；靠底部或有最大高度的面板用 `--keyboard`／`--free-height`，不要直接用 `100vh`。
- 鍵盤焦點：用滑鼠或手指按下的面板／工具列按鈕不可留住焦點，否則接著打的數字、方向鍵、Delete 都到不了白板。`js/ui/Interface.js` 的 `giveKeyboardBack()` 統一處理；新增面板時把它的選擇器加進去。純鍵盤操作時焦點仍留在按鈕上。
- 儲存格輸入：單擊或雙擊只對那一格；選取多格時直接打字會寫進每一格（`_typeIntoCells()`，輸入中的預覽放在 `matrix._editedFill`），Enter／F2 才開啟可逐格輸入的側邊編輯器。以打字或 Tab 開始的編輯，方向鍵會存檔並移到下一格。屬性面板的推入／彈出與插入／刪除欄列在 `js/app/DataActions.js`，每按一次是一步復原（`_changeData()`）。只有單獨選取的物件可以有選取的格或項目，其他的由 `_dropStrayCellSelections()` 清掉。Ctrl+A 先選整個矩陣，再按一次才選整個白板。哪些字母算輸入、哪些算工具快捷鍵，由 `_typesIntoCell()` 決定。
- `js/app.js`：`App` 主控制器。建立所有 manager/UI 元件，負責指標／鍵盤事件分派與元素建立流程。其餘功能拆在 `js/app/`（見下方「App 模組與工具」）。
- `js/app/`：以 mixin 方式安裝到 `App.prototype` 的功能模組——`CameraView`（縮放動畫、滾輪、雙指）、`DataEditor`（側邊編輯器的共用流程與矩陣／堆疊／佇列）、`StructureEditor`（圖／樹編輯器與畫布上的節點操作）、`MarkdownEditor`（Markdown 側欄編輯器，文字操作在 `js/core/MarkdownEditing.js`）、`ElementDialogs`（關閉目前的編輯器）、`InlineEditing`（畫布上的文字與儲存格編輯器）、`MatrixCells`（儲存格選取、導覽、剪貼簿）、`MatrixMarks`（儲存格標記，存在 `highlights`）、`MatrixSums`（矩陣的前綴和與差分，以 BigInt 精確計算，含小數）、`ObjectCommands`（複製、貼上、再製與刪除整個物件）、`LineConnections`（線段／箭頭的吸附、跟隨與脫離；端點停在節點圓周）、`SequenceKeys`（堆疊／佇列項目的鍵盤操作）、`Settings`、`Autosave`；共用常數在 `constants.js`。
- `js/tools/`：可插拔畫布工具（`ToolRegistry`）。畫筆 `PenTool`、橡皮擦 `EraserTool` 在這裡；新工具實作 `pointerDown/Move/Up/cancel` 後 `app.tools.register()` 即可，不必改 `app.js`。
- `js/import/`：匯入系統（貼上、拖放、匯入視窗、`window.CPWhiteboard` 與 postMessage 橋接），見 [匯入 API](import-api.md)。
- `js/canvas/Renderer.js`：dirty flag + `requestAnimationFrame` 繪圖循環；按照 `zIndex` 畫元素，再畫選取視覺效果。內容很多時，平移與縮放改由 `js/canvas/SceneCache.js` 移動上一張完整畫面，再分段重畫清晰版；停下 200 ms 後一定直接重畫一次。改變內容要呼叫 `markDirty()`，只改視角時呼叫 `requestFrame()`。
- `js/core/`：共用模型與狀態管理（元素基底、選取、圖層、變形、歷史紀錄、序列化）。
- `js/elements/`：一般形狀、文字、Markdown、筆跡、矩陣、Stack、Queue、Mermaid。
- `js/graph/`：圖與樹（以邊或父節點表示）的解析（`StructureInput.js`）、版面配置、繪製與元素狀態；`js/tree/`：由數值建立的樹（BST／AVL／紅黑樹／層序二元樹）與舊存檔。逐步示範的演算法是純函式：圖在 `Algorithms.js`（樹與線段樹在 `TreeAlgorithms.js`，二分圖與最大流在 `FlowAlgorithms.js`，共用的步驟紀錄在 `AlgorithmSteps.js`）、矩陣在 `GridAlgorithms.js`，由 `js/ui/AlgorithmPlayer.js` 播放（顏色放在元素的 `overlay`，不存檔）。線段樹、二元堆積、樹狀陣列、Trie、並查集由 `js/graph/StructureGenerators.js` 產生一般的 `GraphElement`，輸入與選項存在 `source`；在畫布上手動改名、改權重或加邊後就清除 `source`，成為一般的圖。例外是線段樹的葉節點：改它會寫回 `source.input` 並重算上面的節點。線段樹標籤是「值換行 [l,r]」，`splitRangeLabel()` 也讀舊存檔的相反順序。
- `js/import/`：匯入系統（貼上、拖放、「匯入」對話框、`window.CPWhiteboard` 與 Chrome 插件用的 `postMessage` bridge）；importer 可註冊擴充。格式與安全限制見 [匯入 API](import-api.md)。
- `js/ui/`：畫布外的介面。
  - `Toolbar.js`：左側九個按鈕（手機為底部列）。圖形與矩陣類是群組按鈕，`data-tool` 為最後使用的工具，其餘在 `Flyout.js` 選單；4 與 5 都是「圖 / 樹」（`graph`）。切換到繪圖工具會清除選取。
  - `ToolOptions.js`：工具列旁的「下一個物件」選項（色彩、粗細、透明度），設定值定義在 `ToolSettings.js`。`PropertyPanel.js` 只處理已選取的物件，沒有選取時隱藏。兩者都由 `propertyPanel.update()` 更新。
  - `palette.js`：唯一的預設色票、最近使用的自訂色與色碼轉換；`ColorPalette.js` 是色票元件。元素的 `color` 直接存色碼，改色票不會影響既有白板。
  - `PropertyEdit.js`：屬性面板的每一種修改都經過它：`preview()` 可呼叫多次，`commit()` 只留一個復原步驟，`cancel()` 完全還原；面板不直接改物件欄位。筆跡的外框由點算出，移動或縮放要改點。
  - 快捷鍵的字母用 `ShortcutKey.js` 的 `shortcutKey(event)` 比對，否則非拉丁字母的鍵盤會失效；文字欄位的 keydown 用 `isImeKey()`（`js/core/InputMethod.js`）排除輸入法按鍵，只看 `isComposing` 在 Safari 不夠。
  - `LayerPanel.js`：圖層列表，入口是 `update()`；只渲染可見的列，收合時只更新數量。名稱、編號與筆跡分組的純邏輯在 `js/core/LayerNames.js`。使用者取的名稱存在 `element.label`，並設 `labelIsCustom`（之後不再套用隱藏機器名稱的規則）；編號只在本次開啟期間固定，不會存檔。
  - `SidePanel.js`：所有編輯器共用的側欄外殼；`DataTextArea.js`：有行號與錯誤行標示的輸入框。
  - `I18n.js`：預設語言跟隨瀏覽器（任何 zh 為繁體中文，其餘英文），設定中選過語言後以 `wb_language` 為準。「前綴：原因」這類訊息的前綴寫進 `PREFIXES`，原因會跟著翻譯；`tests/panels.test.js` 會檢查程式與雲端服務的訊息兩種語言都有。
- `css/`：`colors.css` 是設計 token（觸控與手機尺寸也由 token 調整）；`main.css` 是整體基礎；`toolbar.css`、`panels.css` 是主要 UI；`side-panel.css`、`data-editor.css` 是編輯側欄；`arrange.css` 是對齊按鈕；`markdown.css` 是 Markdown 內容排版與編輯側欄。
- `tests/regression.test.js`：Node 原生測試，放資料解析、模型、幾何與 undo/redo 回歸案例。
- `test.js`：Puppeteer 瀏覽器 smoke/regression 測試。
- `server/`：獨立 Cloudflare Worker（Durable Object / Yjs / D1 協作後端），不是前端靜態資產；未設定雲端時前端不會呼叫它。`server/wrangler.toml` 的 Worker 部署與根目錄前端部署是兩件事。

## 執行期資料流

1. `App` 收到 DOM／Canvas 事件，經 `Camera` 將螢幕座標換成世界座標。
2. `HitTest`、各元素自己的 hit-test 與 `SelectionManager` 決定互動目標。
3. `App`、`Transform` 或 UI 元件更新元素模型；完成一次使用者操作時，把可逆命令送進 `History`。
4. 呼叫 `renderer.markDirty()`，由 `Renderer` 在下一幀重繪。
5. 應用程式會將白板資料存入 localStorage；使用者也可透過 `Serializer` 匯入／匯出 JSON，或匯出 PNG、SVG。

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
- `core/History.js`：命令式 undo/redo。新增自訂歷史時，undo 與 redo 都要完整恢復模型、畫面依賴資料及相關連接線；push/undo/redo 也會排程自動儲存。若命令拋錯，命令應留在原堆疊，方便診斷／重試。交給 `pushAdd()` 的陣列不要同時當成 `selectedElements`（選取會直接改它）。復原時以 id 找物件，因為跟隨別的分頁後，畫面上可能是另一個同 id 的物件。
- `core/Transform.js`：拖曳、縮放、旋轉、線端點操作的起始快照與完成資訊；App 在完成操作後建立 History 命令。拖曳與矩形類縮放可吸附到其他物件（`update()` 的 `snap` 參數；設定 `snapGuides`，按住 Alt／Ctrl 暫停）：對齊目標在手勢開始時收集一次，略過手寫筆跡與已連接的線；純幾何在 `core/Snapping.js`，輔助線由 `Renderer._drawGuides()` 畫。縮放時 `onResize()` 可自行決定最後的寬高，位置一律由 `_anchorResized()` 計算，元素不要自己修正 x/y。拖曳中的大小以 `withinReach()` 限制，不會做出載入時被拒絕的尺寸。
- `app/Arrange.js`：屬性面板的對齊／均分按鈕。`app/ImageExport.js`：匯出與複製 PNG、SVG，有選取時只輸出選取的物件；都由 `core/BoardImage.js` 產生。
- 圖片的底色是設定 `imagePaper`：`white`（預設）、`transparent`、`dark`。前兩種由 `core/PaperColors.js` 的 `onPaper(ctx)` 換色，物件照常用深色背景的顏色畫，不需要知道底色：灰階的線與字明暗對調，彩色的加深到看得清楚，深色背景變白，標記顏色保留，文字依底下的顏色決定深淺。例外寫在 `KEPT_FILLS`（紅黑樹的黑節點）。
- SVG 由 `core/SvgContext.js` 產生：它實作物件會用到的 canvas 方法，輸出向量線條和真正的文字。物件的 `draw()` 用到新的 canvas 方法時，這裡也要加。`Path2D` 讀不回內容，所以畫筆改用 `ctx.createPath()`，Markdown 的公式另外帶著 `svgPath`。匯出檔案時 `core/SvgFonts.js` 會內嵌英數與數學字型（中日韓字型太大，不內嵌）；複製時不內嵌。
- `core/LayerManager.js`：圖層順序與 `zIndex` 重排，並建立對應歷史紀錄；四個移動方法可傳入一個或多個物件，多個物件整塊移動。`selectedElements` 是點選的順序，需要上下層順序時用 `_selectionInBoardOrder()`。
- `core/Serializer.js`：JSON 匯入會先驗證並建立完整的新元素集合，成功後才取代目前畫布；成功匯入會清除舊歷史，避免 undo 操作到舊畫布。`core/WhiteboardElementValidation.js` 提供匯入與 Worker 共用的元素 schema 驗證；匯入限制為 25 MB、10,000 個元素、每筆跡 100,000 點，並限制座標和尺寸以避免資源耗盡。自己存的白板（自動存檔、備份）以 `saved: true` 載入：不限物件數，讀不出來的物件略過並回報數量，壞掉的視角忽略。畫布操作不能做出載入時會被拒絕的資料，上限從 `WhiteboardElementValidation.js` 匯入。
- `canvas/Camera.js`、`Grid.js`、`HitTest.js`：鏡頭座標、格線與共用命中測試。畫面最小縮放是 `MIN_VIEW_ZOOM`；`MIN_CAMERA_ZOOM` 是存檔與雲端接受的下限，伺服器也在用，不要調高。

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
- 手指按下就會完成的動作（放置文字、Markdown、圖、樹，替節點上色，關閉開著的面板）要經過 `_holdPress()` 等手指放開，因為第二根手指可能把它變成雙指縮放；新增這類工具時加進 `PLACING_TOOLS`（`js/app/CameraView.js`）。觸控筆操作時忽略手指。第二根手指落下時，`_restoreSelection()` 把選取還原成第一根手指按下之前的樣子。
- iPhone／iPad 不會送出 `contextmenu`，長按選單由 `_startLongPress()` 開啟。手指放開時才打開的面板或選單，`_onTouchEnd()` 會擋掉同一次點擊，否則會按到剛好出現在手指下的按鈕。
- 取代整張白板之前先呼叫 `_keepOpenEdits()`，否則還開著的編輯器會把舊物件放進新白板。復原／重做按鈕走 `_stepHistory()`，會先確認開著的編輯器。在畫布上修改正在編輯的元素時呼叫 `_joinOpenEdit(element)`，回傳 `true` 表示已併入那次編輯，不要再寫入歷史。
- 連接點：`getConnectionPorts()` 與 `findNearestConnectionPort()` 必須一起覆寫。線是否跟著別的物件由 `connectedLines()`（`js/core/Transform.js`）判斷；刪除物件時不清掉連接資料，復原後線會重新接上。
- `Renderer` 的 live layer：畫筆繪製、拖曳／縮放／旋轉時，其他元素先畫進離屏 bitmap，每幀只重畫正在變動的元素。內容很多時（`SceneCache.isHeavy`），框選、新增元素、拖曳節點與拉新的邊也是如此；其間經過 `History` 的變更會讓 bitmap 重畫。若某個互動期間會改變「其他」元素的外觀，需呼叫 `renderer.endLiveLayer()` 或避免使用 live layer。
- 畫筆點為 `{ x, y, p? }`，`p` 是觸控筆壓力（0..1，滑鼠／觸控沒有）。外框由 `js/vendor/perfect-freehand.js`（MIT）產生並依幾何指紋快取成 `Path2D`。

- 匯入的物件放在畫面中央附近的空位（`js/core/FreeSpot.js`），不會疊在既有物件上；拖放則放在游標處。
- 筆跡外框以第一個點為原點快取，平移不會重新計算。
- 本機自動存檔：`js/core/AutosaveStore.js`（localStorage，約 5 MB）；放不下的大白板由 `js/core/StoredBoard.js` 分成每段 30,000 字存進 IndexedDB（Chrome 在重新整理時會丟掉超過 64 KB 的單筆寫入；舊版存成一整筆，仍可讀取），localStorage 只留一筆指向它的記錄。讀寫與刪除都經過這個檔案；`withStore()` 的寫入會立刻 `commit()`，所以一次交易的所有請求要同步發出。存檔損毀又沒有備份時，自動儲存維持暫停，要覆寫（點「未儲存」或匯入 JSON）都先經過 `_mayOverwriteDamagedSave()`；切換或新增白板時，畫面上新增的內容另存成新白板。
- 同一張白板開在多個分頁：`js/app/OtherTabs.js` 的 `_synced` 記住這個分頁最後讀到或寫入的內容（`text`），以及它載入後在這裡的樣子（`own`；載入時程式自己會調整文字大小、線的端點，不能當成使用者的修改）。儲存前發現別的分頁存過，就用 `js/core/BoardMerge.js` 逐一物件合併；兩邊都改了同一個物件時，另一邊的版本存成副本。每次存檔帶有 `save: { id, after }`（`after` 是它接續的存檔，由新到舊）：兩個分頁同時存檔時，被蓋掉的一方會從 `_synced.previous` 重新合併。程式自己調整物件時包在 `_adjustBoard()` 裡。正在編輯的物件被別的分頁改過時，合併等編輯結束；物件被換掉後清除復原紀錄。寫入本機存檔一律走 `_writeAutosave()`，否則會蓋掉別的分頁。
- 備份與還原：`js/app/Backup.js` 與 `js/core/BackupFile.js`。支援 File System Access 的瀏覽器把每張改過的白板寫進使用者選的資料夾（一張一個 JSON，不覆寫不是自己建立的檔案，白板刪除後檔案保留）；其他瀏覽器下載全部白板。還原只會新增白板，一張失敗不影響其他張。自動備份的設定（含檔案清單）以 IndexedDB 為準，所有分頁共用；每次執行在 `navigator.locks` 裡重新讀取，修改設定也要排隊。
- 雲端身分：沒有帳號。`js/network/CloudIdentity.js` 在第一次另存到雲端時產生同步碼（25 個 Crockford Base32 字元，125 位元），存在 localStorage；擁有同步碼就等於擁有白板。每組碼另有隨機的本機 `id`，快取與待送修改的鍵只用它，同步碼不可出現在網址、鍵名或錯誤訊息裡。換碼時舊碼留在裝置上可以換回。用連結開啟的白板以 `guest` 為身分，連結權杖記在同一個檔案。`SyncCodePanel.js` 是同步碼的介面。
- 雲端同步：`js/network/CloudBoards.js`（清單、切換白板、狀態；`access` 記住白板是用同步碼還是連結開啟的，連線期間不變）、`SharePanel.js`（可編輯與唯讀連結）、`BoardCollaboration.js`（Yjs 連線）、`PendingUpdates.js`（伺服器尚未確認的修改，存在瀏覽器的 IndexedDB，下次開啟該白板時補送）、`Presence.js`（協作者頭像與游標；ID 由伺服器指派，沒有其他人在場時不送訊息，唯讀訪客只能看）。`js/vendor/yjs.js` 是 Yjs 13.6.31 與 lib0 0.2.117 的單檔打包，版本必須與 `server/package.json` 相同；重新產生：以 esbuild 打包一個 `export * from 'yjs'` 並匯出 `lib0/encoding` 的 `createEncoder, writeVarUint, writeVarUint8Array, toUint8Array, length` 與 `lib0/decoding` 的 `createDecoder, readVarUint, readVarUint8Array, hasContent` 的檔案（`--bundle --format=esm --minify`）。
  - 共享格式在 `js/core/SharedElement.js`（瀏覽器與伺服器共用）：必須互相吻合的欄位（尺寸、矩陣內容、圖的節點與邊等）放在同一個 `content` 鍵，兩人同時修改時整份取一人的版本；只有「不論其他欄位是什麼都合法」的欄位才能列進 `FIELDS`，新欄位自動屬於 `content`。10 萬字以內的文字與 Markdown 逐字合併。欄位沒有值時寫成 `null`，不可刪除鍵。
  - 共享文件的 `zIndex` 是固定位置（可以是小數），由 `js/core/ElementOrder.js` 的 `stackingPositions()` 決定，只有真正移動的物件會改變；本機的 `zIndex` 只是索引，不可直接寫進共享文件。
  - 寫入共享文件一律經過 `_commit()`，每批最多 2 MB（伺服器拒收超過 5 MB 的訊息）；同一指令的多批以相同的 `step` 一次復原。尚未確認的更新依序留在 `outbox`。套用別人的修改前先寫入本機剛做的修改（`flushBeforeRemoteChange()`），拖曳途中除外。
  - 協作者改了正在編輯的物件時由 `_mergeRemoteIntoEditor()` 合併，無法合併的文字存成副本；新的畫布內編輯器要在 `_inlineEdit` 提供 `value` 與 `reopen(before)`，後者要找到「同一個值」現在的位置（`before` 是合併前的狀態），找不到就不開。輸入途中就改動模型的編輯器（樹的值與權重）在 `_syncLocalState()` 裡略過。
  - 切換白板以 `boardOpenRevision` 決定誰有效，每個 `await` 之後都要確認。失敗後用 `_restoreAccess()` 還原唯讀狀態，不要先記住舊值。離開雲端白板一律經過 `_mayLeave()`。切換本機白板之前呼叫 `cancelOpening()`，否則還在開啟的雲端白板會蓋掉新的本機白板。`connection.status` 只描述連線；雲端不收的內容記在 `syncError`，`localDirty` 表示畫面上有內容還沒進入共享文件。送上雲端前用 `BoardCollaboration.problemWith(elements)` 檢查。
  - 連結失效或白板被刪除時，伺服器沒收到的修改由 `_storeDraft()` 存成草稿：每份草稿自成一筆 localStorage（`…_recovery_<隨機 id>`），不可與快取共用鍵，因為另一個分頁可能還在用同一張白板。草稿存不下時（`draftUnsaved`）不可清掉 IndexedDB 裡待送的修改。快取的 `records` 列出它包含哪些待送修改，`_rescueWaitingEdits()` 只把這些變成草稿；雲端白板第一次同步完成之前不寫快取，因為畫面還是空的。
  - 伺服器對每個連線只回答一次「給我整張白板」，前端也只在連線開啟時問一次。
  - 伺服器對欄位的限制不可比 `validateWhiteboardElement` 嚴格，否則使用者會被踢出白板；上限改 `WhiteboardElementValidation.js` 匯出的常數，兩邊共用。伺服器只接受讀得到的 Yjs 內容（`rejectHiddenContent()`），可見內容上限 25 MB，資料庫裡的文件壓縮後上限 50 MB。房間信任 `X-Whiteboard-*` 標頭，所以 `handleWebSocket()` 不可轉送訪客的請求標頭。
  - 測試：`tests/collaboration.test.js`、`tests/cloud-limits.test.js` 在 Node 執行真正的 `WhiteboardRoom` 與多個用戶端，新增物件類型時在 `STATES` 加入幾種合法狀態；真正的 Worker 環境用 `server/e2e.mjs`。

## 元素與資料結構

白板主要狀態是 `app.elements`，每一個元素以 `type` 區分並實作 `draw()`、`serialize()`；特殊元素另外負責自己的解析、hit-test 與重建。

- `ShapeElement`：矩形、圓形、橢圓、線與箭頭；線端點可連到其他元素的 connection port。元素改尺寸／位置後，檢查 `App._updateConnectedLines()` 是否需同步。
- `TextElement`：文字及自動尺寸。字型、粗體等變更可能影響寬高，undo/redo 也要重新量測並更新連接線。
- `MatrixElement`：矩陣內容、格線、儲存格選取／高亮與內嵌編輯。`indexBase`（`null`／0／1）是括號外的列、欄索引，只畫在 `getBounds()` 之外約 10 px，不改變尺寸；演算法示範的說明用同一種編號。文字方向依矩陣旋轉角度吸附到最近的水平或垂直方向。
- `StackElement`、`QueueElement`：陣列式資料結構，共享 `core/DataTokens.js` 的 token 規則。
- `GraphElement`：所有以邊或父節點表示的圖與樹。`parseStructure()`（`js/graph/StructureInput.js`，純函式）自動判斷格式、編號起點、有向與帶權，回傳資料或帶行號的錯誤。`layout`（`auto`／`tree`／`general`）決定畫成有根樹或一般圖，`rootId` 為使用者指定的根（`null` 為自動），`eulerTour` 顯示進出時間，`inputFormat` 為指定的格式；這些欄位都可省略，沒有 `layout` 的舊存檔保留原本的位置。
  - 文字與畫面是同一份資料：畫布上改名、改權重、加邊後一律呼叫 `syncText()` 重寫 `inputText`（含空白或符號的名稱加雙引號）。節點 `id` 不隨改名變動，因為連接線以 `node_<id>` 對應；重複而無法寫進文字的名稱只留在節點的 `label`。
  - `parseStructure()` 對含 `null`／`none`／`nil` 的數值列表加上 `levelOrder: true`（層序二元樹）。文字本身指定的根由 `setStructure()` 寫入 `rootId`，`readStructureState()` 不會把它當成使用者選的根。修改格式判斷前，用大量輸入比較新舊結果。
  - 演算法的權重全是整數時用 `BigInt`（不能和 `Infinity` 或一般數字相加，排序不能用相減）；每一步都保存整張圖，步數可能很多的演算法要設上限（`MAX_UPDATE_STEPS`）。
  - `relayout()` 會丟掉手動拖曳的位置；只改權重或標籤時 `setStructure()` 不會移動節點。
- `TreeElement`：由數值建立的樹；`inputMode` 為 `values` 或 `level`（層序，`null` 表示空節點）。其他模式只為讀取舊存檔，第一次修改時由 `treeToGraph()` 換成同 id 的 `GraphElement`，復原會換回來。`TreeElement.deserialize()` 會重建節點物件，所以不要讓跨越重建的歷史命令只捕捉舊 node object；需使用路徑或可重建的識別方式。`TreeParser.listText()`（去掉個數行與 `root =`）只能用在新的輸入，讀舊存檔的 `buildFromText()` 不可使用。
- 多筆測資：`splitTestCases()`（`js/graph/TestCases.js`，純函式）把「T 加 T 張圖」拆開，看起來像一張圖的輸入一律回傳 `null`。編輯器把第一筆放進正在編輯的元素，其餘放在 `edit.extras`；確認前只由 `app._previewElements` 畫出來，不在 `app.elements`，確認時才一起成為一步復原。
- 原處改值：節點、權重、儲存格與佇列項目共用 `_standInForValue()`（`js/app/InlineEditing.js`）。輸入框沒有外框，字型、大小、位置與畫布相同；元素的 `_editedValue`（不存檔）讓畫布略過該值。`Renderer` 每次重畫後呼叫 `_inlineEdit.place()`，所以平移與縮放不必結束編輯。
- 資料編輯器：`_openElementEditor()`（`js/app/DataEditor.js`）負責預覽、確認（一步復原）與取消（完全還原），新元素在確認時才寫入歷史。新的資料編輯器只需提供 `mount`、`update`、`draft`；可另外提供 `reload(edit)`，把畫布上的修改讀回輸入框。
- `PenElement`：自由筆跡幾何存在 `points`；移動／縮放 undo 必須同步點座標，而不只是 element bounds。
- `MarkdownElement`：Marked／KaTeX／highlight.js 產生 HTML，`MarkdownLayout` 讓瀏覽器排版一次後讀回每段文字、框線與公式的位置，直接以 Canvas 文字繪製（不是點陣圖）。使用者只控制寬度，高度永遠跟隨內容（`autoHeight`、`reflow()`）；`width / renderWidth` 是縮放比例，舊白板多半小於 1。
- `ImageElement`：只存 `data:image/(png|jpeg|webp|gif);base64` 圖片（約 5 MB 上限，匯入時大圖會縮小重編碼），不載入遠端網址；縮放固定比例（`keepAspectRatio`）。
- `MermaidElement`：將序列化的 SVG 字串經 DOMParser 清除 script、事件屬性和外部資源後載入為圖片繪製；重載內容時保留白板儲存的縮放尺寸，較舊的非同步圖片也不會覆蓋新資料。目前不呼叫 Mermaid runtime，也不支援 Markdown fenced `mermaid` code block。

### 輸入佔位符規則

`core/DataTokens.js` 將全形／表意空格 `\u3000` 視為「明確空欄位」；一般 ASCII 空格、tab、逗號是分隔符，不代表空欄位。不要改成會把保留佔位符字串誤認成空值的 sentinel 比較。修改矩陣或 Stack/Queue 解析時，補上開頭、結尾、連續空欄及字面上類似 sentinel 的資料測試。匯入時不要用 `trim()`，改用 `js/import/textUtils.js` 的 `trimRow()`／`trimRowEnd()`；含全形空格的文字一律視為沒有大小標頭。每段貼上的文字都會跑過所有匯入器的 `detect()`，正規表示式必須是線性時間。

貼上題目範例時，`js/import/textUtils.js` 的 `readSample()` 先取出「Input／Output」標籤之間或 `n = 5, edges = […]` 裡的資料；`matrixImporter.js` 的 `contestTables()` 去掉 `N`、`N M`、`T` 標頭並分開多組測資；`structureImporter.js` 認得點權、二分圖、源點匯點與父節點加查詢。原則是「看起來像標頭的第一列，仍可能是資料」：放寬規則前，先把會誤判的例子加進 `tests/paste-ambiguous.test.js`。

### Markdown 能力與渲染路徑

- `js/elements/MarkdownLibraries.js` 在第一則 Markdown 筆記需要時才載入 Marked 12、Highlight.js 11.11.2、KaTeX 0.16.47 CDN（啟動後閒置時先下載但不執行，離線副本也因此有這些檔案）。啟動不可等待其他網域：`index.html` 的 Google Fonts 樣式以 `media="print"` 載入，到了才套用；CDN 腳本與樣式使用 SHA-384 Subresource Integrity，更新版本或檔案時必須同步重新計算 integrity，否則瀏覽器會拒絕載入。Markdown 原始內容最多 1 MB、2,000 行。
- 流程：`MarkdownElement.renderToHTML()`（跳脫原始 HTML、只留安全 URL、KaTeX 前處理會先保護程式碼）→ `MarkdownLayout.layoutMarkdown()`（離屏容器 `.md-render-container`，樣式在 `css/markdown.css`）→ 繪圖指令清單 → `paintMarkdown()`。沒有第二條渲染路徑。
- `MarkdownLayout` 只讀取文字、顏色、背景、框線、圓角、透明度、底線／刪除線、KaTeX 的 SVG、核取方塊與圖片；陰影、漸層、transform 與 `::before` 之類不會畫出來。計算後樣式依「標籤＋class 路徑」快取，所以不要用 `:nth-child` 之類的選擇器改變顏色或框線（表格的 `td + td` 已特別處理）。
- 元素的 `color` 用於所有未指定顏色的文字，繪製時才套用，改色不必重排。
- 網頁字型或圖片較晚載入時會自動重排；每則筆記自己保留用到的圖片（`_images`），只重排正在等圖片的筆記。讀取存檔後，高度差在 3% 內會保留原值，避免不同電腦的字型造成無意義的同步。
- 外部圖片只以匿名 CORS 載入，載入失敗時顯示替代文字，因此 PNG 匯出不會被污染。
- 編輯器：`js/app/MarkdownEditor.js`，純文字操作在 `js/core/MarkdownEditing.js`（可在 Node 測試）。文字一律用 `document.execCommand('insertText')` 改，瀏覽器的 Ctrl+Z 才有效。`scanLines()` 逐行告知是否在程式碼區塊內，略過程式碼一律用它。編輯面板要等 `click` 才因為點了別的按鈕而關閉，用 `pointerdown` 會讓按鈕移位而收不到點擊。一次編輯只有一個復原步驟；本機會自動儲存輸入中的內容，雲端白板則在完成時才送出（`_sharedDraft`；新筆記用 `_live`）。
- 為安全起見，原始 HTML 會被 escape，連結／圖片 URL 僅允許安全 scheme；不要為了支援任意 HTML 而移除這些限制。Mermaid 目前是獨立的 SVG 圖片元素；未使用的 Mermaid runtime 不載入，避免擴大 CDN 攻擊面。

## 修改慣例與高風險點

1. 先讀相關元素類別、其 Renderer/Parser、`App` 的事件入口和回歸測試；不要只改畫圖而忽略 hit-test 或反向操作。
2. 使用 `History` helper 或明確自訂命令。歷史命令必須對稱；重建模型時，避免保存會變成 stale reference 的物件引用。
3. 改尺寸時一起檢查內部幾何、文字尺寸、Pen 點座標、Tree/Graph 節點和連接線。
4. 改解析器時遵守現有上限與「輸入錯誤不可破壞舊資料」的行為；匯入 JSON 也需保留先驗證後提交的流程。
5. Canvas 繪製應使用 `save()/restore()` 隔離 context 狀態，並只在模型變更後標記 renderer dirty。
6. 修改 CSS 時先確認對應 DOM selector；樣式設計 token 優先放 `css/colors.css`，避免把外觀邏輯塞進模型。
7. 雲端程式一律經過 `CloudBoards` 與 Worker API；設定留空時必須保持本機模式。

## 部署邊界

- 前端靜態資產位於 repository 根目錄（`index.html`、`js/`、`css/`）；`CNAME` 記錄自訂網域。repository 內沒有 Pages build workflow/config，因此只看 Git push 不能證明靜態網站已部署；應在實際託管平台確認該 commit 的部署狀態，必要時比對線上資產。
- `upload-to-github.cmd` 遇到未完成的合併或衝突標記會停止，所以專案檔案不要有以 `<<<<<<< ` 或 `>>>>>>> ` 開頭的行。`dev-server.mjs` 只回應 localhost、127.0.0.1 與 [::1]，並以磁碟上的實際路徑檢查封鎖的資料夾。
- Worker 設定位於 `server/wrangler.toml`，Worker 名稱為 `whiteboard-server`，入口 `server/src/index.js`。D1 migration 在 `server/migrations/`；D1 binding、ticket secret、精確 CORS 來源與部署步驟見 `server/DEPLOYMENT.md`。
- `server/src/auth.mjs` 把 Bearer 同步碼換成雜湊當作 owner ID（與 `TICKET_HASH_SECRET` 無關，換密鑰不會失去白板）；`server/src/api.mjs` 處理擁有者的白板、可編輯／唯讀分享連結、單次 WebSocket ticket，以及每個網路每天的建立上限。Worker WebSocket 每個訊息重查 ACL，Durable Object 另以 alarm 檢查休眠後連線；不依賴記憶體 socket Map。尚未完成實際部署和兩台裝置的驗收時，不可稱為 production-ready。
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
