-- Written by hand, not generated. Data only: it changes no table.
--
-- The "top-ups earn points" switch is gone (2026-12-03, owner's decision):
-- only what guests spend earns points, on the whole bill however it is paid.
-- A tenant's stored loyalty settings may still carry the old `topUpPoints`
-- key; this removes that one key and nothing else (the on/off switch, the
-- rate and the rewards stay). Re-running it is a no-op. Points already
-- granted for past top-ups are not touched. The code also ignores the key if
-- it is ever stored again, so this migration is tidiness, not a dependency.
-- Rollback: nothing to restore for the feature itself (revert the release);
-- to bring the key back for a tenant that had it on:
--   UPDATE app_settings SET value = json_set(value, '$.topUpPoints', json('true')) WHERE key = 'loyalty' AND tenant_id = '<tenant>' AND json_valid(value);
UPDATE app_settings
SET value = json_remove(value, '$.topUpPoints')
WHERE key = 'loyalty'
  AND json_valid(value)
  AND json_type(value, '$.topUpPoints') IS NOT NULL;
