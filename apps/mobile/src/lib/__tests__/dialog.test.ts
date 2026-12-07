/**
 * Run:  npx tsx --test apps/mobile/src/lib/__tests__/dialog.test.ts
 *
 * Field report 2026-12: the purchase-order "receive" confirm (and every other
 * confirm in the app) drew Android's native system dialog. lib/dialog.ts is
 * the app's own replacement; these pin its Alert.alert semantics (button
 * order, cancel/destructive, back/backdrop), the host stack that decides which
 * modal window draws it, and that no screen calls the OS alert any more.
 */
/// <reference types="node" />
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// prettier-ignore
// @ts-ignore TS5097 — explicit .ts extension required by `node --test`
import { ROOT_HOST, backForDialogHost, confirmDialog, currentDialog, dialogStore, dismissDialog, orderButtons, pressButton, registerDialogHost, resetDialogsForTest, showDialog, showPrompt, topHost, unregisterDialogHost, variantFor } from "../dialog.ts";

beforeEach(() => resetDialogsForTest());

test("a message-only dialog gets one OK button that just closes it", () => {
  showDialog("Saved");
  const req = currentDialog()!;
  assert.equal(req.title, "Saved");
  assert.equal(req.buttons.length, 1);
  assert.equal(req.buttons[0]!.text, "OK");
  pressButton(req.id, req.buttons[0]!);
  assert.equal(currentDialog(), null);
});

test("cancel/destructive keep their meaning: order, variants, handlers", () => {
  const calls: string[] = [];
  const buttons = [
    { text: "Cancel", style: "cancel" as const, onPress: () => calls.push("cancel") },
    { text: "Delete", style: "destructive" as const, onPress: () => calls.push("delete") },
  ];
  showDialog("Delete?", "Gone for good", buttons);
  const req = currentDialog()!;
  // Action on top, cancel at the bottom (the app's Sheet/PopupCard stack).
  assert.deepEqual(orderButtons(req.buttons).map((b: { text?: string }) => b.text), ["Delete", "Cancel"]);
  assert.equal(variantFor(req.buttons[1]!, req.buttons), "danger");
  assert.equal(variantFor(req.buttons[0]!, req.buttons), "secondary");
  assert.equal(variantFor({ text: "Receive", style: "default" }, [buttons[0]!, { text: "Receive" }]), "primary");
  pressButton(req.id, req.buttons[1]!);
  pressButton(req.id, req.buttons[1]!); // a double tap runs it once
  assert.deepEqual(calls, ["delete"]);
  assert.equal(currentDialog(), null);
});

test("back / backdrop: presses cancel, acknowledges a notice, never dismisses a bare two-way choice", () => {
  const calls: string[] = [];
  showDialog("A", undefined, [{ text: "Cancel", style: "cancel", onPress: () => calls.push("cancel") }, { text: "Go" }]);
  dismissDialog(currentDialog()!.id);
  assert.deepEqual(calls, ["cancel"]);

  showDialog("B", undefined, [{ text: "One" }, { text: "Two" }]);
  const b = currentDialog()!;
  dismissDialog(b.id);
  assert.equal(currentDialog()?.id, b.id, "not dismissable without cancel/cancelable");
  pressButton(b.id, b.buttons[0]!);

  showDialog("C", undefined, [{ text: "One" }, { text: "Two" }], { cancelable: true, onDismiss: () => calls.push("dismiss") });
  dismissDialog(currentDialog()!.id);
  assert.deepEqual(calls, ["cancel", "dismiss"]);
});

test("dialogs queue: a handler that raises another dialog shows it next", () => {
  showDialog("First", undefined, [{ text: "OK", onPress: () => showDialog("Second") }]);
  showDialog("Third");
  const first = currentDialog()!;
  pressButton(first.id, first.buttons[0]!);
  assert.equal(currentDialog()!.title, "Third");
  const third = currentDialog()!;
  pressButton(third.id, third.buttons[0]!);
  assert.equal(currentDialog()!.title, "Second");
});

test("confirmDialog resolves true/false", async () => {
  const yes = confirmDialog({ title: "Receive?", confirmText: "Receive", cancelText: "Cancel" });
  let req = currentDialog()!;
  pressButton(req.id, req.buttons.find((b: { style?: string }) => b.style !== "cancel")!);
  assert.equal(await yes, true);
  const no = confirmDialog({ title: "Delete?", confirmText: "Delete", cancelText: "Cancel", destructive: true });
  req = currentDialog()!;
  assert.equal(req.buttons[1]!.style, "destructive");
  dismissDialog(req.id);
  assert.equal(await no, false);
});

test("showPrompt hands the typed text to the pressed button", () => {
  let got: string | undefined;
  showPrompt("Reason", undefined, [{ text: "Cancel", style: "cancel" }, { text: "Void", style: "destructive", onPress: (v?: string) => (got = v) }], { placeholder: "why" });
  const req = currentDialog()!;
  assert.equal(req.input?.placeholder, "why");
  pressButton(req.id, req.buttons[1]!, "damaged");
  assert.equal(got, "damaged");
});

test("the top-most open modal surface draws the dialog; back in a sheet answers the dialog first", () => {
  registerDialogHost(ROOT_HOST);
  assert.equal(topHost(), ROOT_HOST);
  registerDialogHost("sheet:po");
  assert.equal(topHost(), "sheet:po");
  // A root host mounted later still sits at the bottom.
  registerDialogHost(ROOT_HOST);
  assert.deepEqual(dialogStore.getState().hosts, [ROOT_HOST, "sheet:po"]);

  assert.equal(backForDialogHost("sheet:po"), false, "no dialog: the sheet handles back");
  showDialog("Receive?", undefined, [{ text: "Cancel", style: "cancel" }, { text: "Receive" }]);
  assert.equal(backForDialogHost(ROOT_HOST), false, "not drawn by the root while a sheet is open");
  assert.equal(backForDialogHost("sheet:po"), true);
  assert.equal(currentDialog(), null);

  // The sheet closes with a dialog up: it falls back to the root host.
  showDialog("Later");
  unregisterDialogHost("sheet:po");
  assert.equal(topHost(), ROOT_HOST);
  assert.equal(currentDialog()!.title, "Later");
});

test("no screen calls the OS dialog any more", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const srcDir = resolve(here, "../..");
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        if (name !== "__tests__") walk(p);
      } else if (/\.(ts|tsx)$/.test(name) && !p.endsWith(join("lib", "dialog.ts"))) {
        const code = readFileSync(p, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\/\/.*$/gm, "");
        if (/\bAlert\.(alert|prompt)\b/.test(code)) offenders.push(p.slice(srcDir.length + 1));
      }
    }
  };
  walk(srcDir);
  assert.deepEqual(offenders, []);
});
