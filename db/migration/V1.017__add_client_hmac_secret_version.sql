-- TypeScript port only; not (yet) in the Java service's migrations.
-- The secret-store (Key Vault) version that is the active HMAC secret of the key. A rotation writes
-- a new version and records it here in the same transaction, so a rotation that fails before commit
-- leaves the previous secret active. NULL, for every row that existed before this migration and for
-- a row the Java service writes, means the secret's latest version, which is what was used until
-- now; the first rotation of such a key records its current version here before writing a new one.
ALTER TABLE client_hmac ADD COLUMN secret_version varchar(64);
