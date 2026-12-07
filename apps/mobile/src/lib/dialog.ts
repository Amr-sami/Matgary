/**
 * The app's own alert / confirm dialog — the replacement for React Native's
 * `Alert.alert`, which draws the OS dialog (Android's Material box with teal
 * text buttons, iOS's dark-on-blur panel) instead of the app's white card and
 * brand buttons (field report 2026-12: the purchase-order "receive" confirm).
 *
 * `showDialog(title, message?, buttons?, options?)` takes exactly what
 * `Alert.alert` took, so every call site keeps its strings, its button order
 * and its `style: "cancel" | "destructive"` semantics. `confirmDialog()` is
 * the promise form for new code.
 *
 * Where it draws: an RN <Modal> is its own native window, and iOS refuses to
 * present a second modal from a presenter that already shows one (see
 * useSheetPresence in components/ui/Sheet.tsx). So the dialog is drawn INSIDE
 * the top-most open modal surface — every Sheet, the ScannerSheet and the
 * app-lock cover register as a "host" while they are on screen — and by the
 * root host (its own transparent Modal) only when nothing else is open.
 *
 * Pure state (zustand/vanilla, no React import) so `node --test` can load it;
 * the drawing lives in components/ui/DialogHost.tsx.
 */
import { createStore } from "zustand/vanilla";

export type DialogButtonStyle = "default" | "cancel" | "destructive";

/** Same shape as React Native's AlertButton. */
export interface DialogButton {
  text?: string;
  /** On a prompt dialog, receives the typed text (like Alert.prompt). */
  onPress?: (value?: string) => void;
  style?: DialogButtonStyle;
}

/** Same shape as React Native's AlertOptions (the parts that matter here). */
export interface DialogOptions {
  /** Back button / backdrop tap dismisses a dialog that has no cancel button. */
  cancelable?: boolean;
  onDismiss?: () => void;
}

export interface DialogRequest {
  id: number;
  title: string;
  message?: string;
  buttons: DialogButton[];
  options: DialogOptions;
  /** Set on a prompt (showPrompt): one single-line text field. */
  input?: { placeholder?: string; defaultValue?: string };
}

export type DialogVariant = "primary" | "danger" | "secondary";

/** The id every root layout registers; always the bottom of the host stack. */
export const ROOT_HOST = "root";

interface DialogState {
  queue: DialogRequest[];
  /** Registered hosts, bottom → top. The last one draws the dialog. */
  hosts: string[];
}

export const dialogStore = createStore<DialogState>(() => ({ queue: [], hosts: [] }));

let nextId = 1;
/** Label for the implicit button of a message-only dialog (Alert's "OK"). */
let okLabel = () => "OK";

/** Wire the translated "OK" (the i18n module is not loadable under node --test). */
export function setDialogOkLabel(label: () => string): void {
  okLabel = label;
}

/** Alert.alert with no buttons shows one "OK" that just closes. */
export function normalizeButtons(buttons: DialogButton[] | undefined): DialogButton[] {
  const list = (buttons ?? []).filter(Boolean);
  return list.length > 0 ? list : [{ text: okLabel(), style: "default" }];
}

/** How a button is drawn: destructive → danger fill, cancel → outline, else primary. */
export function variantFor(button: DialogButton, buttons: DialogButton[]): DialogVariant {
  if (button.style === "destructive") return "danger";
  if (button.style === "cancel") return "secondary";
  // With several non-cancel actions, only the last one is the primary fill;
  // the others read as outlined alternatives (the OS put them side by side).
  const actions = buttons.filter((b) => b.style !== "cancel");
  return actions.length > 1 && actions[actions.length - 1] !== button ? "secondary" : "primary";
}

/**
 * Display order: the actions first (top, primary nearest the message), the
 * cancel last — the same stack as the app's PopupCard and Sheet footer
 * (primary above the outlined Cancel).
 */
export function orderButtons(buttons: DialogButton[]): DialogButton[] {
  const actions = buttons.filter((b) => b.style !== "cancel");
  const cancels = buttons.filter((b) => b.style === "cancel");
  return [...actions.slice().reverse(), ...cancels];
}

/**
 * What Android back / a backdrop tap does. A dialog with a cancel button
 * presses it (what the user means by "back"); a single-button notice is
 * acknowledged; otherwise only a `cancelable` dialog closes (calling
 * `onDismiss`) — like Alert.alert, a two-way choice is never dismissed by
 * accident.
 */
