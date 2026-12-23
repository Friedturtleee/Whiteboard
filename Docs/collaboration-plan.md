# 白板帳號、分享與多人協作實作規劃

> 狀態：程式已完成並在本機以真正的 Worker（`wrangler dev`）和兩個瀏覽器驗證過：另存雲端、跨裝置開啟、即時同步、個人復原、成員與唯讀連結權限、斷線與伺服器重啟後恢復。尚未部署到正式的 Cloudflare 與 Clerk 帳號；部署步驟見 `server/DEPLOYMENT.md`。
>
> 本文件保留設計理由與權限規則。「現況／進度」章節已移除，目前行為以程式與 `server/e2e.mjs` 為準。

## 1. 目標與第一版界線

- 免登入仍能建立、編輯、匯入／匯出本機白板。
- 登入後可將**使用者明確選擇**的白板另存到雲端，在「我的白板」跨裝置開啟。
- 擁有者可邀請指定帳號為 `editor` 或 `viewer`；可移除成員。
- 擁有者可建立可撤銷、可到期的**唯讀分享連結**。持連結者可以不登入，但不能寫入、改權限或列出其他白板。
- 有編輯權的成員能即時協作；游標／在線狀態是暫時資料，內容則持久保存。
- 第一版**不做**匿名編輯連結、團隊／組織、公開搜尋、留言、檔案附件、完整版本歷史或保證離線編輯。這些不應拖延權限正確性。
- 保留現有 JSON／PNG 匯出；雲端保存不應是唯一的資料取回方式。

## 2. 架構與資料流

```text
本機模式：Canvas/App → 統一白板操作層 → 本機儲存／JSON 匯出

雲端模式：Canvas/App → 統一白板操作層 → Y.Doc ↔ Worker ↔ 每板 Durable Object/SQLite
                                      │          │
                                      │          └→ D1：白板索引、成員、分享連結
                                      └→ 暫時 presence：游標／在線狀態（只轉送，不儲存）

Clerk：確認登入身分；Worker：針對每個 boardId 決定是否可讀、可寫、可管理。
```

這是**建議採用的架構**，不是現有部署狀態。D1 管跨白板查詢和權限索引；Durable Object 以不可猜測的 `boardId` 定位一塊白板並保存 Yjs 更新。不可再把使用者輸入的房間名稱當權限，也不可用固定的 `default-room`。身分驗證和白板授權是兩道不同的檢查。

前端新增單一「白板操作層」作為所有增刪、屬性、移動、大小、文字、矩陣、圖／樹結構變更的入口。操作層要區分本機操作、遠端更新、undo/redo；遠端更新只更新模型和重繪，不能再次送出或寫入本地 History，避免回音迴圈。先盤點 `app.js`、屬性面板、元素自己的編輯回呼及快捷鍵中的直接寫入，再逐項搬移；**不要用固定間隔全板序列化覆蓋 Y.Doc**。

### 協作資料模型

- 文件根層：`schemaVersion`、`elements`，必要時再加順序／白板設定。`boardId`、ACL、連結權杖不放進 Y.Doc。
- `elements` 以穩定 element ID 為鍵；每個元素分成可獨立更新的欄位（位置、旋轉、樣式、標記、文字等），以及必須互相吻合、整份放在 `content` 的內容（尺寸、矩陣格、堆疊／佇列項目、圖的節點與邊等），見 `js/core/SharedElement.js`；兩人同時改 `content` 時，整份取其中一人的版本，避免合併出不合法的物件而被伺服器拒絕。`meta.camera` 只保存新雲端板建立時的初始視角；後續每位使用者各自平移／縮放，不互相搶鏡頭。
- 10 萬字以內的文字與 Markdown 使用 `Y.Text` 逐字合併，更長的整份取代。結構性修改包在單一 Yjs transaction；超過 2 MB 的指令分批寫入。筆畫以完整 stroke 為單位；不要逐點廣播巨量畫筆事件。
- 定義元素 schema 版本及從既有 `serialize()` 輸出匯入的轉換器；渲染模型從協作模型建立。遠端內容經同一套型別／尺寸／數量限制驗證；不允許任意物件、原型欄位或未授權的 HTML/SVG 進入顯示路徑。
- 同欄位同時修改採 Yjs 收斂結果；不同欄位各自保留；同一個物件的不同節點／格子在幾百毫秒內同時修改時，後到的一份勝出。若第一版仍有「整塊文字框正在編輯」衝突，先做清楚的 UI 提示與測試，不要宣稱沒有衝突。
- 協作 undo 使用 `Y.UndoManager` 並以 transaction origin 只追蹤**本使用者**操作；本機模式保留現有 `History`。切換白板或模式要清除對上一塊白板的 undo 狀態。

