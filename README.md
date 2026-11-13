# rustfall

廢城與廢工廠的第一人稱網頁射擊：狙擊槍＋手槍，最多 4 名玩家＋10 名電腦敵人，隨時加入、隨時離開。

目前版本 v1.1.2：連點手槍不再吃掉太早的點擊、手槍傷害 26、觀戰可釋放滑鼠游標；v1.1.1 加了 Game Hub 維護時遊戲內倒數 60 秒並先寫入戰績；v1.1.0 加了觀戰（玩家視角或上帝模式）、補給空投定時；v1.0.2 加了可進入的建築、電腦分區與追擊上限、道具欄、護盾、防彈背心、補給空投。`npm run build` 後 `npm run package` 產生 `release/rustfall-server/`，部署步驟見 `deploy/README-DEPLOY.txt`。

## 開發

需要 Node.js 24（見 `.nvmrc`）。

```bash
npm install
npm run dev      # 遊戲 http://localhost:5175（伺服器在 3200）；地圖檢視器 /viewer.html
npm test
```

## 區網試玩（在自己的電腦當伺服器）

```bash
npm run build
npm start        # 同事開 http://<這台電腦的 IP>:3200
```
