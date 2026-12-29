-- 0125: passwords exist only as PBKDF2 hashes. The reversible AES copies the
-- platform owner could view (password_enc) are erased. Data-only UPDATE: the
-- column stays, so no table is rebuilt (D1 DROP TABLE cascades, see 0112).
UPDATE accounts SET password_enc = NULL WHERE password_enc IS NOT NULL;
