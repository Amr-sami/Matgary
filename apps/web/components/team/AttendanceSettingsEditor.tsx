"use client";

import { useEffect, useRef, useState } from "react";
import {
  Save,
  MapPin,
  Plus,
  Trash2,
  Clock,
  Check,
  Settings as SettingsIcon,
} from "@/lib/icons";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { cn } from "@/lib/utils";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { NumberInput } from "@/components/ui/NumberInput";
import { numberToField, parseNumberField } from "@/lib/forms/number-field";
import { validationText, type ValidationIssue } from "@/lib/forms/messages";
import { apiErrorMessage } from "@/lib/forms/api-error";
import { useSubmitLock } from "@/lib/forms/submit-lock";
import {
  GEOFENCE_RADIUS_SPEC,
  GRACE_MINUTES_SPEC,
  LOCATION_NAME_MAX,
  MAP_URL_MAX,
  OT_MULTIPLIER_SPEC,
  WORK_HOURS_SPEC,
  attendanceSettingsIssues,
  type Issues,
} from "@/components/team/form-rules";

type Toast = { type: "success" | "error"; message: string };

interface AttendanceSettings {
  workHoursPerDay: number;
  weekendDays: number[];
  overtimeMultiplier: number;
  graceMinutesLate: number;
}

interface StoreLocation {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  geofenceRadiusM: number;
}

const WEEKDAY_KEYS: { iso: number; key: "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat" }[] = [
  { iso: 7, key: "sun" },
  { iso: 1, key: "mon" },
  { iso: 2, key: "tue" },
  { iso: 3, key: "wed" },
  { iso: 4, key: "thu" },
  { iso: 5, key: "fri" },
  { iso: 6, key: "sat" },
];

interface Props {
  onToast: (t: Toast) => void;
}

