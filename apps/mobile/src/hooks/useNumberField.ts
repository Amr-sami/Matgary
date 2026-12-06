import { useCallback, useState } from "react";

import { t } from "@/i18n";
import {
  NUMBER_TEXT_MAX,
  numberFieldError,
  numberKeyboard,
  parseNumberField,
  sanitizeNumberField,
  type NumberFieldRules,
  type NumberParse,
} from "@/lib/number-field";

/**
 * State for one numeric text field on top of @/lib/number-field.
 *
 *   const price = useNumberField({ kind: "money", min: 1 });
 *   <Field label=… {...price.fieldProps} />
 *   onSubmit: if (!price.check()) return; send(price.value)
 *
 * - onChangeText folds ٠-٩ / ۰-۹ / ٫ and never deletes a digit;
 * - the error shows after blur or after check() (submit), not while typing;
 * - a server `fields[]` message for this field can be pinned with
 *   setServerError() and clears on the next keystroke.
 */
export interface NumberField {
  text: string;
  setText: (raw: string) => void;
  /** Replace the text programmatically (prefill / reset) and clear errors. */
  reset: (text?: string) => void;
  result: NumberParse;
  /** Parsed value; undefined while the text is not acceptable. */
  value: number | null | undefined;
  valid: boolean;
  /** Message to show now (after blur / check), else null. */
  error: string | null;
  /** Mark as submitted; returns validity. */
  check: () => boolean;
  setServerError: (message: string | null) => void;
  fieldProps: {
    value: string;
    onChangeText: (raw: string) => void;
    onBlur: () => void;
    keyboardType: ReturnType<typeof numberKeyboard>;
    maxLength: number;
    ltr: true;
    autoCorrect: false;
    autoCapitalize: "none";
    error: string | null;
  };
}

export function useNumberField(rules: NumberFieldRules, initial = ""): NumberField {
  const [text, setRaw] = useState(initial);
  const [shown, setShown] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const result = parseNumberField(text, rules);
  const error = serverError ?? (shown ? numberFieldError(result, t) : null);

  const setText = useCallback(
    (raw: string) => {
      setServerError(null);
      setRaw(sanitizeNumberField(raw, rules));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rules.kind],
  );
  const reset = useCallback((next = "") => {
    setRaw(next);
    setShown(false);
    setServerError(null);
  }, []);

  return {
    text,
    setText,
    reset,
    result,
    value: result.ok ? result.value : undefined,
    valid: result.ok,
    error,
    check: () => {
      setShown(true);
      return result.ok;
    },
    setServerError,
    fieldProps: {
      value: text,
      onChangeText: setText,
      onBlur: () => setShown(true),
      keyboardType: numberKeyboard(rules.kind),
      maxLength: NUMBER_TEXT_MAX,
      ltr: true,
      autoCorrect: false,
      autoCapitalize: "none",
      error,
    },
  };
}
