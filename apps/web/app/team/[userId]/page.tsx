"use client";

// /team/[userId] — employee detail. Web twin of
// apps/mobile/src/app/(app)/team/[userId].tsx:
//   header → details (phone / national ID / address, EmployeeFormModal) →
//   level & permissions (LevelPicker, owner only) → account (reset password,
//   remove; owner only, never on the owner row) → pay (CompensationEditor's
//   per-member row, owner only) → this month's attendance
//   (GET /api/attendance/monthly?employeeId=) → leave summary
//   (GET /api/leave-requests).
//
// There is no GET /api/team/[userId]; the row comes from GET /api/team.
// Reading is behind manage_team, like /team. Permission edits, password reset
// and removal are owner-only, matching TeamEditor and the mobile screen.
// The API has no activate/deactivate for a member, so neither screen offers it.

import { use, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  Calendar,
  ChevronRight,
  Clock,
  IdentificationCard,
  KeyRound,
  MapPin,
  Pencil,
  Phone,
  Save,
  Trash2,
} from "@/lib/icons";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { Toast } from "@/components/ui/Toast";
import { LevelPicker, useLevelLabel } from "@/components/team/LevelPicker";
import { CompensationMemberRow } from "@/components/team/CompensationEditor";
import { EmployeeFormModal } from "@/components/settings/EmployeeFormModal";
import {
  CredentialsModal,
  DeleteMemberModal,
  ResetPasswordModal,
  type Member,
} from "@/components/settings/TeamEditor";
import { useLeaveRequests } from "@/hooks/useLeaveRequests";
import { can, type Permission } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatDate, formatTime } from "@/lib/i18n/format";

type ToastState = { type: "success" | "error"; message: string };

interface MonthlyShift {
  date: string;
  checkInAt: string;
  checkOutAt: string | null;
  hours: number;
  requiresReview: boolean;
}

interface MonthlyEmployee {
  userId: string;
  totals: {
    hoursTotal: number;
    daysWorked: number;
    reviewCount: number;
    expectedHours: number;
  };
  shifts: MonthlyShift[];
}

type Monthly =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; row: MonthlyEmployee | null };

function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

async function readError(res: Response): Promise<string> {
  const err = await res.json().catch(() => ({}));
  return (err as { error?: string }).error || `HTTP ${res.status}`;
}

