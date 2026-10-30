rustfall 遊戲伺服器 部署說明
==========================

需求
----
- Windows 電腦，安裝 Node.js 24（https://nodejs.org/）。
- 玩家用 Chrome 或 Edge 開 http://<這台電腦的 IP>:3200

資料夾內容
----------
- dist\                 遊戲本體（伺服器與網頁，不需要 npm install）
- start-server.bat      單獨啟動遊戲（沒有 Game Hub 時才用）
- open-firewall.bat     開防火牆的 3200 埠（第一次，請按右鍵「以系統管理員身分執行」）
- rustfall.png          Game Hub 入口頁用的縮圖（200 x 200）
- 執行後會自動產生：
  - data\records.json   戰績（每位玩家每次遊玩的分數）
  - logs\server.log     遊戲伺服器日誌；logs\launcher.log 啟動檔日誌

一、由 Game Hub 管理（建議）
--------------------------
1. 把整個資料夾放在 Game Hub 資料夾旁邊，資料夾名稱 rustfall。
2. 在 Game Hub 的 hub.config.json 的 games 加入一筆：
   {
     "id": "rustfall",
     "name": "Rustfall",
     "image": "rustfall.png",
     "desc": "廢城與廢工廠的狙擊槍＋手槍混戰，最多 4 人加 10 名電腦敵人",
     "dir": "../rustfall",
     "command": "node",
     "args": ["dist/server/index.js"],
     "port": 3200,
     "health": "/healthz"
   }
   並把縮圖 rustfall.png（200 x 200）放進 Game Hub 的 assets 資料夾。
3. 重新啟動 Game Hub，入口頁就會出現 Rustfall，由 Hub 負責開啟與監看。
4. 更新版本：
   a. 在 rustfall 資料夾放一個 maintenance.txt（內容會顯示在入口頁）。
   b. 等入口頁顯示「維護中」（Hub 會等進行中的對局結束，最多 15 分鐘）。
   c. 用新版覆蓋 dist 資料夾（data 與 logs 保留）。
   d. 刪除 maintenance.txt，Hub 會啟動新版。

二、單獨啟動（沒有 Game Hub 時）
------------------------------
1. 第一次：對 open-firewall.bat 按右鍵，選「以系統管理員身分執行」。
2. 雙擊 start-server.bat。視窗保持開著遊戲就在；關掉視窗即停止。
   換埠：在命令列執行 start-server.bat 3201（防火牆也要開 3201）。

確認是否正常
------------
- 瀏覽器開 http://<IP>:3200/healthz ，看到 version、online、playing、tickMs 即正常。
- 出問題時請看 logs\server.log 與 logs\launcher.log。
