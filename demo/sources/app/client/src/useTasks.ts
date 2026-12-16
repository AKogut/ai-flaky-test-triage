import { useCallback, useEffect, useState } from 'react'
import { api, type Task, type TaskStatus } from './api'

/**
 * The board's tasks, and every change a row can make to one.
 *
 * Each change goes to the server and then into local state, so the board never
 * has to reload the list to show what the user just did.
 */

export interface TasksState {
  tasks: Task[]
  loading: boolean
  error: string | null
}

export function useTasks() {
  const [tasks, setTasks] = useState<Task[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setTasks(await api.listTasks())
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load the board')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function add(title: string) {
    const created = await api.createTask({ title })
    setTasks((current) => [...current, created])
  }

  async function remove(id: string) {
    await api.deleteTask(id)
    setTasks((current) => current.filter((t) => t.id !== id))
  }

  async function move(id: string, status: TaskStatus) {
    const updated = await api.updateTask(id, { status })
    setTasks((current) => current.map((t) => (t.id === id ? updated : t)))
  }

  async function reopen(id: string) {
    const updated = await api.reopenTask(id)
    setTasks((current) => current.map((t) => (t.id === id ? updated : t)))
  }

  async function complete(id: string) {
    // Optimistic: paint the change before the request settles.
    setTasks((current) => current.map((t) => (t.id === id ? { ...t, status: 'done' } : t)))
    await api.completeTask(id)
  }

  async function rename(id: string, title: string) {
    const updated = await api.updateTask(id, { title })
    setTasks((current) => current.map((t) => (t.id === id ? updated : t)))
  }

  return { tasks, loading, error, add, remove, move, reopen, complete, rename, reload: load }
}
