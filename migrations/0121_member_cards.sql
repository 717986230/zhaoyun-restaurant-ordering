CREATE TABLE IF NOT EXISTS member_cards (
      customer_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL DEFAULT 't_default',
      card_no TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
CREATE UNIQUE INDEX IF NOT EXISTS idx_member_cards_no ON member_cards(tenant_id, card_no);
CREATE TABLE IF NOT EXISTS member_code_tokens (
      token_hash TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL DEFAULT 't_default',
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );
CREATE INDEX IF NOT EXISTS idx_member_code_tokens_customer ON member_code_tokens(tenant_id, customer_id);
