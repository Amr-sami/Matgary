"use client";

// /notifications — the full inbox behind the header bell. Web twin of the
// mobile notification centre (apps/mobile/src/app/(app)/notifications.tsx):
// newest first, unread rows tinted + dotted, click = mark read + follow the
// link, "mark all as read", and older pages via the `nextCursor` that
// GET /api/notifications returns. Every signed-in member has an inbox, so
// there is no permission gate beyond being signed in (the API scopes rows to
// the caller's own user id).

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/Button";
import { Tabs } from "@/components/ui/Tabs";
import { Skeleton } from "@/components/ui/Skeleton";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatDateTime, formatRelative } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";
import {
  ArrowDownLeft,
  BarChart3,
  Bell,
  Check,
  CheckCircle,
  Clock,
  Gauge,
  Info,
  ListChecks,
  Package,
  Wallet,
  WifiSlash,
} from "@/lib/icons";

interface Item {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  isRead: boolean;
  createdAt: string;
}

interface Page {
  data: Item[];
  unread: number;
  nextCursor?: string | null;
}

type Filter = "all" | "unread";

const PAGE_SIZE = 30;

// Same kind → icon mapping as the bell and the mobile inbox. Icons are drawn
// in a single text colour — no tinted chips.
const KIND_ICON: Record<string, typeof Bell> = {
  low_stock: Package,
  task_assigned: ListChecks,
  task_started: ListChecks,
  task_done: Check,
  task_updated: ListChecks,
  leave_submitted: Info,
  leave_decided: Info,
  info: Info,
  collection_pending: Wallet,
  collection_stale: Clock,
  collection_unmatched: ArrowDownLeft,
  collection_source_silent: WifiSlash,
  collection_limit: Gauge,
  report: BarChart3,
};

/** Only same-origin app paths are followed — never a scheme or `//host`. */
function safeLink(link: string | null): string | null {
  return link && link.startsWith("/") && !link.startsWith("//") ? link : null;
}

