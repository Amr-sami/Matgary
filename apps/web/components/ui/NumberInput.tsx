"use client";

// Text input for money / quantities / percentages (input-validation pass).
// Keeps the typed string, folds Arabic/Persian digits while typing, parses
// with the shared domain parser and shows the localised error under the
// field once it was blurred (or when the form says `showError`).

import { forwardRef, useState, type InputHTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { useOptionalDictionary, useOptionalLocale } from "@/components/i18n/DictionaryProvider";
import {
  numberInputAttrs,
  parseNumberField,
  sanitizeNumberField,
  type NumberFieldSpec,
} from "@/lib/forms/number-field";
import { numberErrorText, type ValidationDict } from "@/lib/forms/messages";

const BASE =
  "w-full px-4 py-2.5 rounded-lg border border-border bg-white text-text-primary placeholder:text-text-secondary focus:outline-none focus:border-accent transition-colors";

export interface NumberInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "inputMode" | "defaultValue"> {
  value: string;
  onValueChange: (next: string) => void;
  spec: NumberFieldSpec;
  label?: string;
  /** Extra error (business rule / server field error); shown over the parse error. */
  error?: string | null;
  /** Show the parse error even before blur (after a submit attempt). */
  showError?: boolean;
  /** Replace the default input classes entirely. */
  className?: string;
  wrapperClassName?: string;
  errorClassName?: string;
}

/** Hook form for callers that render their own <input>. */
export function useNumberFieldError(value: string, spec: NumberFieldSpec): string | undefined {
  const dict = useOptionalDictionary() as ValidationDict | null;
  const locale = useOptionalLocale() ?? "ar";
  const r = parseNumberField(value, spec);
  if (r.ok) return undefined;
  return dict ? numberErrorText(r, dict, locale) : r.error;
}

export const NumberInput = forwardRef<HTMLInputElement, NumberInputProps>(function NumberInput(
  { value, onValueChange, spec, label, error, showError, className, wrapperClassName, errorClassName, onBlur, id, ...rest },
  ref,
) {
  const [touched, setTouched] = useState(false);
  const parseError = useNumberFieldError(value, spec);
  const visible = error || ((touched || showError) && parseError) || undefined;
  const errId = id ? `${id}-error` : undefined;
  return (
    <div className={wrapperClassName ?? "w-full"}>
      {label && (
        <label htmlFor={id} className="block text-sm font-medium text-text-secondary mb-1.5">
          {label}
        </label>
      )}
      <input
        ref={ref}
        id={id}
        {...numberInputAttrs(spec)}
        {...rest}
        value={value}
        aria-invalid={visible ? true : undefined}
        aria-describedby={visible && errId ? errId : undefined}
        onChange={(e) => onValueChange(sanitizeNumberField(e.target.value, spec))}
        onBlur={(e) => {
          setTouched(true);
          onBlur?.(e);
        }}
        className={cn(className ?? BASE, visible && "border-danger")}
      />
      {visible && (
        <p id={errId} role="alert" className={errorClassName ?? "mt-1 text-xs text-danger"}>
          {visible}
        </p>
      )}
    </div>
  );
});
