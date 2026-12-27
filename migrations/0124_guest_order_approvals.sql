-- Written by hand, not generated.
--
-- 顾客自助单待店员确认: a guest's own order that is large (the same dish more
-- than 4 times, or the table's self-service orders over its seats' limit) is
-- not an order yet. It waits here, with the order as the guest sent it, until
-- a waiter confirms it (it is then placed exactly as sent, and goes to the
-- kitchen) or turns it down. Nothing reaches the kitchen board, the bill or
-- the points before that. A table of its own, IF NOT EXISTS, because 0001
-- (generated from the Node schema) already has it on a new database.
CREATE TABLE IF NOT EXISTS guest_order_approvals (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL DEFAULT 't_default',
      client_request_id TEXT NOT NULL,
      table_no TEXT NOT NULL,
      channel TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      detail_json TEXT NOT NULL,
      input_json TEXT NOT NULL,
      total_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      decided_at TEXT,
      decided_by TEXT,
      order_id TEXT
    );
CREATE UNIQUE INDEX IF NOT EXISTS idx_guest_order_approvals_request ON guest_order_approvals(tenant_id, client_request_id);
CREATE INDEX IF NOT EXISTS idx_guest_order_approvals_table ON guest_order_approvals(tenant_id, table_no, status);
