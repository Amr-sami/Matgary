"use client";

import { ReactNode, useEffect, useState } from "react";
import { clearUserDeviceData } from "@/lib/offline/device-session";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LogOut, Menu, PanelRightClose, PanelRightOpen, ShieldCheck, type LucideIcon } from "@/lib/icons";
import { cn, formatDate } from "@/lib/utils";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { LangSwitcher } from "@/components/i18n/LangSwitcher";

/**
 * Shell for the IT dashboard (/admin/it). Deliberately the SAME layout as
 * the store owner's app (components/layout/AppShell + Sidebar + Header +
 * MobileBottomNav): collapsible 208/64 px sidebar with the logo, accent
 * underline and the same nav-item styling, a sticky blurred header with the
 * page title and date, and a bottom tab bar on phones. It cannot reuse those
 * components directly — they read the store session (next-auth, settings,
 * catalog), which an admin does not have.
 */
export interface ItNavItem {
  key: string;
  label: string;
  icon: LucideIcon;
  href: string;
  /** Shorter label for the phone tab bar. */
  shortLabel?: string;
}

const STORAGE_KEY = "it-sidebar:collapsed";

export function ItShell({
  title,
  items,
  active,
  account,
  showAdminLink,
  children,
}: {
  title: string;
  items: ItNavItem[];
  active: string;
  account: { email: string; roleLabel: string };
  showAdminLink: boolean;
  children: ReactNode;
}) {
  const dict = useDictionary();
  const shellT = dict.app.shell;
  const t = dict.app.admin.it;
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [today, setToday] = useState("");

  useEffect(() => {
    // Client-only reads (localStorage, today's date) after mount so the
    // server HTML and the first client render match.
    const id = setTimeout(() => {
      setCollapsed(window.localStorage.getItem(STORAGE_KEY) === "1");
      setToday(formatDate(new Date()));
      setMounted(true);
    }, 0);
    return () => clearTimeout(id);
  }, []);

  const toggle = () =>
    setCollapsed((prev) => {
      window.localStorage.setItem(STORAGE_KEY, prev ? "0" : "1");
      return !prev;
    });

  const signOut = async () => {
    // SEC-26: a platform admin may have impersonated a store on this browser.
    await clearUserDeviceData().catch(() => undefined);
    await fetch("/api/admin/auth/logout", { method: "POST" });
    router.push("/admin/login");
    router.refresh();
  };

  const transitionClass = mounted ? "transition-[width,margin] duration-300 ease-in-out" : "";

  return (
    <div className="min-h-screen bg-bg-main overflow-x-hidden pt-[env(safe-area-inset-top)]">
      {/* Desktop sidebar — same frame as AppShell's. */}
      <div
        className={cn(
          "hidden lg:block fixed start-0 top-0 h-screen pt-[env(safe-area-inset-top)] bg-bg-card border-e border-border z-40",
          transitionClass,
          collapsed ? "w-16" : "w-52",
        )}
      >
        <nav className="flex flex-col h-full py-4 relative">
          <button
            type="button"
            onClick={toggle}
            aria-label={collapsed ? shellT.expandSidebar : shellT.collapseSidebar}
            className="absolute top-6 -end-3 w-6 h-6 rounded-full bg-bg-card border border-border text-text-secondary hover:text-accent hover:border-accent flex items-center justify-center shadow-sm transition-colors z-10"
          >
            {collapsed ? <PanelRightOpen className="w-3.5 h-3.5" /> : <PanelRightClose className="w-3.5 h-3.5" />}
          </button>

          <div className={cn("mb-3 flex", collapsed ? "flex-col items-center gap-2 px-0" : "items-start gap-2 ps-4 pe-2")}>
            {collapsed ? (
              <img src="/logothestoro.png?v=2" alt="TheStoro" className="w-9 h-9 object-contain" draggable={false} />
            ) : (
              <div className="min-w-0 flex-1">
                <h2 className="font-display font-extrabold text-text-primary text-lg truncate leading-tight tracking-tight">
                  {t.shellTitle}
                </h2>
                <p className="text-[10px] text-text-secondary mt-0.5 truncate uppercase tracking-wider">TheStoro</p>
                <span className="mt-1.5 block h-[3px] w-8 rounded-full bg-accent" />
              </div>
            )}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-width:thin]">
            <div className="mt-2 px-1 space-y-1">
              {items.map((item) => {
                const isActive = item.key === active;
                const Icon = item.icon;
                return (
                  <Link
                    key={item.key}
                    href={item.href}
                    title={collapsed ? item.label : undefined}
                    className={cn(
                      "relative flex items-center gap-2.5 h-9 rounded-lg transition-colors mx-2",
                      collapsed ? "justify-center px-0" : "px-3",
                      isActive ? "bg-accent-light text-accent" : "text-text-secondary hover:text-text-primary hover:bg-bg-main",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "absolute start-0 top-1.5 bottom-1.5 w-[3px] rounded-full transition-all duration-200",
                        isActive ? "bg-accent opacity-100" : "bg-transparent opacity-0",
                      )}
                    />
                    <Icon className={cn("w-4 h-4 shrink-0", isActive && "text-accent")} />
                    <span
                      className={cn(
                        "text-sm font-medium whitespace-nowrap transition-opacity duration-200",
                        collapsed ? "opacity-0 w-0 overflow-hidden" : "opacity-100",
                      )}
                    >
                      {item.label}
                    </span>
                  </Link>
                );
              })}
            </div>
            {showAdminLink ? (
              <>
                <div className={cn("mt-6 mb-2", collapsed ? "px-2" : "px-6")}>
                  {collapsed ? <div className="h-px bg-border" /> : <p className="text-xs text-text-secondary font-medium">{shellT.more}</p>}
                </div>
                <div className="px-1">
                  <Link
                    href="/admin"
                    title={collapsed ? t.backToAdmin : undefined}
                    className={cn(
                      "relative flex items-center gap-2.5 h-9 rounded-lg transition-colors mx-2 text-text-secondary hover:text-text-primary hover:bg-bg-main",
                      collapsed ? "justify-center px-0" : "px-3",
                    )}
                  >
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span className={cn("text-sm font-medium whitespace-nowrap", collapsed && "opacity-0 w-0 overflow-hidden")}>
                      {t.backToAdmin}
                    </span>
                  </Link>
                </div>
              </>
            ) : null}
          </div>

          <div className={cn("border-t border-border pt-2 mt-2 shrink-0", collapsed ? "px-1" : "px-3")}>
            {collapsed ? null : (
              <>
                <p dir="ltr" className="text-xs text-text-primary truncate">
                  {account.email}
                </p>
                <p className="text-[10px] text-text-secondary">{account.roleLabel}</p>
              </>
            )}
            <div className={cn("flex items-center mt-1", collapsed ? "flex-col gap-1" : "justify-between")}>
              <button
                type="button"
                onClick={() => void signOut()}
                title={t.signOut}
                className="inline-flex items-center gap-1.5 text-xs text-text-secondary hover:text-danger py-1"
              >
                <LogOut className="w-4 h-4" />
                {collapsed ? null : t.signOut}
              </button>
              <LangSwitcher variant="bare" cookieOnly />
            </div>
          </div>
        </nav>
      </div>

      {/* Main column */}
      <div className={cn("min-h-[calc(100vh-env(safe-area-inset-top))] flex flex-col", transitionClass, collapsed ? "lg:ms-16" : "lg:ms-52")}>
        <header className="sticky top-[env(safe-area-inset-top)] z-30 bg-bg-main/80 backdrop-blur-md border-b border-border">
          <div className="flex items-center justify-between px-4 py-4 md:px-6">
            <div className="flex items-center gap-3 min-w-0">
              <img src="/logothestoro.png?v=2" alt="" aria-hidden className="lg:hidden w-7 h-7 object-contain" />
              <h1 className="text-xl font-semibold truncate">{title}</h1>
            </div>
            <div className="flex items-center gap-3">
              <span className="hidden md:block text-sm text-text-secondary">{today}</span>
              <div className="lg:hidden flex items-center gap-1">
                <LangSwitcher variant="bare" cookieOnly />
                <button
                  type="button"
                  onClick={() => void signOut()}
                  aria-label={t.signOut}
                  className="w-9 h-9 inline-flex items-center justify-center rounded-full text-text-secondary hover:text-danger"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </header>
        <main className="flex-1 p-4 md:p-6 pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-6">{children}</main>
      </div>

      {/* Mobile bottom bar — same as the store app's MobileBottomNav. */}
      <div className="lg:hidden fixed bottom-0 inset-x-0 z-50 pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
        <nav className="flex items-stretch justify-around bg-bg-card border-t border-border px-1 pt-1.5 pb-[calc(env(safe-area-inset-bottom)+0.375rem)]">
          {items.map((item) => {
            const isActive = item.key === active;
            const Icon = item.icon;
            return (
              <Link
                key={item.key}
                href={item.href}
                className={cn(
                  "relative flex flex-col items-center justify-center gap-0.5 px-1 py-1 rounded-lg flex-1 min-w-[48px]",
                  isActive ? "text-accent" : "text-text-secondary",
                )}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] leading-tight whitespace-nowrap">{item.shortLabel ?? item.label}</span>
                <span
                  aria-hidden
                  className={cn(
                    "absolute -bottom-1 h-[3px] w-7 rounded-full transition-all duration-200",
                    isActive ? "bg-accent opacity-100" : "bg-transparent opacity-0",
                  )}
                />
              </Link>
            );
          })}
          {showAdminLink ? (
            <Link
              href="/admin"
              className="relative flex flex-col items-center justify-center gap-0.5 px-1 py-1 rounded-lg flex-1 min-w-[48px] text-text-secondary"
            >
              <Menu className="w-5 h-5" />
              <span className="text-[10px] leading-tight whitespace-nowrap">{t.adminShort}</span>
            </Link>
          ) : null}
        </nav>
      </div>
    </div>
  );
}
