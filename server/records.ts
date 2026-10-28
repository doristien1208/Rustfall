// Visit records in one JSON file (企劃 三: few players, so JSON is enough). Written atomically: a temp
// file renamed over the old one, the previous version kept as .bak, so a power cut cannot corrupt it.

import fs from 'node:fs';
import path from 'node:path';
import type { RecordRow } from '../shared/protocol';
import { log } from './log';

export const normalizeName = (s: string): string => s.trim().toLowerCase();

export class Records {
  private rows: RecordRow[] = [];

  constructor(private readonly file: string) {
    for (const f of [file, `${file}.bak`]) {
      try {
        const data = JSON.parse(fs.readFileSync(f, 'utf8')) as unknown;
        if (Array.isArray(data)) {
          this.rows = data.filter((r): r is RecordRow => !!r && typeof r === 'object' && typeof (r as RecordRow).name === 'string');
          return;
        }
      } catch {
        // missing or unreadable: try the backup, then start empty
      }
    }
  }

  get size(): number {
    return this.rows.length;
  }

  add(row: RecordRow): void {
    this.rows.push(row);
    this.save();
  }

  /** Every visit under this name (case and outer spaces ignored), newest first. */
  byName(name: string, limit = 50): RecordRow[] {
    const key = normalizeName(name);
    return this.rows.filter((r) => normalizeName(r.name) === key).sort((a, b) => b.leftAt - a.leftAt).slice(0, limit);
  }

  /** Best single visits. */
  top(limit = 20): RecordRow[] {
    return [...this.rows].sort((a, b) => b.score - a.score || a.leftAt - b.leftAt).slice(0, limit);
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.rows, null, 1));
      if (fs.existsSync(this.file)) fs.copyFileSync(this.file, `${this.file}.bak`);
      fs.renameSync(tmp, this.file);
    } catch (err) {
      log(`[錯誤] 戰績寫入失敗：${String(err)}`);
    }
  }
}
