-- v0.1.3: supersedes_task_id link for task replacement lifecycle.
ALTER TABLE tasks ADD COLUMN supersedes_task_id TEXT;

CREATE INDEX IF NOT EXISTS idx_tasks_supersedes
  ON tasks(supersedes_task_id)
  WHERE supersedes_task_id IS NOT NULL;
