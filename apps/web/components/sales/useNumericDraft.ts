"use client";

// A typed string draft over a NUMBER state owned elsewhere (useCart /
// useOrderAdjustments keep numbers because cart-math reads them).
//
//  - Typing a valid value pushes the parsed number into the owner state.
//  - Typing an invalid value keeps the owner state as it was (nothing is
//    coerced to 0) and the form blocks add/submit on the inline error.
//  - When the owner state changes from outside (product picked → list price,
//    form reset → 1 / 0), the draft follows it.

import { useState } from "react";
import { numberToField, parseNumberField, sanitizeNumberField, type NumberFieldSpec } from "@/lib/forms/number-field";

export function useNumericDraft(
  value: number,
  setValue: (n: number) => void,
  spec: NumberFieldSpec,
  /** What an empty optional field means for the owner state (0 = none). */
  emptyAs = 0,
): { raw: string; onChange: (raw: string) => void } {
  const [raw, setRaw] = useState(() => (value === emptyAs && spec.optional ? "" : numberToField(value)));
  const [synced, setSynced] = useState(value);
  if (value !== synced) {
    // External change (adjust state during render — React's documented pattern).
    setSynced(value);
    setRaw(value === emptyAs && spec.optional ? "" : numberToField(value));
  }
  const onChange = (next: string) => {
    const clean = sanitizeNumberField(next, spec);
    setRaw(clean);
    const r = parseNumberField(clean, spec);
    if (r.ok) {
      const n = r.value ?? emptyAs;
      setSynced(n);
      setValue(n);
    }
  };
  return { raw, onChange };
}
