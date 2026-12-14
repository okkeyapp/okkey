-- Scope a pending recovery device row to the session that created it.
ALTER TABLE devices
  ADD COLUMN IF NOT EXISTS creating_session_id bigint REFERENCES sessions(id) ON DELETE SET NULL;

COMMENT ON COLUMN devices.creating_session_id IS
  'Session that created this pending recovery binding. Other sessions must not reuse or bind to the row.';
