# 🃏 `liarsdeck-worker` — 吹牛牌 Cloudflare Workers + Durable Objects 多人連線後端

獨立部署的多人即時對戰伺服器，採用 **Cloudflare Workers + Durable Objects（SQLite 免費方案相容）** 實作防作弊牌局狀態機與權威計時器。

## 🚀 本機開發與部署

```bash
cd worker
npm install
npm test          # 執行防作弊隔離、技能結算與逾時測試
npm run dev       # 本機啟動 Wrangler 開發伺服器
npm run deploy    # 部署至 Cloudflare Workers（支援免費方案）
```

## 🔌 WebSocket 連線方式

- **WebSocket 端點：** `wss://<your-worker>.workers.dev/room/<4碼數字房號>?name=<暱稱>&avatar=<emoji>`
  - 房號須為 4 碼數字（`^\d{4}$`，例如 `0482`），透過 `env.LIARS_ROOM.idFromName(roomCode)` 對應至獨立房間。
  - 單一房間支援 **2～4 人** 連線，第 5 人或對局中途加入將被拒絕（斷線重連可帶 `playerId` 與 `token` 參數恢復席位）。
- **公開房間資訊：** `GET /room/<4碼數字房號>/info`（不外洩任何手牌或牌堆資訊）。

## 📡 WebSocket 協定總覽

### Client → Server
| `type` | `payload` | 說明 |
|---|---|---|
| `START_GAME` | `{}` | 房主開始遊戲（需 2～4 人） |
| `USE_SKILL` | `{ cardId, targetId? }` | 出牌前明牌使用 `🕵️ 透視鏡`（需 `targetId`）或 `🔄 迴旋鏢` |
| `PLAY_CARDS` | `{ cardIds: string[] }` | 蓋牌出牌（1～3 張，後端校驗必須為自己手牌） |
| `CHALLENGE` | `{}` | 於 6 秒質疑窗口按下【抓！】開牌判定 |
| `UPDATE_PROFILE` | `{ name?, avatar? }` | 更新暱稱或 Emoji 頭像 |
| `PING` | `{}` | 心跳保活（回覆 `PONG`） |

### Server → Client
| `type` | 對象 | 說明 |
|---|---|---|
| `WELCOME` | 單一玩家 | 分配 `playerId`、`reconnectToken` 與 `roomCode` |
| `ROOM_STATE` | 全房間廣播 | 僅含公開欄位（`id`, `name`, `avatar`, `hp`, `cardCount`, `isAlive` 等），**絕不包含手牌與蓋牌內容** |
| `PRIVATE_HAND` | **單一玩家私密** | 僅發送給該玩家自己的實際手牌陣列 |
| `SPYGLASS_RESULT` | **僅透視鏡施放者** | 隨機偷看目標對手的 2 張牌（4 秒） |
| `SKILL_USED` | 全房間廣播 | 公告某玩家發動透視鏡或迴旋鏢（不含偷看牌面） |
| `CARDS_PLAYED` / `AUTO_PLAY` | 全房間廣播 | 公告出牌張數與進入 6 秒質疑倒數（逾時由 DO Alarm 自動隨機出 1 張） |
| `SHOWDOWN_RESULT` | 全房間廣播 | 開牌揭曉被質疑的牌面（含鬼牌萬用與雙倍炸彈扣 2 HP 判定） |
| `CHALLENGE_EXPIRED` | 全房間廣播 | 6 秒無人質疑，安全過關並輪到下一位 |
| `GAME_OVER` | 全房間廣播 | 僅剩 1 人存活，廣播完整名次與戰績統計 |
