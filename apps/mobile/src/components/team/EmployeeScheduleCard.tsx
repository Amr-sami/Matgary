import { useEffect, useMemo, useState } from "react";
import { StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, notifications } from "@matgary/api-client";

import { api } from "@/api/client";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SkeletonText } from "@/components/ui/skeleton";
import { t } from "@/i18n";
import { colors, fonts, radius, spacing } from "@/theme/tokens";
import { RTL_TEXT } from "@/theme/rtl";

/**
 * The employee's weekly attendance schedule, on the employee page (owner
 * request 2026-12-15): every weekday is a work day with its own start/end
 * time, or a day off. One default time fills every day; changing a single
 * day (Thursday 10:00, say) stores only that day as an override (`dayTimes`,
 * migration 0090). The late-arrival sweep and the reports read the same row.
 */

const SCHEDULES_KEY = ["notification-center", "attendance-schedules"] as const;
// Egyptian week order: Saturday first. Values are JS weekdays (0 = Sun).
const WEEK: readonly number[] = [6, 0, 1, 2, 3, 4, 5];
const DOW_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const EGYPT_DEFAULT_WORKDAYS = 95; // Friday off
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

interface DayDraft {
  works: boolean;
  start: string;
  end: string;
}

const short = (v: string) => v.slice(0, 5);

/** "930" → "09:30", "1730" → "17:30"; anything else is left as typed. */
function normaliseTime(v: string): string {
  const digits = v.replace(/[^0-9]/g, "");
  if (v.includes(":")) {
    const [h = "", m = ""] = v.split(":");
    return `${h.padStart(2, "0").slice(-2)}:${m.padEnd(2, "0").slice(0, 2)}`;
  }
  if (digits.length === 3) return `0${digits[0]}:${digits.slice(1)}`;
  if (digits.length === 4) return `${digits.slice(0, 2)}:${digits.slice(2)}`;
  if (digits.length <= 2 && digits) return `${digits.padStart(2, "0")}:00`;
  return v;
}

function TimeBox({
  value,
  onChange,
  disabled,
  testID,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  testID?: string;
}) {
  const bad = !HHMM.test(value);
  return (
    <TextInput
      value={value}
      onChangeText={(v) => onChange(v.replace(/[^0-9:]/g, "").slice(0, 5))}
      onBlur={() => onChange(normaliseTime(value))}
      editable={!disabled}
      keyboardType="numbers-and-punctuation"
      maxLength={5}
      style={[styles.time, bad && styles.timeBad, disabled && styles.timeDisabled]}
      testID={testID}
      selectTextOnFocus
    />
  );
}

