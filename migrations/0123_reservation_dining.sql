-- Written by hand, not generated.
--
-- What a booking was made for (点餐 / 火锅 / 自助餐 / 烧烤 …), picked by the guest
-- from the owner's list (reservation settings, `diningTypes`). The snapshot
-- is the id and the three names as the guest saw them, so a type renamed or
-- removed later leaves old bookings readable. A booking with no row here was
-- made without one. A table of its own, IF NOT EXISTS, because 0001 (generated
-- from the Node schema) already has it on a new database, and SQLite has no
-- ADD COLUMN IF NOT EXISTS.
CREATE TABLE IF NOT EXISTS reservation_dining (
      reservation_id TEXT PRIMARY KEY REFERENCES reservations(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL DEFAULT 't_default',
      snapshot TEXT NOT NULL
    );
