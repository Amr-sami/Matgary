"use client";

// Signed-in devices card for /account/security — the web twin of the devices
// card in apps/mobile/src/app/(app)/settings/security.tsx (doc 06 §7.6).
//
// GET /api/v1/auth/devices lists the caller's live refresh-token rows (phones
// signed in to this account); DELETE ?id= revokes one. Both scope by the
// caller's own user id, so every member — not just the owner — may manage
// their own devices. A cookie (web) session has no device row, so on the web
// `current` is normally false for every row; the badge still renders when it
// is set.
//
// A row's id rotates every time that device refreshes (≤15 min), so the id on
// screen can already be dead when the user clicks. Like mobile, revoke re-lists
// first, aims at the LIVE row of the same install, then re-lists to confirm it
// is gone, following a successor that rotated in mid-flight.

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Skeleton } from "@/components/ui/Skeleton";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatDateTime } from "@/lib/i18n/format";
import { Globe, Phone } from "@/lib/icons";

interface Device {
  id: string;
  deviceName: string | null;
  platform: string | null;
  appVersion: string | null;
  installId: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  current: boolean;
}

const REVOKE_ATTEMPTS = 3;

/** The route serialises timestamptz via raw SQL ("2026-09-18 02:34:20.571236+00").
 *  Safari's Date parser rejects that shape, so normalise to strict ISO first. */
function pgToIso(ts: string | null | undefined): string | null {
  if (!ts) return null;
  return String(ts)
    .replace(" ", "T")
    .replace(/(\.\d{3})\d+/, "$1")
    .replace(/([+-]\d{2})$/, "$1:00");
}

function sameDevice(a: Device, b: Device): boolean {
  if (a.installId && b.installId) return a.installId === b.installId;
  return a.createdAt === b.createdAt && a.deviceName === b.deviceName && a.platform === b.platform;
}

async function listDevices(): Promise<Device[]> {
  const res = await fetch("/api/v1/auth/devices", { cache: "no-store" });
  if (!res.ok) throw new Error(String(res.status));
  return ((await res.json()) as { devices: Device[] }).devices;
}

export function SignedInDevices() {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.securityDevices;

  const [devices, setDevices] = useState<Device[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<Device | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const applyList = useCallback((list: Device[]) => {
    setDevices(list);
    setLoadFailed(false);
    setLoading(false);
  }, []);
  const failList = useCallback(() => {
    setLoadFailed(true);
    setLoading(false);
  }, []);
  const load = useCallback(() => {
    listDevices().then(applyList, failList);
  }, [applyList, failList]);

  useEffect(() => {
    listDevices().then(applyList, failList);
  }, [applyList, failList]);

  const platformLabel = (p: string | null): string =>
    p === "ios" ? t.platformIos : p === "android" ? t.platformAndroid : p === "web" ? t.platformWeb : "";
  const title = (d: Device): string =>
    d.deviceName?.trim() || platformLabel(d.platform) || t.unknownDevice;
  const countLabel = (n: number): string =>
    n === 1
      ? t.count_one
      : n === 2
        ? t.count_two
        : n >= 3 && n <= 10
          ? t.count_few.replace("{n}", String(n))
          : t.count_other.replace("{n}", String(n));

  const revoke = async (picked: Device) => {
    setRevokingId(picked.id);
    setNotice(null);
    setError(null);
    try {
      let list = await listDevices();
      for (let attempt = 0; attempt < REVOKE_ATTEMPTS; attempt++) {
        const live =
          list.find((x) => x.id === picked.id) ?? list.find((x) => !x.current && sameDevice(x, picked));
        if (!live) {
          setDevices(list);
          setNotice(t.revoked);
          return;
        }
        const res = await fetch(`/api/v1/auth/devices?id=${encodeURIComponent(live.id)}`, {
          method: "DELETE",
        });
        // 409 DEVICE_ROTATED → the row moved under us; re-list and chase it.
        if (!res.ok && res.status !== 409) throw new Error(String(res.status));
        list = await listDevices();
      }
      throw new Error("DEVICE_STILL_LIVE");
    } catch {
      setError(t.revokeFailed);
      load();
    } finally {
      setRevokingId(null);
    }
  };

  const list = devices ?? [];

  return (
    <div className="bg-white rounded-2xl border border-border p-6 space-y-3" data-testid="signed-in-devices">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{t.title}</p>
        {list.length > 0 && (
          <span className="text-xs px-2 py-0.5 rounded-full bg-bg-main text-text-secondary">
            {countLabel(list.length)}
          </span>
        )}
      </div>
      <p className="text-xs text-text-secondary">{t.intro}</p>

      {notice && <p className="text-xs text-success">{notice}</p>}
      {error && <p className="text-xs text-danger">{error}</p>}

      {loading && !devices ? (
        <div className="space-y-3 pt-1">
          {[0, 1].map((i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton className="w-5 h-5 rounded" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-3 w-1/3" />
              </div>
            </div>
          ))}
        </div>
      ) : loadFailed ? (
        <div className="space-y-2">
          <p className="text-xs text-danger">{t.loadFailed}</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setLoading(true);
              setLoadFailed(false);
              load();
            }}
          >
            {t.retry}
          </Button>
        </div>
      ) : list.length === 0 ? (
        <p className="text-sm text-text-secondary py-2">{t.empty}</p>
      ) : (
        <ul className="divide-y divide-border">
          {list.map((d) => {
            const Icon = d.platform === "web" ? Globe : Phone;
            const platform = platformLabel(d.platform);
            const meta = [platform, d.appVersion ? `v${d.appVersion}` : ""].filter(Boolean).join(" · ");
            const seenIso = pgToIso(d.lastUsedAt);
            const seen = seenIso
              ? t.lastSeen.replace("{date}", formatDateTime(seenIso, locale))
              : t.signedIn.replace("{date}", formatDateTime(pgToIso(d.createdAt) ?? "", locale));
            return (
              <li key={d.id} className="flex items-center gap-3 py-3">
                <Icon className="w-5 h-5 text-text-secondary shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <p dir="auto" className="text-sm font-medium text-text-primary truncate">
                      {title(d)}
                    </p>
                    {d.current && (
                      <span className="shrink-0 text-[11px] px-2 py-0.5 rounded-full bg-accent-light text-accent font-medium">
                        {t.thisDevice}
                      </span>
                    )}
                  </div>
                  {meta && meta !== title(d) && (
                    <p className="text-xs text-text-secondary truncate" dir="auto">
                      {meta}
                    </p>
                  )}
                  <p className="text-xs text-text-secondary truncate">{seen}</p>
                </div>
                {!d.current && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-danger shrink-0"
                    onClick={() => setPending(d)}
                    loading={revokingId === d.id}
                    disabled={revokingId !== null}
                  >
                    {t.revoke}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        isOpen={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={() => {
          if (pending) void revoke(pending);
        }}
        title={t.revokeConfirmTitle}
        message={pending ? t.revokeConfirm.replace("{name}", title(pending)) : ""}
        confirmText={t.revoke}
        variant="danger"
      />
    </div>
  );
}