Yjs 的巢狀共享型別與 `UndoManager` 規則請以[共享型別文件](https://docs.yjs.dev/getting-started/working-with-shared-types)和[UndoManager 文件](https://docs.yjs.dev/api/undo-manager)核對，實作時針對文字、矩陣、圖、樹各做雙客戶端競爭測試。

### 資料表草案（D1）

| 表 | 主要欄位 | 約束／用途 |
| --- | --- | --- |
| `boards` | `id`, `owner_user_id`, `title`, `created_at`, `updated_at`, `deleted_at`, `cleanup_pending`, `schema_version` | `id` 為隨機不透明 ID；列表依 owner/member 查詢；刪除先封鎖並標記，DO 清除失敗時 owner 可重試，完成後清除 pending 狀態。 |
| `board_members` | `board_id`, `user_id`, `email_address`, `role`, `created_at` | 唯一鍵 `(board_id,user_id)`；僅由 owner 以 Clerk 已驗證 email 加入既有帳號，`role` 僅 `editor/viewer`，owner 由 `boards` 決定。 |
| `share_links` | `id`, `board_id`, `token_hash`, `expires_at`, `revoked_at`, `created_at` | 第一版角色固定 `viewer`；資料庫只存權杖雜湊，原始權杖只在建立時展示。 |

帳號身分使用 Clerk 穩定 user ID，不以可變 email 當主鍵。刪除帳號／白板時須處理成員關係、連結和實際內容的保留期或刪除流程；這項政策在上線前確認。D1 需新增遷移檔、開發／正式環境綁定及最小權限設定，不把金鑰提交到 Git。[Cloudflare D1 Worker 綁定文件](https://developers.cloudflare.com/d1/worker-api/d1-database/)

### API 與權限契約草案

| 路徑／動作 | 身分 | 權限／結果 |
| --- | --- | --- |
| `GET /api/boards`, `POST /api/boards` | Clerk 使用者 | 只列自己擁有或加入的板；新建板 owner 為本人。 |
| `GET /api/boards/:id` | owner/editor/viewer，或有效唯讀連結 | 回傳允許檢視的中繼資料，不洩漏成員信箱、權杖雜湊或其他板。 |
| `PATCH/DELETE /api/boards/:id` | owner | 改名／刪除；刪除後拒絕新連線並關閉既有連線。 |
| `GET/POST/PUT/DELETE /api/boards/:id/members` | owner | 列出／以已驗證 email 加入既有帳號（不寄送通知信）／調整角色／移除成員。 |
| `GET/POST/DELETE /api/boards/:id/links` | owner | 列出／建立／撤銷唯讀連結；可設定到期時間。 |
| `POST /api/boards/:id/connect-ticket` | 有效板級身分或唯讀連結 | 驗證後給短效、限板、限角色的單次 WebSocket ticket。 |
| `GET /api/boards/:id/connect?ticket=...` | 有效 ticket | Worker 再次判權後轉到該板 DO；DO 綁定 `userId/role/ACL revision` 到 socket。 |

API 名稱是建議草案，實作可調整，但每條路徑的驗證、授權和測試不可省略。HTTP 使用 Clerk 身分憑證；WebSocket 不能靠「前端把編輯按鈕藏起來」保護。避免把長效 Clerk token 放入 URL：URL 可能進入瀏覽器歷史、代理記錄或分析系統。短效 ticket 也需防重放，且不能成為繞過分享連結到期／撤銷的永久授權。Clerk 驗證須設定適用的來源限制並取出可信 user ID；以[Clerk request authentication 文件](https://clerk.com/docs/reference/backend/authenticate-request)核對實際 SDK API。

Worker 在握手與**每則寫入訊息**都要區分 editor/viewer；唯讀連線只接受必要讀取協定，不能把 Yjs sync 寫入封包丟給可修改文件的 handler。不要信任 awareness 內客戶端自稱的 user ID、名稱或角色。變更權限／撤銷連結時通知 DO 關閉受影響 socket，並在重連時重新檢查；重啟或休眠後要能從 socket attachment 恢復最低必要授權資訊，再檢查有效性。Cloudflare 的 WebSocket 休眠會重建記憶體狀態，需依其[attachment 文件](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)設計。對訊息大小、頻率、連線數、元素數和更新後文件大小設上限；儲存失敗時不能回報「已儲存」。

Durable Object 的更新壓縮、快照和故障復原必須先測過。現有 `sql.exec('BEGIN TRANSACTION')` 不符合[Cloudflare SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)；改用 `ctx.storage.transactionSync()` 等支援的方式，測試 100 次以上更新後壓縮、DO 重建、斷線重連仍保留內容。不能在未確認落盤時廣播成功或悄悄丟棄寫入。

## 3. 使用者流程與 UI

1. **本機**：首次進站直接使用；頂部顯示「本機白板」。本機資料仍保存在目前 localStorage 鍵，直到使用者主動另存雲端；不自動把私有內容上傳。
2. **登入／另存雲端**：登入後可進「我的白板」。第一次另存時建立**新板**並複製目前內容，不自動合併、不清除本機原稿；成功後才切換雲端板。
3. **開啟雲端板**：明確顯示板名、角色及「連線中／已同步／離線／儲存失敗」。連線失敗不能讓使用者誤以為修改已寫入雲端；第一版可暫停雲端編輯並提供 JSON 匯出，而不是承諾未實作的離線合併。
4. **分享**：owner 在對話框管理成員、複製唯讀連結、設定到期與撤銷。editor 可編輯但不能管理權限；viewer 不顯示可操作編輯工具，但後端仍須拒絕任何寫入。
5. **協作**：顯示在線成員及游標（避免在畫布上遮住內容）；個人 undo 只撤銷自己的操作。切換板、登出、權限被撤銷時清理 provider、awareness 和本機敏感快取。

目前全站只有一個 autosave key。雲端模式不可繼續把多塊板寫到同一鍵；若要做本機快取，至少按 account ID + board ID 分隔，並定義登出／撤權時的清除政策。不要讓雲端板蓋掉匿名本機白板。

## 4. 測試矩陣（至少）

| 情境 | 期待 |
| --- | --- |
| 匿名本機、新帳號、登出後返回 | 本機功能仍可用；雲端內容不因登出而洩漏到另一帳號。 |
| A 擁有板、B 未受邀、C 為 viewer、D 為 editor | B 拒絕讀／連接；C 可讀不可寫；D 可寫不可改分享；A 可管理。 |
| 猜 board ID、竄改 `role`／awareness、重送過期 ticket | 都不能升權；拒絕結果不洩漏白板內容。 |
| 撤銷分享連結、移除成員、板被刪除 | 新請求立即拒絕；已連線 socket 被終止或在下一次操作前重新判權。 |
| 雙人同時移動／改文字／改矩陣格／改圖邊／改樹邊 | 文件收斂，不漏元素、不整板覆寫；符合預定同欄位衝突語義。 |
| A 改動、B 改動、A undo/redo | A 只影響自己追蹤的 transaction；雙方畫面一致。 |
| Worker 休眠／重建、100+ 次更新、SQLite 壓縮、網路中斷 | 重連後完整恢復；寫入失敗不顯示已儲存。 |
| 本機板另存雲端、切換兩板、匯出 JSON 再匯入 | 原本機稿保留；板間內容與 localStorage 不串版。 |
| 切換 Clerk 帳號／外部登出時仍開著雲端板 | 離開舊帳號的雲端板；已確認內容安全切回本機，未確認修改留在舊帳號專屬快取並提示。 |

## 同步協定的注意事項

- 伺服器只在「這次更新的內容全部存好」之後回覆一則 ACK；前端以 ACK 數判斷「雲端已同步」。改動任一側都要同時改另一側與 `server/e2e.mjs`。
- 同一連線的訊息必須依序處理。更新若依賴伺服器沒有的內容，伺服器以 1012 關閉連線，讓前端重連並補送。
- `4001`：權限變更或更新被拒（前端停止重連）；`1003`：資料無效；`1012` 與其他：自動重連。
- 前端看不懂的元素（例如較新版本建立的）只會略過顯示，不可當成使用者刪除而同步出去（`unrenderableIds`）。
- 權限變更會主動通知房間（`/_invalidate`）；另外每則訊息最多使用 15 秒內的權限結果，閒置連線每 5 分鐘重查。
- Durable Object 單列有大小上限，內容一律分段寫入 `update_chunks`。

## 5. 參考資料

- [Clerk request authentication](https://clerk.com/docs/reference/backend/authenticate-request)
- [Yjs shared types](https://docs.yjs.dev/getting-started/working-with-shared-types)／[Yjs UndoManager](https://docs.yjs.dev/api/undo-manager)
- [Cloudflare D1 Worker API](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [Cloudflare Durable Object WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Cloudflare SQLite-backed Durable Object storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