export function dismissTarget(req: DialogRequest): { button: DialogButton } | { dismiss: true } | null {
  const cancel = req.buttons.find((b) => b.style === "cancel");
  if (cancel) return { button: cancel };
  if (req.buttons.length === 1) return { button: req.buttons[0]! };
  if (req.options.cancelable) return { dismiss: true };
  return null;
}

/** Drop-in for `showDialog(title, message?, buttons?, options?)`. */
export function showDialog(
  title: string,
  message?: string,
  buttons?: DialogButton[],
  options?: DialogOptions,
): void {
  const req: DialogRequest = {
    id: nextId++,
    title,
    message: message || undefined,
    buttons: normalizeButtons(buttons),
    options: options ?? {},
  };
  dialogStore.setState((s) => ({ queue: [...s.queue, req] }));
}

/**
 * Drop-in for iOS-only `Alert.prompt(title, message, buttons)` — on both
 * platforms now. Each button's onPress gets the typed text.
 */
export function showPrompt(
  title: string,
  message: string | undefined,
  buttons: DialogButton[],
  input: { placeholder?: string; defaultValue?: string } = {},
): void {
  const req: DialogRequest = {
    id: nextId++,
    title,
    message: message || undefined,
    buttons: normalizeButtons(buttons),
    options: {},
    input,
  };
  dialogStore.setState((s) => ({ queue: [...s.queue, req] }));
}

/** Promise form: resolves true on confirm, false on cancel / dismiss. */
export function confirmDialog(input: {
  title: string;
  message?: string;
  confirmText: string;
  cancelText: string;
  destructive?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    showDialog(
      input.title,
      input.message,
      [
        { text: input.cancelText, style: "cancel", onPress: () => resolve(false) },
        {
          text: input.confirmText,
          style: input.destructive ? "destructive" : "default",
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/** The dialog on screen now (the queue's head), if any. */
export function currentDialog(state: DialogState = dialogStore.getState()): DialogRequest | null {
  return state.queue[0] ?? null;
}

/** The host that draws: the most recently registered one still on screen. */
export function topHost(state: DialogState = dialogStore.getState()): string | null {
  return state.hosts[state.hosts.length - 1] ?? null;
}

/**
 * Close dialog `id` and run the pressed button. The dialog leaves the queue
 * BEFORE the handler runs, so a handler that opens another dialog (an error
 * after a failed delete) queues it behind nothing.
 */
export function pressButton(id: number, button: DialogButton, value?: string): void {
  if (!dialogStore.getState().queue.some((r) => r.id === id)) return; // double tap
  dialogStore.setState((s) => ({ queue: s.queue.filter((r) => r.id !== id) }));
  if (value === undefined) button.onPress?.();
  else button.onPress?.(value);
}

/** Back button / backdrop. No-op when the dialog may not be dismissed. */
export function dismissDialog(id: number): void {
  const req = dialogStore.getState().queue.find((r) => r.id === id);
  if (!req) return;
  const target = dismissTarget(req);
  if (!target) return;
  if ("button" in target) {
    pressButton(id, target.button);
    return;
  }
  dialogStore.setState((s) => ({ queue: s.queue.filter((r) => r.id !== id) }));
  req.options.onDismiss?.();
}

/**
 * Android back inside a modal surface: when that surface is drawing a dialog,
 * back answers the dialog (see dismissDialog) and the surface must NOT close.
 * Returns true when the press was consumed.
 */
export function backForDialogHost(hostId: string): boolean {
  const state = dialogStore.getState();
  const req = currentDialog(state);
  if (!req || topHost(state) !== hostId) return false;
  dismissDialog(req.id);
  return true;
}

export function registerDialogHost(hostId: string): void {
  dialogStore.setState((s) => ({
    hosts: hostId === ROOT_HOST
      ? [ROOT_HOST, ...s.hosts.filter((h) => h !== ROOT_HOST)]
      : [...s.hosts.filter((h) => h !== hostId), hostId],
  }));
}

export function unregisterDialogHost(hostId: string): void {
  dialogStore.setState((s) => ({ hosts: s.hosts.filter((h) => h !== hostId) }));
}

/** Tests only. */
export function resetDialogsForTest(): void {
  dialogStore.setState({ queue: [], hosts: [] });
  nextId = 1;
}
