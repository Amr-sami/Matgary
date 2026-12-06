"use client";

import { Menu } from "@/lib/icons";
import { formatDate } from "@/lib/utils";

interface HeaderProps {
  title: string;
}

// NOT rendered by AppShell. The service-worker registration, the offline
// queue and the account guard that used to sit here are mounted by
// components/layout/AppShell.tsx itself (SEC-07 / SEC-26).
export function Header({ title }: HeaderProps) {
  const today = formatDate(new Date());

  // Sticks BELOW the status bar, not under it: AppShell's root already offsets
  // the page by the top inset, so pinning at top:0 would slide the header under
  // the notch as soon as the user scrolls. Resolves to top:0 on desktop.
  return (
    <header className="sticky top-[env(safe-area-inset-top)] z-30 bg-bg-main/80 backdrop-blur-md border-b border-border">
      <div className="flex items-center justify-between px-4 py-4 md:px-6">
        <div className="flex items-center gap-4">
          <button className="lg:hidden p-2 -me-2 hover:bg-gray-100 rounded-lg">
            <Menu className="w-5 h-5" />
          </button>
          <h1 className="text-xl font-semibold">{title}</h1>
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden md:block text-sm text-text-secondary">{today}</span>
        </div>
      </div>
    </header>
  );
}
