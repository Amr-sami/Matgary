import { createMMKV } from "react-native-mmkv";
import { create } from "zustand";

import { useSession } from "@/stores/session";

/**
 * First-time setup prompts — "this needs setting up first, go there now?".
 *
 * The first time a store uses something that depends on settings it has not
 * filled in yet (e.g. sharing a receipt before the receipt has a logo and
 * phone), one popup offers to jump straight to the right settings screen.
 * Asked once per store per device: "Later" is a real answer, so the same
 * question never nags again (it is not a blocker — the action still runs on
 * "Later").
 *
 * The popup is the app's own (components/ui/AppPopup), drawn by
 * <SetupPromptHost/> in the (app) layout — never the OS alert.
 *
 * "Seen" lives in MMKV (nothing secret), keyed by tenant + prompt key.
 */
export type SetupPromptKey = "receipt";
export type SetupChoice = "setup" | "later" | "skip";

export interface SetupPromptCopy {
  title: string;
  body: string;
  setup: string;
}

const storage = createMMKV({ id: "setup-prompts" });

function storageKey(key: SetupPromptKey): string | null {
  const tenantId = useSession.getState().me?.tenant.id;
  return tenantId ? `${tenantId}:${key}` : null;
}

export function hasSeenSetupPrompt(key: SetupPromptKey): boolean {
  const k = storageKey(key);
  return k ? storage.getBoolean(k) ?? false : true;
}

interface PromptState {
  active: (SetupPromptCopy & { resolve: (c: SetupChoice) => void }) | null;
  answer: (c: Exclude<SetupChoice, "skip">) => void;
}

export const useSetupPrompt = create<PromptState>((set, get) => ({
  active: null,
  answer: (c) => {
    const a = get().active;
    set({ active: null });
    a?.resolve(c);
  },
}));

/**
 * Shows the prompt once. Resolves "setup" when the user chose to go set it
 * up, "later" when they chose to continue, and "skip" when it was already
 * asked before (or there is no signed-in store) — no popup in that case.
 */
export function askSetupOnce(key: SetupPromptKey, copy: SetupPromptCopy): Promise<SetupChoice> {
  const k = storageKey(key);
  if (!k || storage.getBoolean(k)) return Promise.resolve("skip");
  if (useSetupPrompt.getState().active) return Promise.resolve("skip");
  storage.set(k, true);
  return new Promise((resolve) => {
    useSetupPrompt.setState({ active: { ...copy, resolve } });
  });
}
