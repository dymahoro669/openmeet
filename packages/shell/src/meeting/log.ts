import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';

/**
 * Meeting log — the `meetlog` group's storage. WeMeet keeps meeting records
 * in WCDB (docs 01 §2); here we use SQLite compiled to WebAssembly via
 * sql.js, because Electron 33 embeds Node 20 (no built-in `node:sqlite`)
 * and a native module would need an ABI rebuild per Electron version.
 *
 * The database lives in memory and is flushed to a single file after every
 * mutation — fine for demo volumes, and it keeps the store portable.
 */
export interface MeetingRecord {
  id: number;
  meeting_id: string;
  started_at: number;
  ended_at: number | null;
  participants: number;
  title: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meetings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id    TEXT    NOT NULL,
  title         TEXT    NOT NULL DEFAULT '',
  started_at    INTEGER NOT NULL,
  ended_at      INTEGER,
  participants  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_meetings_started ON meetings (started_at DESC);
`;

let sqlJsPromise: Promise<SqlJsStatic> | undefined;

function loadSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = initSqlJs({
      // sql.js resolves sql-wasm.wasm relative to this file by default; point
      // it at the installed package explicitly.
      locateFile: (file: string) =>
        path.join(path.dirname(require.resolve('sql.js')), file),
    });
  }
  return sqlJsPromise;
}

export class MeetingLogStore {
  private constructor(
    private readonly db: Database,
    private readonly file: string,
  ) {}

  static async open(file: string): Promise<MeetingLogStore> {
    const SQL = await loadSqlJs();
    const bytes = fs.existsSync(file) ? fs.readFileSync(file) : undefined;
    const db = bytes ? new SQL.Database(bytes) : new SQL.Database();
    db.run(SCHEMA);
    const store = new MeetingLogStore(db, file);
    store.flush();
    return store;
  }

  insert(input: {
    meetingId: string;
    title?: string;
    startedAt: number;
    participants?: number;
  }): MeetingRecord {
    this.db.run(
      `INSERT INTO meetings (meeting_id, title, started_at, participants)
       VALUES (?, ?, ?, ?)`,
      [input.meetingId, input.title ?? '', input.startedAt, input.participants ?? 0],
    );
    const id = this.lastInsertId();
    this.flush();
    return {
      id,
      meeting_id: input.meetingId,
      title: input.title ?? '',
      started_at: input.startedAt,
      ended_at: null,
      participants: input.participants ?? 0,
    };
  }

  end(id: number, endedAt: number, participants?: number): boolean {
    this.db.run(`UPDATE meetings SET ended_at = ?, participants = COALESCE(?, participants) WHERE id = ?`, [
      endedAt,
      participants ?? null,
      id,
    ]);
    this.flush();
    return this.changes() > 0;
  }

  list(limit = 20): MeetingRecord[] {
    const result = this.db.exec(
      `SELECT id, meeting_id, title, started_at, ended_at, participants
       FROM meetings ORDER BY started_at DESC LIMIT ?`,
      [limit],
    );
    if (result.length === 0) return [];
    const { columns, values } = result[0] as {
      columns: string[];
      values: unknown[][];
    };
    return values.map((row) => {
      const record: Record<string, unknown> = {};
      columns.forEach((column, i) => {
        record[column] = row[i];
      });
      return record as unknown as MeetingRecord;
    });
  }

  clear(): void {
    this.db.run('DELETE FROM meetings');
    this.flush();
  }

  /** Persist the in-memory database next to the app's user data. */
  private flush(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, Buffer.from(this.db.export()));
  }

  private lastInsertId(): number {
    const result = this.db.exec('SELECT last_insert_rowid() AS id');
    const row = result[0]?.values[0] as unknown[] | undefined;
    return Number(row?.[0] ?? 0);
  }

  private changes(): number {
    const result = this.db.exec('SELECT changes() AS n');
    const row = result[0]?.values[0] as unknown[] | undefined;
    return Number(row?.[0] ?? 0);
  }
}
