-- Written by hand, not generated. Data only: it changes no table.
--
-- Top-ups no longer earn points (2026-12-03, owner's decision): only what
-- guests spend earns them, at 1 point per 10 euros by default. The shipped
-- default of loyalty.topUpPoints is now false; a tenant that stored `true`
-- under the old default is turned off here, once, by the migration runner.
-- Only that one key changes (rewards, rate and the on/off switch stay), and
-- re-running it is a no-op. Points already granted are not touched.
-- Roll back with:  UPDATE app_settings SET value = json_set(value, '$.topUpPoints', json('true')) WHERE key = 'loyalty' AND json_valid(value);
UPDATE app_settings
SET value = json_set(value, '$.topUpPoints', json('false'))
WHERE key = 'loyalty'
  AND json_valid(value)
  AND json_extract(value, '$.topUpPoints') = 1;
