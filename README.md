# rustfall

廢城與廢工廠的第一人稱網頁射擊：狙擊槍＋手槍，最多 4 名玩家＋10 名電腦敵人，隨時加入、隨時離開。

目前進度：M2（貼圖地圖、角色、第一人稱槍、畫質分級）。電腦敵人在 M3。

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
