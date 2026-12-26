import { DatabaseSync } from 'node:sqlite'

export function openRunStore(path) {
  const lease = new DatabaseSync(path + '.control')
  try {
    lease.exec('BEGIN IMMEDIATE')
  } catch (cause) {
    lease.close()
    throw new Error('Another control plane already owns this data directory', { cause })
  }
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      document TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS threads_queue ON threads(status, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS automation_run ON threads(json_extract(document, '$.automationKey'))
      WHERE json_extract(document, '$.automationKey') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS hook_tree ON threads(json_extract(document, '$.hookRootId'))
      WHERE json_extract(document, '$.hookRootId') IS NOT NULL;
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT NOT NULL REFERENCES threads(id),
      document TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_timeline ON events(thread_id, id);
    CREATE TABLE IF NOT EXISTS lifecycle_jobs (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES threads(id),
      pending INTEGER NOT NULL DEFAULT 1,
      document TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS lifecycle_pending ON lifecycle_jobs(pending);
    CREATE INDEX IF NOT EXISTS lifecycle_thread ON lifecycle_jobs(thread_id);
    CREATE TABLE IF NOT EXISTS factory_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      factory_id TEXT NOT NULL,
      document TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS factory_audit_timeline ON factory_audit(factory_id, id DESC);
  `)

  const select = db.prepare('SELECT document FROM threads WHERE id = ?')
  const list = db.prepare(`SELECT document FROM threads WHERE coalesce(json_extract(document, '$.factoryId'), 'default') = ?
    ORDER BY created_at DESC, id DESC LIMIT 500`)
  const automation = db.prepare(`SELECT document FROM threads WHERE json_extract(document, '$.automationKey') = ?`)
  const pendingDelivery = db.prepare(`SELECT document FROM threads WHERE status = 'completed'
    AND json_extract(document, '$.artifact.delivery.status') IN ('queued','running') ORDER BY created_at LIMIT 1`)
  const byStatus = db.prepare('SELECT document FROM threads WHERE status = ? ORDER BY created_at, id')
  const put = db.prepare(`
    INSERT INTO threads (id,status,created_at,document) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status, document=excluded.document
  `)
  const insertEvent = db.prepare('INSERT INTO events (thread_id, document) VALUES (?, ?)')
  const selectEvents = db.prepare('SELECT id, document FROM events WHERE thread_id = ? ORDER BY id')
  const insertJob = db.prepare('INSERT INTO lifecycle_jobs (id,thread_id,document) VALUES (?,?,?)')
  const pendingJobs = db.prepare('SELECT id,thread_id,document FROM lifecycle_jobs WHERE pending = 1 ORDER BY rowid LIMIT 100')
  const finishJob = db.prepare("UPDATE lifecycle_jobs SET pending = 0, document = '{}' WHERE id = ?")
  const sizeOfHookTree = db.prepare("SELECT count(*) AS count FROM threads WHERE json_extract(document, '$.hookRootId') = ?")
  const countJobs = db.prepare('SELECT count(*) AS count FROM lifecycle_jobs WHERE thread_id = ?')
  const insertAudit = db.prepare('INSERT INTO factory_audit (factory_id,document) VALUES (?,?)')
  const selectAudit = db.prepare('SELECT id,document FROM factory_audit WHERE factory_id = ? ORDER BY id DESC LIMIT 100')
  const unpack = (row) => row && JSON.parse(row.document)
  const get = (id) => unpack(select.get(id))

  function save(thread, type, message, data, jobs = [], finishedJob) {
    const time = new Date().toISOString()
    const next = { ...thread, updatedAt: time }
    const event = { type, message, time, stageId: data?.stageId ?? thread.stageId, data }
    db.exec('BEGIN IMMEDIATE')
    try {
      put.run(next.id, next.status, next.createdAt, JSON.stringify(next))
      const { lastInsertRowid } = insertEvent.run(next.id, JSON.stringify(event))
      for (const job of jobs) {
        const id = 'hook:' + lastInsertRowid + ':' + job.rule.id
        insertJob.run(id, next.id, JSON.stringify(job))
      }
      if (finishedJob) finishJob.run(finishedJob)
      db.exec('COMMIT')
      return next
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return {
    get, save,
    pendingJobs: () => pendingJobs.all().map((row) => ({ ...unpack(row), id: row.id, parentId: row.thread_id })),
    hookTreeSize: (id) => sizeOfHookTree.get(id).count,
    jobCount: (id) => countJobs.get(id).count,
    list: (factoryId = 'default') => list.all(factoryId).map(unpack),
    pendingDelivery: () => unpack(pendingDelivery.get()),
    byAutomation: (key) => unpack(automation.get(key)),
    byStatus: (status) => byStatus.all(status).map(unpack),
    events: (id) => selectEvents.all(id).map((row) => ({ id: row.id, ...unpack(row) })),
    recordAudit(factoryId, type, message, data) {
      insertAudit.run(factoryId, JSON.stringify({ time: new Date().toISOString(), type, message, data }))
    },
    audit: (factoryId) => selectAudit.all(factoryId).map((row) => ({ id: row.id, ...unpack(row) })),
    close() {
      db.close()
      lease.close()
    },
  }
}
