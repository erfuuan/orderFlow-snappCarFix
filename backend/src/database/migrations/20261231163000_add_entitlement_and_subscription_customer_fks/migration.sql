-- Integrity was verified before this migration: no orphan customer_id values and no identity mismatches.
ALTER TABLE "digital_entitlements"
  ADD CONSTRAINT "digital_entitlements_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "customers"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "customers"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