export function EmployeeScheduleCard({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const schedulesQ = useQuery({
    queryKey: SCHEDULES_KEY,
    queryFn: () => notifications.listSchedules(api),
    staleTime: 60_000,
  });
  const existing = useMemo(
    () => schedulesQ.data?.schedules.find((s) => s.userId === userId) ?? null,
    [schedulesQ.data, userId],
  );

  const [defStart, setDefStart] = useState("09:00");
  const [defEnd, setDefEnd] = useState("17:00");
  const [days, setDays] = useState<Record<number, DayDraft>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [seeded, setSeeded] = useState<string | null>(null);
  const [overnightOk, setOvernightOk] = useState(false);

  // Seed the draft from the stored row once it arrives (and after a save).
  useEffect(() => {
    if (!schedulesQ.isSuccess) return;
    const stamp = existing?.updatedAt ?? "none";
    if (seeded === stamp) return;
    const start = existing ? short(existing.shiftStart) : "09:00";
    const end = existing ? short(existing.shiftEnd) : "17:00";
    const mask = existing ? existing.workDays : EGYPT_DEFAULT_WORKDAYS;
    const next: Record<number, DayDraft> = {};
    for (const d of WEEK) {
      const o = existing?.dayTimes?.[String(d)];
      next[d] = { works: (mask & (1 << d)) !== 0, start: o?.start ?? start, end: o?.end ?? end };
    }
    setDefStart(start);
    setDefEnd(end);
    setDays(next);
    setSeeded(stamp);
  }, [schedulesQ.isSuccess, existing, seeded]);

  const setDay = (d: number, patch: Partial<DayDraft>) => {
    setMsg(null);
    setOvernightOk(false);
    setDays((prev) => ({ ...prev, [d]: { ...prev[d]!, ...patch } }));
  };

  /** Changing the default moves every day that still followed the old one. */
  const setDefault = (which: "start" | "end", v: string) => {
    setMsg(null);
    setOvernightOk(false);
    const old = which === "start" ? defStart : defEnd;
    (which === "start" ? setDefStart : setDefEnd)(v);
    setDays((prev) => {
      const next = { ...prev };
      for (const d of WEEK) if (next[d] && next[d]![which] === old) next[d] = { ...next[d]!, [which]: v };
      return next;
    });
  };

  const save = useMutation({
    mutationFn: async () => {
      const all = [defStart, defEnd, ...WEEK.flatMap((d) => [days[d]!.start, days[d]!.end])];
      if (all.some((v) => !HHMM.test(v))) throw new Error(t("mobile.team.schedule.badTime"));
      const reversed = [{ start: defStart, end: defEnd }, ...WEEK.filter((d) => days[d]!.works).map((d) => days[d]!)].find(
        (x) => x.end <= x.start,
      );
      if (reversed && !overnightOk) {
        setOvernightOk(true);
        throw new Error(t("mobile.team.schedule.endBeforeStart", { start: reversed.start, end: reversed.end }));
      }
      let workDays = 0;
      const dayTimes: Record<string, { start: string; end: string }> = {};
      for (const d of WEEK) {
        const day = days[d]!;
        if (!day.works) continue;
        workDays |= 1 << d;
        if (day.start !== defStart || day.end !== defEnd) dayTimes[String(d)] = { start: day.start, end: day.end };
      }
      await notifications.upsertSchedule(api, {
        userId,
        shiftStart: defStart,
        shiftEnd: defEnd,
        workDays,
        graceMinutes: existing?.graceMinutes ?? -1,
        enabled: true,
        dayTimes,
      });
    },
    onSuccess: async () => {
      setMsg({ ok: true, text: t("mobile.team.schedule.saved") });
      await qc.invalidateQueries({ queryKey: SCHEDULES_KEY });
    },
    onError: (e) =>
      setMsg({
        ok: false,
        text: e instanceof ApiError ? e.message : e instanceof Error ? e.message : t("mobile.team.schedule.saveFailed"),
      }),
  });

  const ready = schedulesQ.isSuccess && Object.keys(days).length === 7;

  return (
    <View testID="team-schedule" collapsable={false}>
      <Card title={t("mobile.team.schedule.title")}>
        {!ready ? (
          schedulesQ.isError ? (
            <Text style={styles.err}>{t("mobile.team.schedule.loadFailed")}</Text>
          ) : (
            <SkeletonText lines={3} />
          )
        ) : (
          <View style={styles.body}>
            <Text style={styles.hint}>{t("mobile.team.schedule.intro")}</Text>
            <View style={styles.defaultRow}>
              <Text style={styles.defaultLabel}>{t("mobile.team.schedule.everyDay")}</Text>
              <View style={styles.times}>
                <Text style={styles.dash}>{t("mobile.team.schedule.from")}</Text>
                <TimeBox value={defStart} onChange={(v) => setDefault("start", v)} testID="schedule-default-start" />
                <Text style={styles.dash}>{t("mobile.team.schedule.to")}</Text>
                <TimeBox value={defEnd} onChange={(v) => setDefault("end", v)} testID="schedule-default-end" />
              </View>
            </View>
            {WEEK.map((d) => {
              const day = days[d]!;
              return (
                <View key={d} style={styles.dayRow} testID={`schedule-day-${d}`}>
                  <Switch
                    value={day.works}
                    onValueChange={(v) => setDay(d, { works: v })}
                    trackColor={{ true: colors.accent, false: colors.switchTrackOff }}
                    testID={`schedule-day-${d}-works`}
                  />
                  <Text style={styles.dayName}>{t(`mobile.notifications.reports.days.${DOW_KEYS[d]}`)}</Text>
                  {day.works ? (
                    <View style={styles.times}>
                      <Text style={styles.dash}>{t("mobile.team.schedule.from")}</Text>
                      <TimeBox value={day.start} onChange={(v) => setDay(d, { start: v })} testID={`schedule-day-${d}-start`} />
                      <Text style={styles.dash}>{t("mobile.team.schedule.to")}</Text>
                      <TimeBox value={day.end} onChange={(v) => setDay(d, { end: v })} testID={`schedule-day-${d}-end`} />
                    </View>
                  ) : (
                    <Text style={styles.off}>{t("mobile.team.schedule.dayOff")}</Text>
                  )}
                </View>
              );
            })}
            {msg ? <Text style={msg.ok ? styles.ok : styles.err}>{msg.text}</Text> : null}
            <Button
              label={t("app.common.save")}
              onPress={() => save.mutate()}
              loading={save.isPending}
              testID="schedule-save"
            />
          </View>
        )}
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.sm },
  hint: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary },
  defaultRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: radius.md,
    backgroundColor: colors.accentLight,
  },
  defaultLabel: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 14, color: colors.text },
  dayRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  dayName: { ...RTL_TEXT, flex: 1, fontFamily: fonts.semibold, fontSize: 14, color: colors.text },
  // Reading order: "from" first — on the right in Arabic. A forced LTR row
  // put the start on the left, and an owner typing 13 → 23 right-to-left
  // saved a 23:00 start (field report 2026-12-19: a "late" alert at 23:05).
  times: { flexDirection: "row", alignItems: "center", gap: 4 },
  dash: { color: colors.textSecondary, fontFamily: fonts.regular },
  time: {
    width: 58,
    height: 40,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    textAlign: "center",
    fontFamily: fonts.semibold,
    fontSize: 15,
    color: colors.text,
    backgroundColor: colors.bg,
  },
  timeBad: { borderColor: colors.danger },
  timeDisabled: { opacity: 0.5 },
  off: { fontFamily: fonts.semibold, fontSize: 13, color: colors.textSecondary },
  ok: { ...RTL_TEXT, fontFamily: fonts.semibold, fontSize: 13, color: colors.successStrong },
  err: { ...RTL_TEXT, fontFamily: fonts.semibold, fontSize: 13, color: colors.danger },
});
