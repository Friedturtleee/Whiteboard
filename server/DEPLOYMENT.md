# 雲端白板：設定與部署

沒有設定雲端時，白板仍可完全在本機使用。

## 第一次設定

1. 在 [Clerk](https://dashboard.clerk.com) 建立一個 Application，選擇要提供的登入方式（例如 Google、Email）。
2. 執行專案根目錄的 `setup-cloud.cmd`。它會依序：登入 Cloudflare、詢問 Clerk 的 Publishable key、建立 D1 資料庫、部署 Worker、設定密鑰、檢查結果。
   Secret key 只會輸入到 Wrangler 自己的隱藏提示，不會寫進任何檔案。
3. 執行 `start-localhost.cmd`，在 `http://localhost:8080` 試用。
4. 執行 `upload-to-github.cmd`，讓網站開始使用新的 `js/cloud-config.js`。

之後改了 `server/` 或共用驗證（`js/core/WhiteboardElementValidation.js`、`js/core/TreeSourceValidation.js`）的程式，再執行一次 `setup-cloud.cmd` 就會更新 Worker；資料與密鑰都會保留。推送到 GitHub 不會更新 Worker。

## 正式開放前

- Clerk 的開發環境（`pk_test_`）預設上限 100 名使用者，登入頁會顯示 `accounts.dev`。正式開放時，在 Clerk 建立 Production instance：設定網域的 DNS 記錄，並為 Google 等登入方式填入自己的 OAuth 憑證。接著把 `js/cloud-config.js` 的 `clerkPublishableKey` 清空再執行 `setup-cloud.cmd`，並用 `npx wrangler secret put CLERK_SECRET_KEY`（在 `server/`）換成 `sk_live_` 金鑰。`pk_` 與 `sk_` 必須來自同一個環境。
- 網站網址改變時，同步修改 `server/wrangler.toml` 的 `ALLOWED_ORIGINS`（完整來源，含 `https://`；不可使用 `*`）。
- 可選：把 Clerk 的 PEM 公鑰設為密鑰 `CLERK_JWT_KEY`，Worker 就不必向 Clerk 取得公鑰來驗證登入。
- 公開給大量使用者前，在 Cloudflare 為 Worker 設定 rate limiting。

## 各部分負責什麼

| 部分 | 用途 |
| --- | --- |
| Worker（`src/index.js`、`src/api.mjs`） | 白板清單、成員、分享連結；每次請求都檢查權限 |
| D1 | 白板名稱、成員、分享連結（只存雜湊）、一次性連線票證 |
| Durable Object（每塊白板一個） | 白板內容與即時同步，存在自己的 SQLite |
| Clerk | 登入 |

## 限制

- 每塊白板：10,000 個元素、內容 25 MB、單一元素 4 MB、同時 50 個連線。
- 每個連線每分鐘 600 則訊息、64 MB。
- 斷線時可以繼續畫，恢復後會自動送出；但若在恢復之前關掉或重新整理分頁，還沒送出的部分不會上傳。離開頁面前瀏覽器會提醒。
- 成員只能加入「已經登入過本站」的帳號，不會寄邀請信。

## 測試

```sh
cd server
npm run test:cloud   # 在本機啟動真正的 Worker，不會連到 Cloudflare 帳號
```
