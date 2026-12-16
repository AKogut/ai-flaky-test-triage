import { useState } from 'react'
import type { Task, TaskStatus } from './api'

const LABELS: Record<TaskStatus, string> = { open: 'Open', started: 'In progress', done: 'Done' }

interface Props {
  task: Task
  onRename: (id: string, title: string) => Promise<void>
}

export function TaskRow({ task, onRename }: Props) {
  const [title, setTitle] = useState(task.title)
  return (
    <li>
      <input type="checkbox" data-testid="filter-done" />
      <input aria-label="Title" value={title} onChange={(event) => setTitle(event.target.value)} />
      <button onClick={() => void onRename(task.id, title)}>Save</button>
      <span data-testid="status">{LABELS[task.status]}</span>
    </li>
  )
}
