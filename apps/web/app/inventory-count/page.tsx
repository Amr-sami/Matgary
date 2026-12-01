"use client";

import { useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle, ChevronLeft, ClipboardText, Package, Plus, XCircle } from "@/lib/icons";
import { AppShell } from "@/components/layout/AppShell";
import { Tabs } from "@/components/ui/Tabs";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { can } from "@/lib/permissions";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatDate } from "@/lib/i18n/format";
import {
  CountStatusBadge,
  countFetch,
  countKeys,
  fill,
  useScopeLabel,
  type CountListItem,
} from "@/components/inventory-count/shared";

type TabKey = "active" | "completed" | "cancelled";

/**
 * Inventory count home (mirror of mobile inventory-count/index.tsx):
 * active / completed (+ cancelled) counts, and a "New count" entry point.
 */
export default function InventoryCountListPage() {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.inventoryCount;
  const { data: session } = useSession();
  const principal = session?.user
    ? { role: session.user.role, permissions: session.user.permissions }
    : null;
  const canView = can(principal, "view_inventory_counts");
  const canManage = can(principal, "manage_inventory_counts");
  const scopeLabel = useScopeLabel();

  const [tab, setTab] = useState<TabKey>("active");

  const active = useQuery({
    queryKey: countKeys.list("active"),
    enabled: canView,
    queryFn: () =>
      countFetch<{ data: CountListItem[] }>("/api/inventory-counts?status=active").then((r) => r.data),
  });
  const completed = useQuery({
    queryKey: countKeys.list("completed"),
    enabled: canView,
    queryFn: () =>
      countFetch<{ data: CountListItem[] }>("/api/inventory-counts?status=completed").then((r) => r.data),
  });
  const cancelled = useQuery({
    queryKey: countKeys.list("cancelled"),
    enabled: canView && tab === "cancelled",
    queryFn: () =>
      countFetch<{ data: CountListItem[] }>("/api/inventory-counts?status=cancelled").then((r) => r.data),
  });

  if (session && !canView) {
    return (
      <AppShell title={t.title}>
        <div className="bg-white rounded-2xl border border-border py-12 text-center">
          <p className="text-text-secondary">{t.forbidden}</p>
        </div>
      </AppShell>
    );
  }

  const current = tab === "active" ? active : tab === "completed" ? completed : cancelled;
  const rows = current.data ?? [];

  return (
    <AppShell title={t.title}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-text-primary">{t.title}</h1>
            <p className="text-sm text-text-secondary mt-1">{t.subtitle}</p>
          </div>
          {canManage && (
            <Link
              href="/inventory-count/new"
              data-testid="inventory-count-new"
              className="inline-flex items-center justify-center gap-1 px-4 py-2 rounded-lg bg-accent text-white font-medium hover:bg-accent-hover transition-colors"
            >
              <Plus className="w-4 h-4" />
              {t.newCount}
            </Link>
          )}
        </div>

        <Tabs<TabKey>
          items={[
            { key: "active", label: t.tabs.active, badge: active.data?.length || undefined },
            { key: "completed", label: t.tabs.completed },
            { key: "cancelled", label: t.tabs.cancelled },
          ]}
          active={tab}
          onChange={setTab}
          testIdPrefix="inventory-count-tab-"
        />

        {current.isPending && !current.data ? (
          <PageSkeleton rows={4} cards={false} />
        ) : rows.length === 0 ? (
          <div className="bg-white rounded-2xl border border-border py-12 text-center">
            <ClipboardText className="w-9 h-9 mx-auto mb-4 text-text-secondary" />
            <p className="text-text-secondary">{t.empty[tab]}</p>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-border divide-y divide-border">
            {rows.map((item) => {
              const c = item.count;
              const s = item.summary;
              const differences = s.linesShortage + s.linesOverage;
              const Icon =
                c.status === "completed" ? CheckCircle : c.status === "cancelled" ? XCircle : Package;
              const dateLabel =
                c.status === "completed" && c.confirmedAt
                  ? fill(t.row.confirmedOn, { date: formatDate(c.confirmedAt, locale) })
                  : fill(t.row.startedOn, { date: formatDate(c.createdAt, locale) });
              return (
                <Link
                  key={c.id}
                  href={c.status === "completed" ? `/inventory-count/${c.id}/review` : `/inventory-count/${c.id}`}
                  data-testid="inventory-count-row"
                  className="p-4 flex items-center gap-3 hover:bg-gray-50 transition-colors"
                >
                  <Icon className="w-5 h-5 text-text-secondary shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-medium text-text-primary truncate" dir="auto">
                        {scopeLabel(c.scopeKind, c.scopeValue)}
                      </span>
                      <CountStatusBadge status={c.status} />
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-secondary">
                      <span>{dateLabel}</span>
                      {item.createdByName && (
                        <span dir="auto">{fill(t.row.by, { name: item.createdByName })}</span>
                      )}
                      <span>{fill(t.row.countedOf, { n: s.linesCounted, total: s.scopeProductCount })}</span>
                      {differences > 0 && (
                        <span className="text-danger">{fill(t.row.differences, { n: differences })}</span>
                      )}
                    </div>
                  </div>
                  <ChevronLeft className="w-4 h-4 text-text-secondary shrink-0 ltr:rotate-180" />
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
}
