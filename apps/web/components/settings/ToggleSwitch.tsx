"use client";

// The settings on/off switch (extracted from /settings/notifications so the
// notification sub-pages share the exact same control).

export function ToggleSwitch({
  value,
  onChange,
  disabled,
  testId,
  label,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  testId?: string;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      data-testid={testId}
      aria-label={label}
      aria-checked={value}
      disabled={disabled}
      onClick={() => onChange(!value)}
      className={`inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors ${
        value ? "bg-primary" : "bg-bg-main"
      } ${disabled ? "opacity-50 cursor-not-allowed" : ""}`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
          value ? "translate-x-5" : "translate-x-1"
        }`}
      />
    </button>
  );
}
