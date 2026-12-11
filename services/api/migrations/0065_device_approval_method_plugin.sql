-- Allow enterprise plugin auto-approval of pending devices (TSK-491).
ALTER TABLE devices
  DROP CONSTRAINT IF EXISTS devices_approval_method_check;

ALTER TABLE devices
  ADD CONSTRAINT devices_approval_method_check
  CHECK (approval_method IS NULL OR approval_method IN ('device', 'passkey', 'plugin'));

COMMENT ON COLUMN devices.approval_method IS
  'device: trusted approver. passkey: pending device submitted share B after a PRF unwrap. plugin: enterprise onDevicePendingApproval auto-approve. NULL if trusted before this column.';
