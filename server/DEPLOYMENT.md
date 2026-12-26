# 雲端白板：設定與部署

沒有設定雲端時，白板仍可完全在本機使用。

## 第一次設定

需要一個免費的 [Cloudflare](https://dash.cloudflare.com/sign-up) 帳號。使用白板的人不需要任何帳號。

1. 執行專案根目錄的 `setup-cloud.cmd`。瀏覽器會開啟 Cloudflare，登入後按 Allow。接下來會自動建立 D1 資料庫、部署 Worker、產生密鑰並檢查結果。
2. 執行 `start-localhost.cmd`，在 `http://localhost:8080` 試用。localhost 和網站會各自產生同步碼；要在網站上看到這裡建立的白板，把這裡的同步碼複製過去輸入。
3. 執行 `upload-to-github.cmd`，讓網站開始使用新的 `js/cloud-config.js`。

之後改了 `server/`，或 Worker 也會用到的前端檔案（`js/core/WhiteboardElementValidation.js`、`js/core/TreeSourceValidation.js`、`js/core/SharedElement.js`、`js/tree/TreeParser.js`、`js/canvas/Camera.js`），再執行一次 `setup-cloud.cmd` 就會更新 Worker；資料與密鑰都會保留。推送到 GitHub 不會更新 Worker。

網站網址改變時，同步修改 `server/wrangler.toml` 的 `ALLOWED_ORIGINS`（完整來源，含 `https://`；不可使用 `*`），再執行一次 `setup-cloud.cmd`。

## 沒有帳號，怎麼分辨是誰

- **同步碼**：第一次把白板存到雲端時，瀏覽器會產生一組 25 個字的隨機碼並記住它。擁有同步碼就等於擁有那些白板。在其他裝置輸入同一組碼，就會看到同樣的白板。
- 伺服器只存同步碼的雜湊，所以**沒有人能找回弄丟的同步碼**，包括架設網站的人。
- **分享連結**：可編輯或唯讀，1 到 90 天後到期，也可以隨時撤銷。對方不用同步碼。伺服器同樣只存雜湊。

## 各部分負責什麼

| 部分 | 用途 |
| --- | --- |
| Worker（`src/index.js`、`src/api.mjs`） | 白板清單、分享連結；每次請求都檢查權限 |
| D1 | 白板名稱、分享連結（只存雜湊）、一次性連線票證、每個網路當天建立的白板數 |
| Durable Object（每塊白板一個） | 白板內容與即時同步，存在自己的 SQLite |

## 限制

- 每組同步碼 500 塊白板；每個網路（IP 位址）每天新建 30 塊。同步碼可以隨意產生，所以擋住大量建立的是後者。資料庫不存 IP 位址，只存每天不同的雜湊；`wrangler.toml` 也關掉了會記下訪客 IP 的請求記錄。兩個數字都在 `src/api.mjs` 開頭。
- 每塊白板：10,000 個元素、內容 25 MB、單一元素 4 MB、同時 50 個連線（另外保留 5 個給擁有者）、100 個有效的分享連結。
- 每個連線每分鐘 600 則訊息、64 MB。
- 這些限制擋得住誤用，擋不住有心人用大量 IP 消耗免費額度。網站公開給很多人用之前，在 Cloudflare 為 Worker 設定 rate limiting。

## 測試

```sh
cd server
npm run test:cloud   # 在本機啟動真正的 Worker，不會連到 Cloudflare 帳號
```
