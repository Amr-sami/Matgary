"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Package, Tag } from "@/lib/icons";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/Button";
import { Tabs } from "@/components/ui/Tabs";
import { useProducts } from "@/hooks/useProducts";
import { useCategories } from "@/hooks/useCategories";
import { useBrands } from "@/hooks/useBrands";
import { can } from "@/lib/permissions";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import {
  CountApiError,
  countFetch,
  fill,
  type ScopeKind,
} from "@/components/inventory-count/shared";

/**
 * Scope picker for a new count (mirror of mobile inventory-count/new.tsx).
 * The owner sees what is being counted and how many products are included
 * before "Start" is enabled. Creating the count freezes the baseline.
 */
export default function NewInventoryCountPage() {
  const dict = useDictionary();
  const t = dict.app.inventoryCount;
  const router = useRouter();
  const qc = useQueryClient();
  const { data: session } = useSession();
  const principal = session?.user
    ? { role: session.user.role, permissions: session.user.permissions }
    : null;
  const canManage = can(principal, "manage_inventory_counts");

  const [kind, setKind] = useState<ScopeKind>("all");
  const [value, setValue] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { products, loading: productsLoading } = useProducts();
  const { data: categories, loading: categoriesLoading } = useCategories();
  const { data: brands, loading: brandsLoading } = useBrands();

  const scopeProductCount = useMemo(() => {
    if (kind === "all") return products.length;
    if (!value) return 0;
    if (kind === "category") return products.filter((p) => p.category === value).length;
    return products.filter((p) => p.brand === value).length;
  }, [kind, value, products]);

  const choices = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const src =
      kind === "category"
        ? categories.map((c) => ({ id: c.id, label: c.label }))
        : kind === "brand"
          ? [...new Set(brands.map((b) => b.name))].map((name) => ({ id: name, label: name }))
          : [];
    return q ? src.filter((x) => x.label.toLowerCase().includes(q)) : src;
  }, [kind, categories, brands, filter]);

  const choicesLoading = kind === "category" ? categoriesLoading : kind === "brand" ? brandsLoading : false;

  const summaryLabel =
    kind === "all"
      ? t.scope.all
      : !value
        ? t.scope.pickOne
        : kind === "category"
          ? fill(t.scope.categoryLabel, {
              value: categories.find((c) => c.id === value)?.label ?? value,
            })
          : fill(t.scope.brandLabel, { value });

  const canStart = canManage && (kind === "all" || !!value) && scopeProductCount > 0 && !submitting;

  const startingRef = useRef(false);
  const start = async () => {
    // Double click / Enter before `submitting` re-renders → one count only.
    if (startingRef.current) return;
    startingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const res = await countFetch<{ countId: string }>("/api/inventory-counts", {
        method: "POST",
        body: JSON.stringify({ scope: { kind, value: kind === "all" ? null : value } }),
      });
      void qc.invalidateQueries({ queryKey: ["inventory-counts"] });
      router.replace(`/inventory-count/${res.countId}`);
    } catch (err) {
      setError(
        err instanceof CountApiError && err.status === 403
          ? t.forbidden
          : err instanceof CountApiError && err.serverMessage
            ? err.serverMessage
            : t.start.failed,
      );
      startingRef.current = false;
      setSubmitting(false);
    }
  };

  if (session && !canManage) {
    return (
      <AppShell title={t.newCount}>
        <div className="bg-white rounded-2xl border border-border py-12 text-center">
          <p className="text-text-secondary">{t.forbidden}</p>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell title={t.newCount}>
      <div className="space-y-6 max-w-3xl">
        <nav className="text-sm text-text-secondary flex items-center gap-1">
          <Link href="/inventory-count" className="hover:text-accent">
            {t.title}
          </Link>
          <ChevronRight className="w-4 h-4 rtl:rotate-180" />
          <span className="text-text-primary">{t.newCount}</span>
        </nav>

        <div>
          <h1 className="text-2xl font-bold text-text-primary">{t.newCount}</h1>
          <p className="text-sm text-text-secondary mt-1">{t.subtitle}</p>
        </div>

        <section className="bg-white rounded-2xl border border-border p-5 space-y-4">
          <h2 className="font-semibold text-text-primary">{t.scope.title}</h2>
          <Tabs<ScopeKind>
            items={[
              { key: "all", label: t.scope.all },
              { key: "category", label: t.scope.category },
              { key: "brand", label: t.scope.brand },
            ]}
            active={kind}
            onChange={(k) => {
              setKind(k);
              setValue(null);
              setFilter("");
            }}
            testIdPrefix="inventory-count-scope-"
          />

          {kind !== "all" && (
            <div className="space-y-3">
              <input
                type="text"
                value={filter}
                maxLength={120}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t.scope.filterPlaceholder}
                aria-label={t.scope.filterPlaceholder}
                className="w-full px-4 py-2.5 rounded-lg border border-border bg-white focus:outline-none focus:ring-2 focus:ring-accent"
              />
              {choicesLoading && choices.length === 0 ? (
                <p className="text-sm text-text-secondary">{t.loading}</p>
              ) : choices.length === 0 ? (
                <p className="text-sm text-text-secondary">{t.scope.empty}</p>
              ) : (
                <div className="flex flex-wrap gap-2 max-h-64 overflow-y-auto">
                  {choices.map((c) => {
                    const selected = value === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setValue(c.id)}
                        className={`px-3 py-1.5 rounded-full text-sm border transition-colors ${
                          selected
                            ? "border-accent bg-accent-light text-accent"
                            : "border-border bg-white text-text-primary hover:bg-gray-50"
                        }`}
                        dir="auto"
                      >
                        {c.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>

        <section className="bg-white rounded-2xl border border-border p-5 space-y-3">
          <h2 className="font-semibold text-text-primary">{t.scope.summary}</h2>
          <p className="flex items-center gap-2 text-sm font-medium text-text-primary" dir="auto">
            <Tag className="w-4 h-4 text-text-secondary" />
            {summaryLabel}
          </p>
          <p className="flex items-center gap-2 text-sm font-medium text-text-primary">
            <Package className="w-4 h-4 text-text-secondary" />
            {productsLoading ? t.loading : fill(t.scope.productCount, { n: scopeProductCount })}
          </p>
          {!productsLoading && (kind === "all" || value) && scopeProductCount === 0 && (
            <p className="text-sm text-danger">{t.scope.noProducts}</p>
          )}
          <p className="text-xs text-text-secondary">{t.scope.lowActivityHint}</p>
        </section>

        {error && (
          <div className="rounded-lg bg-danger-light text-danger text-sm px-4 py-3">{error}</div>
        )}

        <Button
          onClick={start}
          loading={submitting}
          disabled={!canStart}
          className="w-full sm:w-auto"
          data-testid="inventory-count-start"
        >
          {t.start.cta}
        </Button>
      </div>
    </AppShell>
  );
}
