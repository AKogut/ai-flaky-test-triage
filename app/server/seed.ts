import { clear, create, update, type Db, type Task } from './db.js'

/**
 * The starting state: the same ids, the same order and the same timestamps every
 * time. Six rows, enough for ordering, filtering and drag targets.
 *
 * `tests/e2e/README.md` says what the specs need from these rows. Read it before
 * changing one.
 */

export const SEED_TIME = '2026-01-15T09:00:00.000Z'

interface SeedRow {
  title: string
  description: string
  completed?: boolean
}

export const SEED: readonly SeedRow[] = [
  { title: 'Write the incident postmortem', description: 'Due Friday. Include the timeline.' },
  { title: 'Review the migration plan', description: 'Second pass — check the rollback path.' },
  { title: 'Renew the staging certificate', description: '', completed: true },
  { title: 'Review the release checklist', description: 'Signed off last week.', completed: true },
  { title: 'Draft the release notes', description: 'Wait for the eval numbers first.' },
  { title: 'Investigate the board spec', description: 'It has failed four times this week.' },
]

/** Replaces whatever was there. Returns the rows so a caller can assert on ids without re-reading. */
export function seed(db: Db): Task[] {
  clear(db)

  const created = SEED.map((row, index) => {
    const task = create(
      db,
      { title: row.title, description: row.description, position: index + 1 },
      SEED_TIME,
    )
    return row.completed === true
      ? (update(db, task.id, { status: 'completed' }, SEED_TIME) ?? task)
      : task
  })

  return created
}
