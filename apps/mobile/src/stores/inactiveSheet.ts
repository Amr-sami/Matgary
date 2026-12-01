import { create } from "zustand";

/**
 * The "your store is paused" sheet (components/subscription/InactiveSheet).
 *
 * An expired store is READ-ONLY in the app: everything can be browsed, every
 * write is refused (server: 402 SUBSCRIPTION_REQUIRED for non-GET; client:
 * the outbox refuses to queue). The sheet opens
 *   - once per app foreground while the store is inactive (SuspensionRouter),
 *   - whenever a write is refused,
 *   - when the read-only banner is tapped,
 * and the user can always close it and keep browsing.
 */
interface InactiveSheetState {
  visible: boolean;
  show: () => void;
  hide: () => void;
}

export const useInactiveSheet = create<InactiveSheetState>((set) => ({
  visible: false,
  show: () => set({ visible: true }),
  hide: () => set({ visible: false }),
}));