export default function TeamMemberPage({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = use(params);
  const router = useRouter();
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.detailPages.member;
  const tc = dict.app.detailPages.common;
  const tAdmin = dict.app.teamAdmin;
  const levelLabel = useLevelLabel();
  const { data: session, status: sessionStatus } = useSession();
  const principal = session?.user
    ? { role: session.user.role, permissions: session.user.permissions }
    : null;
  const canManage = can(principal, "manage_team");
  const meIsOwner = principal?.role === "owner";
  const isSelf = session?.user?.id === userId;
  const slug = session?.user?.tenantSlug ?? tAdmin.fallbackSlug;

  const [members, setMembers] = useState<Member[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/team", { cache: "no-store" });
      if (!res.ok) throw new Error(await readError(res));
      const json: { data: Member[] } = await res.json();
      setMembers(json.data);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    if (sessionStatus === "loading" || !canManage) return;
    void refresh();
  }, [refresh, sessionStatus, canManage]);

  const member = useMemo(
    () => members?.find((m) => m.userId === userId) ?? null,
    [members, userId],
  );
  const targetIsOwner = member?.role === "owner";

  // ---- Permissions (owner only) -------------------------------------------
  const [perms, setPerms] = useState<Permission[] | null>(null);
  const [savingPerms, setSavingPerms] = useState(false);
  useEffect(() => setPerms(null), [member?.permissions]);
  const effectivePerms = perms ?? member?.permissions ?? [];
  const permsDirty =
    perms !== null &&
    !!member &&
    (perms.length !== member.permissions.length ||
      member.permissions.some((p) => !perms.includes(p)));

  const savePerms = async () => {
    if (!perms) return;
    setSavingPerms(true);
    try {
      const res = await fetch(`/api/team/${encodeURIComponent(userId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ permissions: perms }),
      });
      if (!res.ok) throw new Error(await readError(res));
      setToast({ type: "success", message: tAdmin.toast.savePermsSuccess });
      await refresh();
    } catch (e) {
      setToast({ type: "error", message: e instanceof Error ? e.message : tAdmin.toast.saveFailed });
    } finally {
      setSavingPerms(false);
    }
  };

  // ---- Details / reset / remove --------------------------------------------
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [removeOpen, setRemoveOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [compOpen, setCompOpen] = useState(true);
  const [creds, setCreds] = useState<{ login: string; password: string } | null>(null);

  const confirmReset = async () => {
    if (!member) return;
    if (newPassword.length < 8) {
      setToast({ type: "error", message: tAdmin.toast.shortPassword });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/team/${encodeURIComponent(userId)}/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword }),
      });
      if (!res.ok) throw new Error(await readError(res));
      setCreds({ login: member.loginEmail, password: newPassword });
      setResetOpen(false);
      setNewPassword("");
      await refresh();
    } catch (e) {
      setToast({ type: "error", message: e instanceof Error ? e.message : tAdmin.toast.resetFailed });
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/team/${encodeURIComponent(userId)}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await readError(res));
      setRemoveOpen(false);
      router.replace("/team");
    } catch (e) {
      setToast({ type: "error", message: e instanceof Error ? e.message : tAdmin.toast.deleteFailed });
    } finally {
      setBusy(false);
    }
  };

  // ---- Attendance this month -----------------------------------------------
  const [monthly, setMonthly] = useState<Monthly>({ status: "loading" });
  useEffect(() => {
    if (!member || targetIsOwner) return;
    let cancelled = false;
    setMonthly({ status: "loading" });
    (async () => {
      try {
        const qs = new URLSearchParams({ month: currentMonth(), employeeId: userId });
        const res = await fetch(`/api/attendance/monthly?${qs}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json: { employees: MonthlyEmployee[] } = await res.json();
        if (cancelled) return;
        setMonthly({ status: "ready", row: json.employees.find((e) => e.userId === userId) ?? null });
      } catch {
        if (!cancelled) setMonthly({ status: "error" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [member, targetIsOwner, userId]);

  // ---- Leave summary -------------------------------------------------------
  const { data: leaves, loading: leavesLoading } = useLeaveRequests();
  const memberLeave = useMemo(
    () =>
      leaves
        .filter((l) => l.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    [leaves, userId],
  );

  // ---- Render --------------------------------------------------------------
  const shell = (body: React.ReactNode, title = dict.app.team.pageTitle.manager) => (
    <AppShell title={title}>{body}</AppShell>
  );

  if (sessionStatus === "loading" || (canManage && members === null && !loadError)) {
    return shell(
      <div className="space-y-4">
        <Skeleton className="h-32 w-full rounded-2xl" />
        <Skeleton className="h-48 w-full rounded-2xl" />
      </div>,
    );
  }

  if (!canManage || loadError || !member) {
    return shell(
      <div className="bg-white rounded-2xl border border-border p-8 text-center space-y-4">
        <p className="text-text-secondary">
          {!canManage ? tc.forbidden : loadError ? tc.loadFailed : t.notFound}
        </p>
        <div className="flex justify-center gap-3">
          {canManage && loadError && (
            <Button variant="secondary" onClick={() => void refresh()}>
              {tc.retry}
            </Button>
          )}
          <Link href="/team" className="text-accent hover:underline self-center">
            {t.backToList}
          </Link>
        </div>
      </div>,
    );
  }

  const name = member.displayName || member.username;
  const monogram = (name || "?").trim().charAt(0).toUpperCase();
  const roleLabel = targetIsOwner
    ? tAdmin.role.owner
    : levelLabel(member.permissions) ?? tAdmin.role.staff;
  const leaveStatusLabel = {
    pending: t.leavePending,
    approved: t.leaveApproved,
    rejected: t.leaveRejected,
  } as const;

  return shell(
    <>
      <div className="space-y-6">
        {/* Breadcrumb */}
        <nav className="text-sm text-text-secondary flex items-center gap-1">
          <Link href="/team" className="hover:text-accent">
            {dict.app.team.pageTitle.manager}
          </Link>
          <ChevronRight className="w-4 h-4 rtl:rotate-180" />
          <span className="text-text-primary" dir="auto">
            {name}
          </span>
        </nav>

        {/* Header card */}
        <div className="bg-white rounded-2xl border border-border p-5 flex flex-col md:flex-row gap-4 md:items-center">
          <div className="w-16 h-16 rounded-full border border-border bg-bg-main text-text-primary flex items-center justify-center text-xl font-bold shrink-0 overflow-hidden">
            {member.profilePhotoPath ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/api/uploads/team/${member.profilePhotoPath.replace(/^\/+/, "")}`}
                alt=""
                className="w-full h-full object-cover"
              />
            ) : (
              <span aria-hidden>{monogram}</span>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl font-bold text-text-primary" dir="auto">
              {name}
            </h1>
            <p className="text-sm text-text-secondary font-mono mt-0.5" dir="ltr">
              {member.loginEmail}
            </p>
            <div className="flex flex-wrap gap-2 mt-2">
              <Badge variant={targetIsOwner ? "sold" : "other"}>{roleLabel}</Badge>
              {member.mustChangePassword && !targetIsOwner && (
                <Badge variant="lowstock">{tAdmin.role.mustChange}</Badge>
              )}
            </div>
            {member.joinedAt && (
              <p className="text-xs text-text-secondary mt-2">
                {t.joinedAt.replace("{date}", formatDate(member.joinedAt, locale))}
              </p>
            )}
          </div>
          {meIsOwner && !targetIsOwner && (
            <div className="flex flex-wrap gap-2 shrink-0">
              <Button variant="secondary" onClick={() => setResetOpen(true)} disabled={busy}>
                <KeyRound className="w-4 h-4 me-1" />
                {t.resetPassword}
              </Button>
              <Button variant="danger" onClick={() => setRemoveOpen(true)} disabled={busy || isSelf}>
                <Trash2 className="w-4 h-4 me-1" />
                {t.remove}
              </Button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Details */}
          <section className="bg-white rounded-2xl border border-border p-5">
            <div className="flex items-center justify-between gap-3 mb-3">
              <h2 className="text-lg font-bold text-text-primary">{t.details}</h2>
              {!targetIsOwner && (
                <Button variant="secondary" size="sm" onClick={() => setDetailsOpen(true)}>
                  <Pencil className="w-4 h-4 me-1" />
                  {t.editDetails}
                </Button>
              )}
            </div>
            <dl className="divide-y divide-border text-sm">
              <InfoRow icon={<Phone className="w-4 h-4" />} label={t.phone} value={member.phone} ltr />
              <InfoRow
                icon={<IdentificationCard className="w-4 h-4" />}
                label={t.nationalId}
                value={member.nationalId}
                ltr
              />
              <InfoRow icon={<MapPin className="w-4 h-4" />} label={t.address} value={member.address} />
            </dl>
          </section>

          {/* Level & permissions */}
          <section className="bg-white rounded-2xl border border-border p-5">
            <h2 className="text-lg font-bold text-text-primary mb-3">{t.permissions}</h2>
            {targetIsOwner ? (
              <p className="text-sm text-text-secondary">{t.ownerAllPermissions}</p>
            ) : (
              <div className="space-y-3">
                {!meIsOwner && <p className="text-sm text-text-secondary">{t.permissionsOwnerOnly}</p>}
                {meIsOwner && isSelf && <p className="text-sm text-text-secondary">{t.selfPermissions}</p>}
                <LevelPicker
                  value={effectivePerms}
                  onChange={setPerms}
                  disabled={savingPerms || isSelf || !meIsOwner}
                />
                {meIsOwner && permsDirty && (
                  <div className="flex justify-end">
                    <Button size="sm" onClick={savePerms} loading={savingPerms}>
                      <Save className="w-4 h-4 me-1" />
                      {t.savePermissions}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Pay — owner only, like CompensationEditor */}
        {!targetIsOwner && (
          <section>
            <h2 className="text-lg font-bold text-text-primary mb-3">{t.compensation}</h2>
            {meIsOwner ? (
              <div className="bg-white rounded-2xl border border-border overflow-hidden">
                <CompensationMemberRow
                  member={{
                    userId: member.userId,
                    username: member.username,
                    displayName: member.displayName,
                    role: member.role,
                  }}
                  isOpen={compOpen}
                  onToggle={() => setCompOpen((v) => !v)}
                  onToast={setToast}
                />
              </div>
            ) : (
              <p className="text-sm text-text-secondary">{t.compensationOwnerOnly}</p>
            )}
          </section>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Attendance this month */}
          {!targetIsOwner && (
            <section className="bg-white rounded-2xl border border-border p-5">
              <h2 className="text-lg font-bold text-text-primary mb-3">{t.attendanceMonth}</h2>
              {monthly.status === "loading" ? (
                <div className="space-y-2">
                  <Skeleton className="h-16 w-full" />
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
              ) : monthly.status === "error" ? (
                <p className="text-sm text-danger">{t.attendanceFailed}</p>
              ) : !monthly.row || monthly.row.shifts.length === 0 ? (
                <p className="text-sm text-text-secondary">{t.noShifts}</p>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-2">
                    <MiniStat
                      label={t.hoursTotal}
                      value={t.hoursShort.replace("{h}", monthly.row.totals.hoursTotal.toFixed(1))}
                    />
                    <MiniStat label={t.daysWorked} value={String(monthly.row.totals.daysWorked)} />
                    <MiniStat
                      label={t.expected}
                      value={t.hoursShort.replace("{h}", String(monthly.row.totals.expectedHours))}
                    />
                  </div>
                  {monthly.row.totals.reviewCount > 0 && (
                    <Badge variant="lowstock">
                      {t.review.replace("{n}", String(monthly.row.totals.reviewCount))}
                    </Badge>
                  )}
                  <ul className="divide-y divide-border text-sm">
                    {[...monthly.row.shifts]
                      .reverse()
                      .slice(0, 7)
                      .map((s) => (
                        <li key={`${s.date}-${s.checkInAt}`} className="flex items-center gap-2 py-2">
                          <Calendar className="w-4 h-4 text-text-secondary shrink-0" />
                          <span className="flex-1">{formatDate(s.date, locale)}</span>
                          <Clock className="w-4 h-4 text-text-secondary shrink-0" />
                          <span dir="ltr" className="text-text-secondary">
                            {formatTime(s.checkInAt, locale)} –{" "}
                            {s.checkOutAt ? formatTime(s.checkOutAt, locale) : t.open}
                          </span>
                          <span
                            className={cn(
                              "w-14 text-end font-medium",
                              s.requiresReview ? "text-orange-700" : "text-text-primary",
                            )}
                          >
                            {t.hoursShort.replace("{h}", s.hours.toFixed(1))}
                          </span>
                        </li>
                      ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          {/* Leave summary */}
          <section className="bg-white rounded-2xl border border-border p-5">
            <h2 className="text-lg font-bold text-text-primary mb-3">{t.leaveSummary}</h2>
            {leavesLoading ? (
              <Skeleton className="h-16 w-full" />
            ) : memberLeave.length === 0 ? (
              <p className="text-sm text-text-secondary">{t.noLeave}</p>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-2">
                  {(["pending", "approved", "rejected"] as const).map((s) => (
                    <MiniStat
                      key={s}
                      label={leaveStatusLabel[s]}
                      value={String(memberLeave.filter((l) => l.status === s).length)}
                    />
                  ))}
                </div>
                <ul className="divide-y divide-border text-sm">
                  {memberLeave.slice(0, 5).map((l) => (
                    <li key={l.id} className="flex items-center gap-2 py-2">
                      <Calendar className="w-4 h-4 text-text-secondary shrink-0" />
                      <span className="flex-1">
                        {formatDate(l.startDate, locale)} – {formatDate(l.endDate, locale)}
                      </span>
                      <Badge
                        variant={
                          l.status === "approved"
                            ? "sold"
                            : l.status === "rejected"
                              ? "outofstock"
                              : "lowstock"
                        }
                      >
                        {leaveStatusLabel[l.status]}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>
      </div>

      <EmployeeFormModal
        isOpen={detailsOpen}
        member={{
          userId: member.userId,
          username: member.username,
          displayName: member.displayName,
          permissions: member.permissions,
          phone: member.phone,
          nationalId: member.nationalId,
          address: member.address,
          profilePhotoPath: member.profilePhotoPath,
          idPhotoPath: member.idPhotoPath,
          branchId: member.branchId,
        }}
        slug={slug}
        onClose={() => setDetailsOpen(false)}
        onSaved={async () => {
          setToast({ type: "success", message: tAdmin.toast.edited });
          await refresh();
        }}
        onToast={setToast}
      />
      <ResetPasswordModal
        target={resetOpen ? member : null}
        value={newPassword}
        onChange={setNewPassword}
        onConfirm={confirmReset}
        onCancel={() => {
          setResetOpen(false);
          setNewPassword("");
        }}
        busy={busy}
      />
      <DeleteMemberModal
        target={removeOpen ? member : null}
        onConfirm={confirmRemove}
        onCancel={() => setRemoveOpen(false)}
        busy={busy}
      />
      <CredentialsModal creds={creds} onClose={() => setCreds(null)} />

      {toast && <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />}
    </>,
    name,
  );
}

function InfoRow({
  icon,
  label,
  value,
  ltr,
}: {
  icon: React.ReactNode;
  label: string;
  value: string | null;
  ltr?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <dt className="flex items-center gap-2 text-text-secondary">
        {icon}
        {label}
      </dt>
      <dd className="font-medium text-text-primary text-end" dir={ltr && value ? "ltr" : "auto"}>
        {value || "—"}
      </dd>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-xs text-text-secondary">{label}</p>
      <p className="text-lg font-bold text-text-primary mt-0.5">{value}</p>
    </div>
  );
}