export default function NotificationsPage() {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.notificationsInbox;
  const { status } = useSession();

  const [rows, setRows] = useState<Item[]>([]);
  const [unread, setUnread] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [updateError, setUpdateError] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");

  const fetchPage = useCallback(async (after: string | null): Promise<Page> => {
    const p = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (after) p.set("cursor", after);
    const res = await fetch(`/api/notifications?${p.toString()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    return (await res.json()) as Page;
  }, []);

  const applyFirstPage = useCallback((page: Page) => {
    setRows(page.data);
    setUnread(page.unread);
    setCursor(page.nextCursor ?? null);
    setLoadError(false);
    setLoading(false);
  }, []);
  const failFirstPage = useCallback(() => {
    setLoadError(true);
    setLoading(false);
  }, []);

  const reload = () => {
    setLoading(true);
    setLoadError(false);
    fetchPage(null).then(applyFirstPage, failFirstPage);
  };

  useEffect(() => {
    if (status !== "authenticated") return;
    fetchPage(null).then(applyFirstPage, failFirstPage);
  }, [status, fetchPage, applyFirstPage, failFirstPage]);

  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await fetchPage(cursor);
      setRows((prev) => {
        const seen = new Set(prev.map((n) => n.id));
        return [...prev, ...page.data.filter((n) => !seen.has(n.id))];
      });
      setUnread(page.unread);
      setCursor(page.nextCursor ?? null);
    } catch {
      setUpdateError(true);
    } finally {
      setLoadingMore(false);
    }
  };

  const markRead = async (id: string) => {
    const target = rows.find((n) => n.id === id);
    if (!target || target.isRead) return;
    setRows((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
    setUnread((c) => Math.max(0, c - 1));
    try {
      const res = await fetch(`/api/notifications/${encodeURIComponent(id)}/read`, {
        method: "POST",
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setUpdateError(true);
      setRows((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: false } : n)));
      setUnread((c) => c + 1);
    }
  };

  const markAllRead = async () => {
    setMarkingAll(true);
    setUpdateError(false);
    const before = rows;
    const beforeUnread = unread;
    setRows((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setUnread(0);
    try {
      const res = await fetch("/api/notifications/read-all", { method: "POST" });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setUpdateError(true);
      setRows(before);
      setUnread(beforeUnread);
    } finally {
      setMarkingAll(false);
    }
  };

  const visible = useMemo(
    () => (filter === "unread" ? rows.filter((n) => !n.isRead) : rows),
    [rows, filter],
  );

  return (
    <AppShell title={t.title}>
      <div className="max-w-3xl mx-auto space-y-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-text-primary leading-tight">{t.title}</h1>
            <p className="text-sm text-text-secondary mt-0.5">
              {unread > 0 ? t.unreadCount.replace("{count}", String(unread)) : t.subhead}
            </p>
          </div>
          {unread > 0 && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void markAllRead()}
              loading={markingAll}
              data-testid="notifications-mark-all"
            >
              <CheckCircle className="w-4 h-4" />
              {t.markAllRead}
            </Button>
          )}
        </header>

        <Tabs<Filter>
          items={[
            { key: "all", label: t.filterAll },
            { key: "unread", label: t.filterUnread, badge: unread > 0 ? unread : undefined },
          ]}
          active={filter}
          onChange={setFilter}
          className="w-fit"
        />

        {updateError && (
          <div className="bg-danger-light text-danger rounded-lg p-3 text-sm">{t.updateFailed}</div>
        )}

        <div className="bg-bg-card border border-border rounded-xl overflow-hidden">
          {loading && rows.length === 0 ? (
            <ul className="divide-y divide-border">
              {Array.from({ length: 6 }).map((_, i) => (
                <li key={i} className="flex items-start gap-3 p-4">
                  <Skeleton className="w-5 h-5 rounded" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-3 w-1/2" />
                  </div>
                </li>
              ))}
            </ul>
          ) : loadError ? (
            <div className="p-8 text-center space-y-3">
              <p className="text-sm text-text-secondary">{t.loadError}</p>
              <Button
                variant="secondary"
                onClick={reload}
              >
                {t.retry}
              </Button>
            </div>
          ) : visible.length === 0 ? (
            <div className="p-10 text-center">
              <Bell className="w-9 h-9 mx-auto mb-3 text-text-secondary" />
              <p className="font-medium text-text-primary">
                {filter === "unread" && rows.length > 0 ? t.emptyUnread : t.empty}
              </p>
              {!(filter === "unread" && rows.length > 0) && (
                <p className="text-sm text-text-secondary mt-1">{t.emptyHint}</p>
              )}
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {visible.map((n) => (
                <NotificationRow
                  key={n.id}
                  n={n}
                  unreadLabel={t.unread}
                  markReadLabel={t.markRead}
                  relative={formatRelative(n.createdAt, locale)}
                  absolute={formatDateTime(n.createdAt, locale)}
                  onRead={() => void markRead(n.id)}
                />
              ))}
            </ul>
          )}
        </div>

        {cursor && !loadError && rows.length > 0 && (
          <div className="flex justify-center">
            <Button variant="secondary" onClick={() => void loadMore()} loading={loadingMore}>
              {t.loadMore}
            </Button>
          </div>
        )}
      </div>
    </AppShell>
  );
}

function NotificationRow({
  n,
  unreadLabel,
  markReadLabel,
  relative,
  absolute,
  onRead,
}: {
  n: Item;
  unreadLabel: string;
  markReadLabel: string;
  relative: string;
  absolute: string;
  onRead: () => void;
}) {
  const Icon = KIND_ICON[n.kind] ?? Info;
  const href = safeLink(n.link);
  const content = (
    <>
      <Icon
        className={cn("w-5 h-5 mt-0.5 shrink-0", n.isRead ? "text-text-secondary" : "text-accent")}
        weight={n.isRead ? "regular" : "fill"}
      />
      <div className="min-w-0 flex-1">
        <p
          dir="auto"
          className={cn(
            "text-sm text-text-primary text-start",
            n.isRead ? "font-medium" : "font-semibold",
          )}
        >
          {n.title}
        </p>
        {n.body && (
          <p dir="auto" className="text-sm text-text-secondary mt-0.5 line-clamp-2 text-start">
            {n.body}
          </p>
        )}
        <time dateTime={n.createdAt} title={absolute} className="block text-xs text-text-secondary mt-1">
          {relative}
        </time>
      </div>
    </>
  );

  return (
    <li className={cn("flex items-start gap-2", n.isRead ? "bg-white" : "bg-accent-light/30")}>
      {href ? (
        <Link
          href={href}
          onClick={onRead}
          className="flex flex-1 min-w-0 items-start gap-3 p-4 hover:bg-bg-main transition-colors"
        >
          {content}
        </Link>
      ) : (
        <div className="flex flex-1 min-w-0 items-start gap-3 p-4">{content}</div>
      )}
      {!n.isRead && (
        <button
          type="button"
          onClick={onRead}
          title={markReadLabel}
          aria-label={`${markReadLabel} — ${unreadLabel}`}
          className="shrink-0 m-2 mt-3 w-9 h-9 inline-flex items-center justify-center rounded-lg hover:bg-bg-main"
        >
          <span className="w-2 h-2 rounded-full bg-accent" aria-hidden />
        </button>
      )}
    </li>
  );
}
