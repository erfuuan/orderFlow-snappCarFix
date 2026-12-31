-- Email uniqueness was verified before this migration: customers_email_key exists,
-- stored emails already match lower(btrim(email)), and no duplicate emails were found.
-- Existing customers keep a null password hash and remain valid without login credentials.
ALTER TABLE "customers" ADD COLUMN "password_hash" TEXT;
