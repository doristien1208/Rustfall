// Assembles the hand-off package for the test machine: release/rustfall-server/
// (dist + Windows launcher + deployment notes), plus a zip when the `zip` tool exists.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

if (!existsSync('dist/server/index.js') || !existsSync('dist/public/index.html')) {
  console.error('dist/ is missing: run `npm run build` first');
  process.exit(1);
}

const out = 'release/rustfall-server';
rmSync('release', { recursive: true, force: true });
mkdirSync(out, { recursive: true });
// the asset check pages are for development only
cpSync('dist', `${out}/dist`, { recursive: true, filter: (src) => !/[\\/](gallery|viewer)\.html$/.test(src) });

// Windows tools expect CRLF; Notepad shows Chinese text reliably with a UTF-8 BOM.
const crlf = (s) => s.replace(/\r?\n/g, '\r\n');
for (const bat of ['start-server.bat', 'open-firewall.bat']) {
  const text = readFileSync(bat, 'utf8');
  // Non-ASCII text in .bat files breaks depending on the PC's code page and the editor's encoding.
  if (/[^\x00-\x7f]/.test(text)) throw new Error(`${bat} must stay plain ASCII`);
  writeFileSync(`${out}/${bat}`, crlf(text));
}
writeFileSync(`${out}/README-DEPLOY.txt`, '﻿' + crlf(readFileSync('deploy/README-DEPLOY.txt', 'utf8')));
// the Game Hub's card picture (200 x 200), copied into the hub's assets folder when the game is added
cpSync('deploy/rustfall.png', `${out}/rustfall.png`);

try {
  execFileSync('zip', ['-qrX', 'rustfall-server.zip', 'rustfall-server'], { cwd: 'release' });
  console.log('Package ready: release/rustfall-server/ and release/rustfall-server.zip');
} catch {
  console.log('Package ready: release/rustfall-server/ (no zip tool found)');
}
