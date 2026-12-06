"use client";

// Shared types + helpers for the web inventory-count (الجرد) screens.
// Mirrors apps/mobile/src/app/(app)/inventory-count/* and talks to the
// existing /api/inventory-counts/** routes.

import { apiErrorMessage, isValidationBody } from "@/lib/forms/api-error";
import { useQuery } from "@tanstack/react-query";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { useCategories } from "@/hooks/useCategories";

export type CountStatus = "draft" | "in_progress" | "review" | "completed" | "cancelled";
export type ScopeKind = "all" | "category" | "brand";

export interface CountRow {
  id: string;
  scopeKind: ScopeKind;
  scopeValue: string | null;
  status: CountStatus;
  scopeProductCount: number;
  createdByUserId: string;
  createdAt: string;
  confirmedAt: string | null;
  cancelledAt: string | null;
}

export interface CountSummary {
  scopeProductCount: number;
  linesCounted: number;
  linesMatched: number;
  linesShortage: number;
  linesOverage: number;
  addedMidCount: number;
  netAdjustment: number;
}

export interface CountLine {
  id: string;
  productId: string;
  baselineQty: number;
  countedQty: number | null;
  countedAt: string | null;
  addedMidCount: boolean;
  productName: string | null;
  productSku: string | null;
  productDeleted: boolean;
  productCurrentQty: number | null;
}

export interface CountListItem {
  count: CountRow;
  summary: CountSummary;
  createdByName: string | null;
}

export interface CountDetail {
  count: CountRow;
  summary: CountSummary;
  lines: CountLine[];
}

export interface CountReport {
  header: {
    countId: string;
    ref: string;
    status: CountStatus;
    scopeLabel: string;
    createdAt: string;
    createdByName: string | null;
    confirmedAt: string | null;
    confirmedByName: string | null;
    scopeProductCount: number;
  };
  summary: {
    linesTotal: number;
    linesMatched: number;
    linesShortage: number;
    linesOverage: number;
    addedMidCount: number;
    netAdjustment: number;
    financialImpact: number | null;
  };
  lines: Array<{
    productId: string;
    productName: string;
    productSku: string | null;
    baselineQty: number;
    countedQty: number;
    adjustment: number;
    valueImpact: number | null;
    addedMidCount: boolean;
  }>;
}

/** Error carrying the API's `error` code + `details` (e.g. OUT_OF_SCOPE). */
export class CountApiError extends Error {
  /** The server's localised `message` for VALIDATION_ERROR / INVALID_JSON. */
  public readonly serverMessage?: string;
  constructor(
    public readonly code: string,
    public readonly status: number,
    public readonly details?: Record<string, unknown>,
    body?: unknown,
  ) {
    super(code);
    if (isValidationBody(body)) this.serverMessage = apiErrorMessage(body, "") || undefined;
  }
}

export async function countFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new CountApiError(
      typeof json.error === "string" ? json.error : `HTTP_${res.status}`,
      res.status,
      json.details,
      json,
    );
  }
  return json as T;
}

export const countKeys = {
  list: (status: string) => ["inventory-counts", status] as const,
  detail: (id: string) => ["inventory-count", id] as const,
  report: (id: string) => ["inventory-count", "report", id] as const,
};

export function useCountDetail(id: string) {
  return useQuery<CountDetail>({
    queryKey: countKeys.detail(id),
    queryFn: () => countFetch<CountDetail>(`/api/inventory-counts/${id}`),
    refetchOnWindowFocus: false,
  });
}

/** `"{n} of {total}"` style interpolation used across the web dictionary. */
export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

export function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

/** Human label for a count's scope; resolves category ids to their label. */
export function useScopeLabel() {
  const dict = useDictionary();
  const t = dict.app.inventoryCount.scope;
  const { byId } = useCategories();
  return (kind: ScopeKind, value: string | null) => {
    if (kind === "category") return fill(t.categoryLabel, { value: (value && byId[value]?.label) || value || "—" });
    if (kind === "brand") return fill(t.brandLabel, { value: value ?? "—" });
    return t.all;
  };
}

const STATUS_STYLES: Record<CountStatus, string> = {
  draft: "bg-orange-100 text-orange-700",
  in_progress: "bg-accent-light text-accent",
  review: "bg-accent-light text-accent",
  completed: "bg-success-light text-success",
  cancelled: "bg-gray-100 text-gray-500",
};

export function CountStatusBadge({ status }: { status: CountStatus }) {
  const dict = useDictionary();
  return (
    <span
      className={`px-2 py-0.5 rounded-full text-xs font-medium shrink-0 ${STATUS_STYLES[status] ?? STATUS_STYLES.draft}`}
    >
      {dict.app.inventoryCount.status[status] ?? status}
    </span>
  );
}

export function diffClass(diff: number | null): string {
  if (diff == null || diff === 0) return "text-text-secondary";
  return diff > 0 ? "text-success" : "text-danger";
}
