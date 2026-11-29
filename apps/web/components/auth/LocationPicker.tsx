"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import EG from "country-flag-icons/string/3x2/EG";
import SA from "country-flag-icons/string/3x2/SA";
import AE from "country-flag-icons/string/3x2/AE";
import KW from "country-flag-icons/string/3x2/KW";
import QA from "country-flag-icons/string/3x2/QA";
import BH from "country-flag-icons/string/3x2/BH";
import OM from "country-flag-icons/string/3x2/OM";
import JO from "country-flag-icons/string/3x2/JO";
import LB from "country-flag-icons/string/3x2/LB";
import PS from "country-flag-icons/string/3x2/PS";
import SY from "country-flag-icons/string/3x2/SY";
import IQ from "country-flag-icons/string/3x2/IQ";
import YE from "country-flag-icons/string/3x2/YE";
import LY from "country-flag-icons/string/3x2/LY";
import TN from "country-flag-icons/string/3x2/TN";
import DZ from "country-flag-icons/string/3x2/DZ";
import MA from "country-flag-icons/string/3x2/MA";
import SD from "country-flag-icons/string/3x2/SD";
import MR from "country-flag-icons/string/3x2/MR";
import SO from "country-flag-icons/string/3x2/SO";
import DJ from "country-flag-icons/string/3x2/DJ";
import KM from "country-flag-icons/string/3x2/KM";

import { matchesQuery } from "@matgary/domain/geo/arab-countries";
import { Check, ChevronDown, MapPin, Search } from "@/lib/icons";
import { cn } from "@/lib/utils";

/**
 * Sign-up step 3 pickers (country, then governorate / region / emirate …).
 * A button that looks like the form's inputs and opens a searchable list.
 * Flags are bundled SVGs (country-flag-icons) — emoji flags render as two
 * letters on Windows.
 */

const FLAG_SVG: Record<string, string> = {
  EG, SA, AE, KW, QA, BH, OM, JO, LB, PS, SY, IQ, YE, LY, TN, DZ, MA, SD, MR, SO, DJ, KM,
};

export function Flag({ code, className }: { code: string; className?: string }) {
  const svg = FLAG_SVG[code];
  if (!svg) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- inline SVG data, no optimisation to gain
    <img
      src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`}
      alt=""
      aria-hidden="true"
      className={cn("h-4 w-6 shrink-0 rounded-[3px] border border-border object-cover", className)}
    />
  );
}

export interface PickerOption {
  id: string;
  ar: string;
  en: string;
  lead?: ReactNode;
}

export function LocationSelect({
  label,
  placeholder,
  searchPlaceholder,
  emptyText,
  note,
  options,
  value,
  onChange,
  locale,
  lead,
  error,
  testId,
}: {
  label: string;
  placeholder: string;
  searchPlaceholder: string;
  emptyText: string;
  note?: string;
  options: PickerOption[];
  value: string | null;
  onChange: (id: string) => void;
  locale: "ar" | "en";
  lead?: ReactNode;
  error?: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const selected = options.find((o) => o.id === value);
  const shown = useMemo(() => options.filter((o) => matchesQuery(o, query)), [options, query]);
  const nameOf = (o: PickerOption) => (locale === "ar" ? o.ar : o.en);
  const subOf = (o: PickerOption) => (locale === "ar" ? o.en : o.ar);

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const pick = (id: string) => {
    onChange(id);
    setQuery("");
    setOpen(false);
  };

  return (
    <div className="w-full relative" ref={rootRef}>
      <label className="block text-sm font-medium text-text-secondary mb-1.5">{label}</label>
      <button
        type="button"
        data-testid={testId}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "w-full flex items-center gap-2.5 px-4 py-2.5 rounded-lg border border-border bg-white text-start focus:outline-none focus:border-accent transition-colors",
          open && "border-accent",
          error && "border-danger",
        )}
      >
        {lead ?? <MapPin className="w-4 h-4 text-text-secondary shrink-0" />}
        <span className={cn("flex-1 truncate", selected ? "text-text-primary" : "text-text-secondary")}>
          {selected ? nameOf(selected) : placeholder}
        </span>
        <ChevronDown className="w-4 h-4 text-text-secondary shrink-0" />
      </button>
      {error && <p className="mt-1 text-sm text-danger">{error}</p>}

      {open && (
        <div className="absolute z-20 mt-1 w-full rounded-lg border border-border bg-white shadow-[0_12px_32px_-8px_rgba(0,0,0,0.18)]">
          <div className="flex items-center gap-2 px-3 border-b border-border">
            <Search className="w-4 h-4 text-text-secondary shrink-0" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (shown[0]) pick(shown[0].id);
                }
              }}
              placeholder={searchPlaceholder}
              className="flex-1 py-2.5 bg-transparent text-sm focus:outline-none text-text-primary placeholder:text-text-secondary"
            />
          </div>
          {note && <p className="px-3 pt-2 text-xs text-text-secondary">{note}</p>}
          <ul role="listbox" className="max-h-64 overflow-y-auto py-1">
            {shown.length === 0 && <li className="px-3 py-3 text-sm text-text-secondary">{emptyText}</li>}
            {shown.map((o) => {
              const on = o.id === value;
              return (
                <li key={o.id} role="option" aria-selected={on}>
                  <button
                    type="button"
                    data-testid={testId ? `${testId}-${o.id}` : undefined}
                    onClick={() => pick(o.id)}
                    className="w-full flex items-center gap-3 px-3 py-2 text-start hover:bg-bg-main"
                  >
                    {o.lead}
                    <span className="flex-1 min-w-0">
                      <span className={cn("block text-sm truncate", on ? "font-bold text-accent" : "text-text-primary")}>
                        {nameOf(o)}
                      </span>
                      <span className="block text-xs text-text-secondary truncate">{subOf(o)}</span>
                    </span>
                    {on && <Check className="w-4 h-4 text-accent shrink-0" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
