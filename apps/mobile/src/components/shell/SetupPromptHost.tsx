import { AppPopup } from "@/components/ui/AppPopup";
import { t } from "@/i18n";
import { useSetupPrompt } from "@/lib/setupPrompt";

/** Draws the active first-time setup prompt (lib/setupPrompt) in the app's popup style. */
export function SetupPromptHost() {
  const active = useSetupPrompt((s) => s.active);
  const answer = useSetupPrompt((s) => s.answer);
  if (!active) return null;
  return (
    <AppPopup
      visible
      testID="setup-prompt"
      title={active.title}
      body={active.body}
      primary={active.setup}
      onPrimary={() => answer("setup")}
      secondary={t("mobile.setupPrompt.later")}
      onSecondary={() => answer("later")}
      onRequestClose={() => answer("later")}
    />
  );
}
