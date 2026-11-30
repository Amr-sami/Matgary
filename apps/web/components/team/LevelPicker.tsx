"use client";

import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { LEVEL_PERMISSIONS, STAFF_LEVELS, levelOf, type Permission, type StaffLevel } from "@/lib/permissions";
import { cn } from "@/lib/utils";

/**
 * Three level rows instead of a box per permission (lib/permissions.ts
 * STAFF_LEVELS). Picking a level writes that level's exact permission set, so
 * every member of a level sees the same app. Same copy as the mobile picker.
 */
export function LevelPicker({
  value,
  onChange,
  disabled,
}: {
  value: Permission[];
  onChange: (next: Permission[]) => void;
  disabled?: boolean;
}) {
  const t = useDictionary().app.teamAdmin.levels;
  const current = levelOf(value);
  return (
    <div role="radiogroup" className="space-y-2">
      {current === null && value.length > 0 && (
        <p className="text-sm text-orange-700">{t.custom}</p>
      )}
      {STAFF_LEVELS.map((level: StaffLevel) => {
        const selected = current === level;
        return (
          <button
            key={level}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange([...LEVEL_PERMISSIONS[level]])}
            data-testid={`level-${level}`}
            className={cn(
              "w-full flex items-start gap-3 rounded-md border bg-white px-3 py-2.5 text-start transition-colors disabled:opacity-60",
              selected ? "border-2 border-accent" : "border-border hover:border-text-secondary",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "mt-1 w-5 h-5 shrink-0 rounded-full border-2 flex items-center justify-center",
                selected ? "border-accent" : "border-border",
              )}
            >
              {selected && <span className="w-2.5 h-2.5 rounded-full bg-accent" />}
            </span>
            <span className="min-w-0">
              <span className="block font-bold text-text-primary">{t[level].title}</span>
              <span className="block text-xs leading-relaxed text-text-secondary">{t[level].body}</span>
            </span>
          </button>
        );
      })}
      <p className="text-xs text-text-secondary">{t.note}</p>
    </div>
  );
}

/** The level name for a member's badge, or null for a custom set. */
export function useLevelLabel(): (permissions: Permission[]) => string | null {
  const t = useDictionary().app.teamAdmin.levels;
  return (permissions) => {
    const level = levelOf(permissions);
    return level ? t[level].title : null;
  };
}
