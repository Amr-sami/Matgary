import { createMMKV } from "react-native-mmkv";
import { create } from "zustand";

/**
 * First-visit guide — the popups that point at each icon on Home the first
 * time a user lands there (canvas "First-visit guide").
 *
 * Targets register themselves through `guideRef(key)`, a stable callback ref
 * per key, so the bottom bar can attach one inside its `.map()` without a
 * hook. The overlay measures the target with `measureInWindow` when its step
 * comes up; a key that never registered (the user lacks that tab's
 * permission) or measures 0×0 (the bell before sign-in) is skipped.
 *
 * "Seen" is per user on this device (MMKV — nothing secret). Replaying from
 * More just calls `open()`.
 */

/** Step order. Keys are the bottom-bar route names, plus the two header icons. */
export const GUIDE_STEPS = ["sales", "inventory", "add-product", "purchases", "insights", "more", "ai", "bell"] as const;
export type GuideKey = (typeof GUIDE_STEPS)[number];

const storage = createMMKV({ id: "first-visit-guide" });
const seenKey = (userId: string) => `seen:${userId}`;

export function hasSeenGuide(userId: string): boolean {
  return storage.getBoolean(seenKey(userId)) ?? false;
}

export function markGuideSeen(userId: string): void {
  storage.set(seenKey(userId), true);
}

/** The one-time permissions prompt (notifications + location) on first open. */
const permsKey = (userId: string) => `perms-asked:${userId}`;
export function hasAskedPermissions(userId: string): boolean {
  return storage.getBoolean(permsKey(userId)) ?? false;
}
export function markPermissionsAsked(userId: string): void {
  storage.set(permsKey(userId), true);
}

type Node = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void };

const nodes = new Map<GuideKey, Node>();
const callbacks = new Map<GuideKey, (node: Node | null) => void>();

/** Stable callback ref for a guide target. */
export function guideRef(key: GuideKey): (node: Node | null) => void {
  let cb = callbacks.get(key);
  if (!cb) {
    cb = (node) => {
      if (node) nodes.set(key, node);
      else nodes.delete(key);
    };
    callbacks.set(key, cb);
  }
  return cb;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Resolves to the target's window rect, or null if it is absent or empty. */
export function measureTarget(key: GuideKey): Promise<Rect | null> {
  const node = nodes.get(key);
  if (!node) return Promise.resolve(null);
  return new Promise((resolve) => {
    // A node that unmounted (or was replaced by a fast refresh) may never call
    // back, which would leave the guide dimmed with no card. Give up after a
    // moment and treat the target as absent.
    const timer = setTimeout(() => resolve(null), 500);
    try {
      node.measureInWindow((x, y, w, h) => {
        clearTimeout(timer);
        resolve(w > 0 && h > 0 ? { x, y, w, h } : null);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

type Phase = "idle" | "intro" | "steps" | "done";

interface GuideState {
  phase: Phase;
  open: () => void;
  setPhase: (p: Phase) => void;
  close: () => void;
}

export const useGuide = create<GuideState>((set) => ({
  phase: "idle",
  open: () => set({ phase: "intro" }),
  setPhase: (phase) => set({ phase }),
  close: () => set({ phase: "idle" }),
}));