export function AttendanceSettingsEditor({ onToast }: Props) {
  const dict = useDictionary();
  const t = dict.app.team.attendanceSettings;
  const locale = useLocale();
  const issueText = (i: ValidationIssue | undefined) => (i ? validationText(i, dict, locale) : undefined);
  const settingsLock = useSubmitLock();
  const locationLock = useSubmitLock();
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [savingLocation, setSavingLocation] = useState(false);

  const [settings, setSettings] = useState<AttendanceSettings>({
    workHoursPerDay: 8,
    weekendDays: [5, 6],
    overtimeMultiplier: 1,
    graceMinutesLate: 0,
  });
  const [locations, setLocations] = useState<StoreLocation[]>([]);
  // Typed text for the numeric settings (parsed on save — a blank field used
  // to become 0 / 1 silently).
  const [workHoursText, setWorkHoursText] = useState("8");
  const [overtimeText, setOvertimeText] = useState("1");
  const [graceText, setGraceText] = useState("0");
  const [settingsIssues, setSettingsIssues] = useState<Issues<"workHours" | "overtime" | "grace">>({});
  const [radiusTried, setRadiusTried] = useState(false);

  // Add-location form
  const [locName, setLocName] = useState("");
  /** Free-form input — accepts a Google Maps URL or "lat, lng" pair. */
  const [locInput, setLocInput] = useState("");
  const [locRadius, setLocRadius] = useState("50");
  const [resolvingShort, setResolvingShort] = useState(false);
  const parsedCoords = parseGoogleMapsLocation(locInput);

  // Short-link auto-resolver: when the user pastes a maps.app.goo.gl link,
  // hit our server endpoint to follow the redirect and replace the field
  // with the resolved long URL (which the client parser then handles).
  const triedShortLinks = useRef<Set<string>>(new Set());
  useEffect(() => {
    const trimmed = locInput.trim();
    if (!isShortMapsLink(trimmed)) return;
    if (parsedCoords) return; // already parseable, nothing to do
    if (triedShortLinks.current.has(trimmed)) return;
    triedShortLinks.current.add(trimmed);

    let cancelled = false;
    (async () => {
      setResolvingShort(true);
      try {
        const res = await fetch("/api/attendance/locations/resolve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: trimmed }),
        });
        const json = await res.json();
        if (cancelled) return;
        if (res.ok && json.resolvedUrl && json.resolvedUrl !== trimmed) {
          setLocInput(json.resolvedUrl);
        } else if (!res.ok) {
          onToast({
            type: "error",
            message: apiErrorMessage(json, t.toast.shortLinkFailed),
          });
        }
      } catch {
        if (!cancelled) {
          onToast({
            type: "error",
            message: t.toast.shortLinkNetwork,
          });
        }
      } finally {
        if (!cancelled) setResolvingShort(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locInput]);

  const refresh = async () => {
    setLoading(true);
    try {
      const [sRes, lRes] = await Promise.all([
        fetch("/api/attendance/settings", { cache: "no-store" }),
        fetch("/api/attendance/locations", { cache: "no-store" }),
      ]);
      if (!sRes.ok) throw new Error(t.toast.loadSettingsFailed);
      if (!lRes.ok) throw new Error(t.toast.loadLocationsFailed);
      const sJson = await sRes.json();
      const lJson = await lRes.json();
      setSettings(sJson.settings);
      setWorkHoursText(numberToField(sJson.settings?.workHoursPerDay));
      setOvertimeText(numberToField(sJson.settings?.overtimeMultiplier));
      setGraceText(numberToField(sJson.settings?.graceMinutesLate));
      setLocations(lJson.locations);
    } catch (e) {
      onToast({
        type: "error",
        message: e instanceof Error ? e.message : t.toast.loadFailed,
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleWeekend = (iso: number) => {
    setSettings((s) => ({
      ...s,
      weekendDays: s.weekendDays.includes(iso)
        ? s.weekendDays.filter((d) => d !== iso)
        : [...s.weekendDays, iso].sort((a, b) => a - b),
    }));
  };

  const saveSettings = () => settingsLock.run(doSaveSettings);
  const doSaveSettings = async () => {
    const checked = attendanceSettingsIssues({ workHours: workHoursText, overtime: overtimeText, grace: graceText });
    setSettingsIssues(checked.issues);
    if (!checked.values) {
      onToast({ type: "error", message: dict.common.forms.fixErrors });
      return;
    }
    setSavingSettings(true);
    try {
      const res = await fetch("/api/attendance/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...settings, ...checked.values }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast({ type: "error", message: apiErrorMessage(json, t.toast.saveFailed) });
        return;
      }
      onToast({ type: "success", message: t.toast.saveSuccess });
    } finally {
      setSavingSettings(false);
    }
  };

  const useMyLocation = () => {
    if (!navigator.geolocation) {
      onToast({
        type: "error",
        message: t.toast.geoUnsupported,
      });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocInput(
          `${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`,
        );
      },
      () => {
        onToast({
          type: "error",
          message: t.toast.geoDenied,
        });
      },
    );
  };

  const addLocation = () => locationLock.run(doAddLocation);
  const doAddLocation = async () => {
    setRadiusTried(true);
    const radius = parseNumberField(locRadius, GEOFENCE_RADIUS_SPEC);
    if (!radius.ok) return;
    if (!locName.trim()) {
      onToast({ type: "error", message: t.toast.nameRequired });
      return;
    }
    if (!parsedCoords) {
      onToast({
        type: "error",
        message: t.toast.coordsRequired,
      });
      return;
    }
    setSavingLocation(true);
    try {
      const res = await fetch("/api/attendance/locations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: locName.trim(),
          latitude: parsedCoords.latitude,
          longitude: parsedCoords.longitude,
          geofenceRadiusM: radius.value,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast({ type: "error", message: apiErrorMessage(json, t.toast.addFailed) });
        return;
      }
      setLocations((prev) => [json.location, ...prev]);
      setLocName("");
      setLocInput("");
      setLocRadius("50");
      setRadiusTried(false);
      onToast({ type: "success", message: t.toast.addSuccess });
    } finally {
      setSavingLocation(false);
    }
  };

  const deleteLocation = async (id: string) => {
    const res = await fetch(`/api/attendance/locations/${id}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      onToast({ type: "error", message: t.toast.deleteFailed });
      return;
    }
    setLocations((prev) => prev.filter((l) => l.id !== id));
  };

  if (loading) {
    return (
      <div className="bg-white rounded-xl border border-border p-8 text-center text-text-secondary">
        {t.loading}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Work hours / weekend / overtime */}
      <section className="bg-white rounded-xl border border-border p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Clock className="w-5 h-5 text-accent" />
          <h3 className="font-bold text-base">{t.workHoursSection}</h3>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <NumberInput
            label={t.fields.workHoursPerDay}
            spec={WORK_HOURS_SPEC}
            value={workHoursText}
            onValueChange={setWorkHoursText}
            error={issueText(settingsIssues.workHours)}
          />
          <NumberInput
            label={t.fields.overtimeMultiplier}
            spec={OT_MULTIPLIER_SPEC}
            value={overtimeText}
            onValueChange={setOvertimeText}
            error={issueText(settingsIssues.overtime)}
          />
          <NumberInput
            label={t.fields.graceMinutesLate}
            spec={GRACE_MINUTES_SPEC}
            value={graceText}
            onValueChange={setGraceText}
            error={issueText(settingsIssues.grace)}
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-text-secondary mb-2">
            {t.weekend.label}
          </label>
          <div className="flex flex-wrap gap-1.5">
            {WEEKDAY_KEYS.map((d) => {
              const active = settings.weekendDays.includes(d.iso);
              return (
                <button
                  key={d.iso}
                  type="button"
                  onClick={() => toggleWeekend(d.iso)}
                  className={cn(
                    "px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors whitespace-nowrap shrink-0 min-h-11 lg:min-h-0",
                    active
                      ? "bg-accent text-white border-accent"
                      : "bg-white text-text-secondary border-border hover:border-accent/40",
                  )}
                >
                  {t.weekend.days[d.key]}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex justify-end pt-1">
          <Button
            onClick={saveSettings}
            loading={savingSettings || settingsLock.pending}
            disabled={savingSettings || settingsLock.pending}
            className="flex items-center gap-2"
          >
            <Save className="w-4 h-4" />
            {t.saveSettings}
          </Button>
        </div>
      </section>

      {/* Store locations */}
      <section className="bg-white rounded-xl border border-border p-5 space-y-4">
        <div className="flex items-center gap-2">
          <MapPin className="w-5 h-5 text-accent" />
          <h3 className="font-bold text-base">{t.locations.title}</h3>
        </div>
        <p className="text-xs text-text-secondary leading-relaxed">
          {t.locations.intro}
        </p>

        {locations.length > 0 && (
          <ul className="space-y-2">
            {locations.map((l) => (
              <li
                key={l.id}
                className="flex items-center justify-between gap-3 p-3 rounded-lg border border-border bg-bg-main/30"
              >
                <div className="min-w-0">
                  <p className="font-medium text-sm text-text-primary truncate" dir="auto">
                    {l.name}
                  </p>
                  <p
                    dir="ltr"
                    className="text-[11px] text-text-secondary mt-0.5 font-mono"
                  >
                    {l.latitude.toFixed(6)}, {l.longitude.toFixed(6)} ·{" "}
                    {l.geofenceRadiusM}m
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => deleteLocation(l.id)}
                  className="shrink-0 p-2 rounded-lg text-text-secondary hover:text-danger hover:bg-danger-light"
                  aria-label={t.locations.deleteAria}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* Add new location */}
        <div className="rounded-lg border border-border p-3 space-y-3">
          <p className="text-sm font-medium flex items-center gap-1.5">
            <Plus className="w-4 h-4 text-accent" />
            {t.locations.addHeading}
          </p>
          <Input
            label={t.locations.nameLabel}
            value={locName}
            maxLength={LOCATION_NAME_MAX}
            onChange={(e) => setLocName(e.target.value)}
            placeholder={t.locations.namePlaceholder}
          />

          <div>
            <label className="block text-sm font-medium text-text-secondary mb-1.5">
              {t.locations.linkLabel}
            </label>
            <input
              type="text"
              value={locInput}
              maxLength={MAP_URL_MAX}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setLocInput(e.target.value)}
              dir="ltr"
              placeholder={t.locations.linkPlaceholder}
              className="w-full px-3 py-2.5 rounded-lg border border-border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-accent placeholder:text-text-secondary/60"
            />
            <p className="text-[11px] text-text-secondary mt-1.5 leading-relaxed">
              {t.locations.linkHelp}
            </p>

            {locInput.trim() &&
              (parsedCoords ? (
                <div
                  className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-success/10 text-success text-xs font-medium whitespace-nowrap"
                  dir="ltr"
                >
                  <Check className="w-3.5 h-3.5" weight="bold" />
                  <span>
                    {parsedCoords.latitude.toFixed(6)},{" "}
                    {parsedCoords.longitude.toFixed(6)}
                  </span>
                </div>
              ) : resolvingShort ? (
                <p className="text-xs text-text-secondary mt-2">
                  {t.locations.resolvingShort}
                </p>
              ) : (
                <p className="text-xs text-danger mt-2">
                  {t.locations.parseFailed}
                </p>
              ))}
          </div>

          <NumberInput
            label={t.locations.radiusLabel}
            spec={GEOFENCE_RADIUS_SPEC}
            value={locRadius}
            onValueChange={setLocRadius}
            showError={radiusTried}
          />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              variant="secondary"
              onClick={useMyLocation}
              className="flex items-center gap-1.5"
            >
              <MapPin className="w-4 h-4" />
              {t.locations.useMyLocation}
            </Button>
            <Button
              onClick={addLocation}
              loading={savingLocation || locationLock.pending}
              disabled={savingLocation || locationLock.pending}
              className="flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              {t.locations.addButton}
            </Button>
          </div>
        </div>
      </section>

      <div className="bg-bg-card/60 border border-border rounded-xl p-4 flex items-start gap-2">
        <SettingsIcon className="w-4 h-4 text-text-secondary shrink-0 mt-0.5" />
        <p className="text-xs text-text-secondary leading-relaxed">
          {t.footnote}
        </p>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Google Maps location parser
//
// Accepts the formats a user actually copies:
//   • "30.044420, 31.235712"  (right-click → copy coordinates)
//   • https://www.google.com/maps/place/.../@30.044420,31.235712,17z/...
//   • https://www.google.com/maps?q=30.044420,31.235712
//   • https://www.google.com/maps?q=loc:30.044420,31.235712
//   • https://maps.google.com/?ll=30.044420,31.235712
//   • https://www.google.com/maps/@30.044420,31.235712,17z
//
// Short links (maps.app.goo.gl/xyz) require a network redirect and are not
// resolved here — the user is told to use the long URL or paste coordinates.
// ─────────────────────────────────────────────────────────────────────────────
/** Recognize Google Maps short-link hosts that need server-side redirect-follow. */
function isShortMapsLink(s: string): boolean {
  return /^https?:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps)\//i.test(s);
}

function parseGoogleMapsLocation(
  input: string,
): { latitude: number; longitude: number } | null {
  const s = input.trim();
  if (!s) return null;

  const NUM = "(-?\\d+(?:\\.\\d+)?)";
  // Try, in order: @lat,lng — q=lat,lng — q=loc:lat,lng — ll=lat,lng — bare lat,lng
  const patterns = [
    new RegExp(`@${NUM},${NUM}`),
    new RegExp(`[?&]q=(?:loc:)?${NUM},${NUM}`),
    new RegExp(`[?&]ll=${NUM},${NUM}`),
    new RegExp(`^${NUM}\\s*,\\s*${NUM}$`),
  ];

  for (const re of patterns) {
    const m = s.match(re);
    if (m) {
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      if (
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        lat >= -90 &&
        lat <= 90 &&
        lng >= -180 &&
        lng <= 180
      ) {
        return { latitude: lat, longitude: lng };
      }
    }
  }
  return null;
}
