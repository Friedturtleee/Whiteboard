# 交接文件（2026-12-23）

給下一位接手的人或 AI。這份記錄「現在的狀態、還沒做的事、容易踩到的地方」；程式架構請看 [專案地圖](main.md)。

## 1. 目前狀態

| 項目 | 狀態 |
| --- | --- |
| 程式版本 | 本機、GitHub `main` 都在 `63fc185`，沒有未提交的程式修改（本文件除外） |
| 網站 | <https://cpw.friedturtleee.me/> 已是這一版（12/23 02:11 發布）。首頁能開啟，字型、圖示正常，沒有載入失敗的檔案 |
| 單機功能 | 可用，不需登入 |
| 雲端功能 | 程式已完成，**從未部署**。`js/cloud-config.js` 是空的，所以網站上看不到雲端按鈕 |
| 開發中的工作 | 無，先前列出的工作都已結束 |

## 2. 還沒做的事

依需要處理，沒有一項會影響目前的單機使用。

1. **部署雲端**（要使用者本人操作）：準備 Cloudflare 與 Clerk 帳號後執行 `setup-cloud.cmd`，步驟見 [DEPLOYMENT.md](../server/DEPLOYMENT.md)。Clerk 的 Secret key 只能輸入在 Wrangler 自己的提示中，不可寫進檔案或貼到聊天。
2. **部署後的驗收**：用兩個真實帳號測登入、Google 登入、e-mail 邀請、共同編輯、唯讀連結、移除成員。完成前不要當成正式服務開放。
3. **清掉 `_to_delete/`**：只有傳檔用的 zip，可以整個刪除，它不會被上傳。
4. **`node_modules` 被 git 追蹤**（約 5,500 個檔案）：建議另外處理，移除追蹤並加上 `.gitignore`。做之前要一併修改 `upload-to-github.cmd`，它目前刻意略過這些資料夾。

## 3. 測過與沒測過

**測過**（除線上首頁外，都在開發環境）

- 單元測試 365 個全過，瀏覽器測試 `test.js` 通過。
- 主要操作在 Chrome、Firefox 136、WebKitGTK 2.52（Safari 使用的引擎）通過。
- 隨機操作後「全部復原再重做」，內容一致。
- 雲端：在本機執行真正的 Worker，多人同步、斷線重連、權限都通過。登入使用真正的 Clerk 程式庫，但帳號伺服器是模擬的。

**沒測過**

- 真正的 Safari、實體手機與平板、觸控筆。
- 真實的 Clerk 帳號、寄出的邀請、實際的 Cloudflare 部署。
- `setup-cloud.cmd` 只在 Wine（模擬的 Windows）以假的 Wrangler 跑過。
- 自動備份的「選擇資料夾」視窗，只用模擬資料夾測過。

另外寫的一批瀏覽器測試腳本（多人同步、Firefox／WebKit、隨機操作等）只存在上一個工作環境，**沒有放進這個專案**。專案內可用的是 `tests/`、`test.js` 與 `server/e2e.mjs`。

## 4. 日常操作

| 要做什麼 | 怎麼做 |
| --- | --- |
| 本機預覽 | 雙擊 `start-localhost.cmd`，網址是 `http://localhost:8080/` |
| 上傳並更新網站 | 雙擊 `upload-to-github.cmd`，看到 `DONE` 才算成功 |
| 單元測試 | `npm test` |
| 瀏覽器測試 | `npm run test:browser` |
| Worker 測試 | 在 `server/` 執行 `npm run test:cloud` |

不同 port 或網址的白板存檔是分開的，在 `localhost` 看不到網站上的白板是正常的。

## 5. 容易踩到的地方

- **新增、刪除或改名 `js/` 的檔案**：執行 `node tools/module-list.mjs`，否則測試不會過。新增 CSS 要加進 `index.html` 的 `STYLES`。
- **import 不要自己加 `?v=`**：版本由 `index.html` 統一加上；自己加會讓同一個檔案載入兩份。
- **新圖示**：名稱要按字母順序加進 `index.html` 的 `icon_names`，否則畫面會顯示英文字。
- **介面文字**：在 `js/ui/I18n.js` 加一行 `中文|English`，兩邊都不能與其他行重複。
- **`js/core/WhiteboardElementValidation.js`**：前端與 Worker 共用。雲端部署後若修改它，Worker 也要重新部署。
- **正規表示式不要用 lookbehind**：舊版 Safari 會整個打不開。
- **`upload-to-github.cmd` 的 `GIT_PAGER=cat` 不可移除**：少了它，檔案太多時會停在 git 的分頁畫面，不會 commit。檔案內只用英文，避免 Windows 編碼問題。

## 6. 最近的重要改動

- **12/23 `63fc185`**：檔案依發布時間加版本，避免更新後新舊程式混用；換成繁體中文圓體字型；圖示字型 3.9 MB 減為 16 KB；屬性面板會避開選取的物件；使用中的錯誤改為小提示；修正 Markdown 編輯期間匯入的內容無法復原。
- **12/23 `3b64889`**：雲端與多人協作、統一圖／樹編輯器、新的 Markdown 編輯器、演算法逐步示範、多張本機白板、備份與還原、大白板縮放加速、離線使用、重寫上傳腳本。
- **12/21 `85d1325`**：畫筆與專案結構重寫、匯入系統。

## 7. 使用者的偏好

- 以繁體中文溝通，回覆簡短，直接說結果與下一步。
- 重視操作是否順手；可以大幅改寫，但要保留彈性，方便之後擴充。
- 之後想做 **Chrome 插件**，把網頁上的圖匯入白板。接口已準備好，說明與範例見 [匯入 API](import-api.md)。
- commit 與 push 由使用者執行 `upload-to-github.cmd`；部署也由使用者決定。
