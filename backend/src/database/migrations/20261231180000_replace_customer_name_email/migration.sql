-- Split the existing full name into first and last name, then drop email.
-- Customers that already have a password hash but no phone receive a unique phone
-- so they can still log in after email is removed.
ALTER TABLE "customers" ADD COLUMN "first_name" VARCHAR(255);
ALTER TABLE "customers" ADD COLUMN "last_name" VARCHAR(255);

UPDATE "customers"
SET
  "first_name" = CASE
    WHEN position(' ' IN btrim("name")) = 0 THEN btrim("name")
    ELSE split_part(btrim("name"), ' ', 1)
  END,
  "last_name" = CASE
    WHEN position(' ' IN btrim("name")) = 0 THEN btrim("name")
    ELSE btrim(substr(btrim("name"), length(split_part(btrim("name"), ' ', 1)) + 2))
  END;

UPDATE "customers"
SET "last_name" = "first_name"
WHERE "last_name" IS NULL OR btrim("last_name") = '';

WITH numbered AS (
  SELECT
    "id",
    row_number() OVER (ORDER BY "created_at", "id") AS n
  FROM "customers"
  WHERE "password_hash" IS NOT NULL
    AND "phone" IS NULL
)
UPDATE "customers" AS c
SET "phone" = '0997' || lpad(numbered.n::text, 7, '0')
FROM numbered
WHERE c."id" = numbered."id"
  AND NOT EXISTS (
    SELECT 1
    FROM "customers" AS other
    WHERE other."phone" = '0997' || lpad(numbered.n::text, 7, '0')
  );

ALTER TABLE "customers" ALTER COLUMN "first_name" SET NOT NULL;
ALTER TABLE "customers" ALTER COLUMN "last_name" SET NOT NULL;
ALTER TABLE "customers" DROP COLUMN "name";
ALTER TABLE "customers" DROP COLUMN "email";
