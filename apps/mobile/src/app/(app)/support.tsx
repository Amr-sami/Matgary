import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation } from "@tanstack/react-query";
import { ApiError } from "@matgary/api-client";
import { CheckCircleIcon as CheckCircle } from "phosphor-react-native/src/icons/CheckCircle";

import { api } from "@/api/client";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Field } from "@/components/ui/Field";
import { SettingsHeader } from "@/components/ui/SettingsHeader";
import { useGoBack } from "@/lib/nav";
import { useSession } from "@/stores/session";
import { colors, fonts, spacing } from "@/theme/tokens";
import { RTL_TEXT } from "@/theme/rtl";
import { t } from "@/i18n";
import { textError } from "@/lib/text-rules";
import { useSingleFlight } from "@/hooks/useSingleFlight";

/**
 * Contact support, inside the app. Subject + message go to
 * POST /api/support/contact, which emails the support inbox with the store
 * and sender details and Reply-To = the sender — support answers by email
 * and the reply lands in the owner's own mailbox.
 *
 * Works on an inactive (read-only) store too; that's when it's needed most.
 * Plain support channel (App Store 1.5 / 3.1.1 friendly): no prices, plans
 * or payment links anywhere on this screen.
 */
const MIN_SUBJECT = 2;
const MIN_MESSAGE = 5;

export default function SupportScreen() {
  const insets = useSafeAreaInsets();
  const goBack = useGoBack("/more");
  const email = useSession((s) => s.me?.user.email ?? "");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const once = useSingleFlight();
  const send = useMutation({
    mutationFn: () =>
      api.request<{ ok: true }>("/api/support/contact", {
        method: "POST",
        body: { subject: subject.trim(), message: message.trim() },
      }),
    onSuccess: () => {
      setError(null);
      setSent(true);
    },
    onError: (e) =>
      setError(
        e instanceof ApiError && e.kind === "rateLimited"
          ? t("mobile.support.errors.tooMany")
          : t("mobile.support.errors.generic"),
      ),
  });

  const canSend = subject.trim().length >= MIN_SUBJECT && message.trim().length >= MIN_MESSAGE && !send.isPending;

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <SettingsHeader
          parentLabel={t("app.shell.more")}
          title={t("mobile.support.title")}
          subtitle={t("mobile.support.subtitle")}
          onBack={goBack}
          fallback="/more"
          testID="support-header"
        />

        {sent ? (
          <Card style={styles.card}>
            <View style={styles.sent} accessibilityLiveRegion="polite" testID="support-sent">
              <CheckCircle size={44} color={colors.successStrong} weight="fill" />
              <Text style={styles.sentTitle}>{t("mobile.support.sentTitle")}</Text>
              <Text style={styles.sentBody}>{t("mobile.support.sentBody", { email })}</Text>
            </View>
            <Button label={t("mobile.support.done")} onPress={goBack} testID="support-done" />
          </Card>
        ) : (
          <Card style={styles.card}>
            <Field
              label={t("mobile.support.subjectLabel")}
              placeholder={t("mobile.support.subjectPlaceholder")}
              value={subject}
              onChangeText={setSubject}
              maxLength={150}
              returnKeyType="next"
              error={subject.trim() ? textError(subject, { min: MIN_SUBJECT, max: 150 }, t) : null}
              testID="support-subject"
            />
            <Field
              label={t("mobile.support.messageLabel")}
              placeholder={t("mobile.support.messagePlaceholder")}
              value={message}
              onChangeText={setMessage}
              multiline
              maxLength={5000}
              error={message.trim() ? textError(message, { min: MIN_MESSAGE, max: 5000 }, t) : null}
              testID="support-message"
            />
            <Text style={styles.hint}>{t("mobile.support.replyHint", { email })}</Text>
            {error ? (
              <Text style={styles.error} accessibilityLiveRegion="polite">
                {error}
              </Text>
            ) : null}
            <Button
              label={t("mobile.support.send")}
              onPress={() => void once(() => send.mutateAsync())}
              loading={send.isPending}
              disabled={!canSend}
              testID="support-send"
            />
          </Card>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: spacing.lg, gap: spacing.lg },
  card: { gap: spacing.md },
  hint: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 13, lineHeight: 20, color: colors.textSecondary },
  error: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 13, color: colors.danger },
  sent: { alignItems: "center", gap: spacing.sm, paddingVertical: spacing.lg },
  sentTitle: { fontFamily: fonts.bold, fontSize: 20, color: colors.text, textAlign: "center" },
  sentBody: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 24, color: colors.textSecondary, textAlign: "center" },
});
