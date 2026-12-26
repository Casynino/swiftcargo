-- The late charge a credit release was given, pinned on its pickup note.
-- Additive: one nullable column. Notes written before the rule keep NULL and
-- are never charged.
ALTER TABLE "PickupNote" ADD COLUMN "creditLatePercent" DECIMAL(5,2);
