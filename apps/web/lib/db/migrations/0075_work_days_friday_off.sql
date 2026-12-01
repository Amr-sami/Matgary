-- employee_schedules.work_days default: Friday off, as 0069's comment intended.
-- Bit 0 = Sunday … bit 6 = Saturday. 0069 shipped DEFAULT 125 (0b1111101),
-- which is Monday off; Friday off is 95 (0b1011111). Production had no rows
-- when this was found (2026-12-01), so only the default changes.
ALTER TABLE employee_schedules ALTER COLUMN work_days SET DEFAULT 95;
