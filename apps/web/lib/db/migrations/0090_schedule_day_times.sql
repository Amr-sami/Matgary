-- Per-day shift times (owner request 2026-12-15): a weekday may start/end at
-- a different time than the schedule's default. Keys "0".."6" (0 = Sunday,
-- same bit order as work_days) → {"start":"HH:MM","end":"HH:MM"}. A day
-- without a key uses shift_start / shift_end. Days off stay in work_days.
ALTER TABLE employee_schedules
  ADD COLUMN IF NOT EXISTS day_times jsonb NOT NULL DEFAULT '{}'::jsonb;
