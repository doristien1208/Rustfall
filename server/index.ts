import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT } from '../shared/constants';
import { createApp } from './app';
import { LOG_FILE, log } from './log';
import { watchMaintenance } from './maintenance';
import { physicsReady } from './physics';

// `--port` wins over PORT: the dev script pins 3200 even when a launcher sets PORT for the Vite side.
const portArg = process.argv.indexOf('--port');
const PORT = Number(portArg > 0 ? process.argv[portArg + 1] : (process.env.PORT ?? DEFAULT_PORT));
const HOST = process.env.HOST ?? '0.0.0.0';

process.on('uncaughtException', (err) => {
  log(`[錯誤] 伺服器發生未預期的錯誤：${err.stack ?? String(err)}`);
  process.exit(1);
});
process.on('unhandledRejection', (err) => log(`[錯誤] 未處理的 Promise 錯誤：${String(err)}`));

// After `npm run build` this file lives in dist/server/ and the client in dist/public/.
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.basename(path.dirname(here)) === 'dist' ? path.resolve(here, '../..') : path.resolve(here, '..');
const publicDir = path.resolve(here, '../public');
const { server, hub } = createApp(publicDir, { recordsFile: path.join(root, 'data', 'records.json') });

server.on('error', (err: NodeJS.ErrnoException) => {
  log(err.code === 'EADDRINUSE' ? `[錯誤] 埠 ${PORT} 已經有程式在用，請關掉那個程式，或用 PORT 換一個埠` : `[錯誤] 伺服器無法啟動：${err.message}`);
  process.exit(1);
});

// Record everyone's visit before going down (Ctrl+C, or the Game Hub stopping the game).
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) {
  process.on(sig, () => {
    hub.shutdown();
    log('伺服器已關閉，戰績已寫入');
    process.exit(0);
  });
}

// the light props' physics engine (WebAssembly) loads first; without it rooms just have no light props
await physicsReady.catch((err) => log(`[錯誤] 物理引擎載入失敗，輕物件停用：${String(err)}`));

// the Game Hub's maintenance.txt in the game's folder: warn the room, record everyone, close it
watchMaintenance(root, (note) => hub.setMaintenance(note));

server.listen(PORT, HOST, () => {
  const lan = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => `http://${a!.address}:${PORT}`);
  log(`rustfall 伺服器已啟動（Node ${process.version}）`);
  log(`  本機：http://localhost:${PORT}`);
  for (const url of lan) log(`  同事：${url}`);
  log(`  紀錄檔：${LOG_FILE}`);
});
