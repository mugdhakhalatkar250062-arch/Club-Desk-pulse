import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const dataDirectory = new URL('../data/', import.meta.url)
const databasePath = process.env.CLUB_DB || fileURLToPath(new URL('club.sqlite', dataDirectory))
if (databasePath !== ':memory:') mkdirSync(dataDirectory, { recursive: true })
export const db = new DatabaseSync(databasePath)
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, goal TEXT NOT NULL, day TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, responsibility TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id),
    title TEXT NOT NULL, owner_id TEXT REFERENCES people(id), due TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('open','blocked','submitted','approved')),
    essential INTEGER NOT NULL CHECK(essential IN (0,1)), note TEXT NOT NULL,
    done_criteria TEXT NOT NULL DEFAULT '',
    review_note TEXT NOT NULL DEFAULT '',
    evidence_url TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
    member_id TEXT NOT NULL REFERENCES people(id), action TEXT NOT NULL,
    note TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS task_drafts (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id),
    title TEXT NOT NULL,
    owner_id TEXT REFERENCES people(id),
    due TEXT NOT NULL,
    essential INTEGER NOT NULL CHECK(essential IN (0,1)),
    done_criteria TEXT NOT NULL DEFAULT '',
    source_excerpt TEXT NOT NULL DEFAULT '',
    confidence TEXT NOT NULL DEFAULT 'medium' CHECK(confidence IN ('high','medium','low')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','dismissed')),
    created_by TEXT NOT NULL REFERENCES people(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS tasks_by_event ON tasks(event_id);
  CREATE INDEX IF NOT EXISTS activity_by_task ON activity(task_id);
  CREATE INDEX IF NOT EXISTS drafts_by_event ON task_drafts(event_id);
`)

// Migrate older SQLite databases that predate done_criteria, review_note, and evidence_url.
const taskColumns = new Set(db.prepare('PRAGMA table_info(tasks)').all().map(column => column.name))
if (!taskColumns.has('done_criteria')) db.exec("ALTER TABLE tasks ADD COLUMN done_criteria TEXT NOT NULL DEFAULT ''")
if (!taskColumns.has('review_note')) db.exec("ALTER TABLE tasks ADD COLUMN review_note TEXT NOT NULL DEFAULT ''")
if (!taskColumns.has('evidence_url')) db.exec("ALTER TABLE tasks ADD COLUMN evidence_url TEXT NOT NULL DEFAULT ''")

export function transaction(work) {
  db.exec('BEGIN')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

if (!db.prepare('SELECT 1 FROM events LIMIT 1').get()) {
  const fixture = process.env.CLUB_FIXTURE || new URL('../fixtures/club.json', import.meta.url)
  const { people, events } = JSON.parse(readFileSync(fixture, 'utf8'))
  const insertEvent = db.prepare('INSERT INTO events VALUES (?,?,?,?)')
  const insertPerson = db.prepare('INSERT INTO people VALUES (?,?,?,?)')
  const insertTask = db.prepare('INSERT INTO tasks (id, event_id, title, owner_id, due, status, essential, note, done_criteria, review_note, evidence_url) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
  const insertActivity = db.prepare('INSERT INTO activity (task_id, member_id, action, note, created_at) VALUES (?,?,?,?,?)')
  transaction(() => {
    for (const person of people) {
      insertPerson.run(person.id, person.name, person.role, person.responsibility)
    }
    for (const event of events) {
      insertEvent.run(event.id, event.title, event.goal, event.day)
      for (const task of event.tasks) {
        insertTask.run(
          task.id, event.id, task.title, task.ownerId, task.due, task.status,
          Number(task.essential), task.note, task.doneCriteria || '', task.reviewNote || '', task.evidenceUrl || ''
        )
        if (task.ownerId && task.note) {
          const recordedAt = task.id === 'build-day-01' ? '2026-12-16T18:45:00.000Z' : '2026-12-16T10:00:00+05:30'
          insertActivity.run(task.id, task.ownerId, 'imported', task.note, recordedAt)
        }
      }
    }
  })
}

// Older copies of the board had a lead but no secretary account.
db.prepare("INSERT OR IGNORE INTO people VALUES ('riya', 'Riya', 'Secretary', 'Coordinates the club calendar and follows up on decisions.')").run()
