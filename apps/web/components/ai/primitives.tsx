"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { formatNum } from "@/lib/ai-chat/state";

/** Assistant block container — the web's standard white card. */
export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("bg-white rounded-xl border border-border shadow-sm p-4 space-y-3 min-w-0", className)}>
      {children}
    </div>
  );
}

export type Tone = "accent" | "neutral" | "muted" | "danger" | "warn" | "success";
const TONE_TEXT: Record<Tone, string> = {
  accent: "text-accent",
  neutral: "text-text-primary",
  muted: "text-text-secondary",
  danger: "text-danger",
  warn: "text-orange-700",
  success: "text-success",
};

export function Stat({ label, value, tone = "neutral" }: { label: string; value: string | number; tone?: Tone }) {
  return (
    <div className="rounded-lg border border-border px-3 py-2 min-w-0">
      <p className="text-xs text-text-secondary truncate">{label}</p>
      <p className={cn("text-lg font-bold tabular-nums whitespace-nowrap", TONE_TEXT[tone])}>
        {typeof value === "number" ? formatNum(value) : value}
      </p>
    </div>
  );
}
