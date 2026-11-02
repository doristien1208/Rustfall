// Game Hub maintenance (企劃 三, 戰績 JSON). The hub puts maintenance.txt (any letter case) into the game's
// folder and waits, at most 15 minutes, for /healthz to report nobody playing before it stops the game;
// past that it kills the process outright (taskkill /F on Windows), so nothing gets recorded. The game
// therefore looks for the file itself, warns the room with a countdown, records every visit and closes
// the room, so the hub sees nobody playing and stops it with nothing lost.

import fs from 'node:fs';
import path from 'node:path';

export const MAINTENANCE_FILE = 'maintenance.txt';
/** The longest note from the file shown in the game (the hub shows the whole text on its portal). */
const NOTE_MAX = 120;

/** The note in the folder's maintenance file ('' if it is empty or not UTF-8), or null when there is none. */
export function readMaintenance(dir: string): string | null {
  let name: string | undefined;
  try {
    name = fs.readdirSync(dir).find((f) => f.toLowerCase() === MAINTENANCE_FILE);
  } catch {
    return null;
  }
  if (!name) return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(path.join(dir, name)));
    return [...text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, NOTE_MAX).join('');
  } catch {
    return ''; // written in another encoding (or still being written): the countdown goes on without the note
  }
}

/** Checks the folder every `everyMs` and reports each change (null: the file is gone). Returns a stop function. */
export function watchMaintenance(dir: string, onChange: (note: string | null) => void, everyMs = 2000): () => void {
  let last: string | null = null;
  const check = () => {
    const note = readMaintenance(dir);
    if (note === last) return;
    last = note;
    onChange(note);
  };
  check();
  const timer = setInterval(check, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
