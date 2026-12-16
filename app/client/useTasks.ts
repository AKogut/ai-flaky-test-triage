import { useCallback, useEffect, useState } from 'react'
import * as api from './api.js'
import type { Task } from './api.js'

/**
 * All of TaskFlow's state, and the only place a write happens.
 *
 * One hook rather than state scattered through the components: every write is
 * here, and the components render what it holds.
 *
 * ## What is optimistic and what is not
 *
 * **Completing and reordering are.** They are the interactions a user repeats,
 * and the ones where a round trip is felt. They paint first and then send.
 *
 * **Create, edit and delete are not.** They apply the server's answer, by
 * patching local state with the response rather than refetching the list.
 *
 * `tests/e2e/README.md` covers this file. Read it before changing what the code does.
 */

type Status = 'loading' | 'ready' | 'error'

interface TasksState {
  status: Status
  tasks: Task[]
  /** Why the list could not be loaded. Null once it has been. */
  loadError: string | null
  /** Why the last write failed. Dismissible, and never blocks the list. */
  writeError: string | null
}

export interface Tasks extends TasksState {
  reload: () => Promise<void>
  create: (title: string, description?: string) => Promise<void>
  edit: (id: number, patch: { title?: string; description?: string }) => Promise<void>
  remove: (id: number) => Promise<void>
  toggle: (task: Task) => Promise<void>
  move: (id: number, index: number) => Promise<void>
  dismissWriteError: () => void
}

const message = (failure: unknown): string =>
  failure instanceof Error ? failure.message : 'something went wrong'

export function useTasks(): Tasks {
  const [state, setState] = useState<TasksState>({
    status: 'loading',
    tasks: [],
    loadError: null,
    writeError: null,
  })

  const reload = useCallback(async () => {
    setState((current) => ({ ...current, status: 'loading', loadError: null }))
    try {
      const tasks = await api.listTasks()
      setState((current) => ({ ...current, status: 'ready', tasks, loadError: null }))
    } catch (failure) {
      setState((current) => ({ ...current, status: 'error', loadError: message(failure) }))
    }
  }, [])

  useEffect(() => {
    // Not awaited: `useEffect` cannot take an async function, and every
    // rejection is already handled inside `reload`.
    void reload()
  }, [reload])

  /** Every non-optimistic write, so the error handling exists once. */
  const write = useCallback(
    async (apply: () => Promise<(tasks: Task[]) => Task[]>): Promise<void> => {
      setState((current) => ({ ...current, writeError: null }))
      try {
        const update = await apply()
        setState((current) => ({ ...current, tasks: update(current.tasks) }))
      } catch (failure) {
        setState((current) => ({ ...current, writeError: message(failure) }))
      }
    },
    [],
  )

  const create = useCallback(
    async (title: string, description = ''): Promise<void> => {
      await write(async () => {
        const created = await api.createTask(title, description)
        // Appended rather than re-sorted: the server puts a new task at the end,
        // and sorting again here would be a second implementation of an order
        // that already has one.
        return (tasks) => [...tasks, created]
      })
    },
    [write],
  )

  const edit = useCallback(
    async (id: number, patch: { title?: string; description?: string }): Promise<void> => {
      await write(async () => {
        const updated = await api.updateTask(id, patch)
        return (tasks) => tasks.map((task) => (task.id === id ? updated : task))
      })
    },
    [write],
  )

  const remove = useCallback(
    async (id: number): Promise<void> => {
      await write(async () => {
        await api.deleteTask(id)
        return (tasks) => tasks.filter((task) => task.id !== id)
      })
    },
    [write],
  )

  /**
   * Paint, send, and put *this task's* status back if the server refuses. The
   * rollback names the field rather than restoring a remembered list, so a
   * create that landed while the request was in flight survives it.
   */
  const toggle = useCallback(async (task: Task): Promise<void> => {
    const next: Task['status'] = task.status === 'completed' ? 'active' : 'completed'
    const set = (status: Task['status']) => (tasks: Task[]) =>
      tasks.map((row) => (row.id === task.id ? { ...row, status } : row))

    setState((current) => ({ ...current, writeError: null, tasks: set(next)(current.tasks) }))

    try {
      const updated =
        next === 'completed'
          ? await api.completeTask(task.id)
          : await api.updateTask(task.id, { status: 'active' })
      setState((current) => ({
        ...current,
        tasks: current.tasks.map((row) => (row.id === task.id ? updated : row)),
      }))
    } catch (failure) {
      setState((current) => ({
        ...current,
        writeError: message(failure),
        tasks: set(task.status)(current.tasks),
      }))
    }
  }, [])

  /**
   * Move the row locally, send the index, then replace the list with the order
   * the server returns.
   */
  const move = useCallback(
    async (id: number, index: number): Promise<void> => {
      setState((current) => ({
        ...current,
        writeError: null,
        tasks: reposition(current.tasks, id, index),
      }))

      try {
        const tasks = await api.reorderTask(id, index)
        setState((current) => ({ ...current, tasks }))
      } catch (failure) {
        // A failed reorder does re-read, because unlike the other writes there is
        // no single field to put back: the optimistic move already renumbered the
        // list, and guessing at the previous order would invent one.
        setState((current) => ({ ...current, writeError: message(failure) }))
        await reload()
      }
    },
    [reload],
  )

  const dismissWriteError = useCallback(() => {
    setState((current) => ({ ...current, writeError: null }))
  }, [])

  return { ...state, reload, create, edit, remove, toggle, move, dismissWriteError }
}

/** Local preview of the move the server is about to make. Same rule: index in the result. */
function reposition(tasks: readonly Task[], id: number, index: number): Task[] {
  const moved = tasks.find((task) => task.id === id)
  if (moved === undefined) return [...tasks]

  const others = tasks.filter((task) => task.id !== id)
  const at = Math.min(Math.max(Math.trunc(index), 0), others.length)
  return [...others.slice(0, at), moved, ...others.slice(at)]
}
