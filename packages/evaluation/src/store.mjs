import { DatabaseSync } from 'node:sqlite'

export function evaluationStore(path) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS evaluation_records (
      id TEXT PRIMARY KEY,
      factory_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      unique_key TEXT UNIQUE,
      document TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS evaluation_recent ON evaluation_records(factory_id,kind,created_at DESC);
    CREATE INDEX IF NOT EXISTS evaluation_active ON evaluation_records(kind,status,created_at);
  `)
  const put = db.prepare(`
    INSERT INTO evaluation_records (id,factory_id,kind,status,created_at,unique_key,document) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status, document=excluded.document
  `)
  const get = db.prepare('SELECT document FROM evaluation_records WHERE id = ?')
  const key = db.prepare('SELECT document FROM evaluation_records WHERE unique_key = ?')
  const recent = db.prepare('SELECT document FROM evaluation_records WHERE factory_id = ? AND kind = ? ORDER BY created_at DESC, id DESC LIMIT ?')
  const active = db.prepare("SELECT document FROM evaluation_records WHERE kind = ? AND status IN ('queued','running','waiting') ORDER BY created_at, id LIMIT ?")
  const unpack = (row) => row && JSON.parse(row.document)
  return {
    put(record) {
      put.run(record.id, record.factoryId, record.kind, record.status, record.createdAt, record.key ?? null, JSON.stringify(record))
      return record
    },
    get: (id) => unpack(get.get(id)),
    byKey: (value) => unpack(key.get(value)),
    recent: (factoryId, kind, limit) => recent.all(factoryId, kind, limit).map(unpack),
    active: (kind, limit) => active.all(kind, limit).map(unpack),
    close: () => db.close(),
  }
}
