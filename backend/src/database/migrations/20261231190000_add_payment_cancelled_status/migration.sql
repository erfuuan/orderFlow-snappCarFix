-- Add a terminal cancelled payment status. PostgreSQL cannot use a newly added
-- enum value in the same transaction, so related CHECK updates live in the next migration.
ALTER TYPE "payment_status" ADD VALUE 'CANCELLED';
