"use client";

import { useEffect, useState } from "react";
import { CalendarClock, ExternalLink, FileUp, Loader2, Lock, Plus } from "lucide-react";
import {
  apiDownloadBlob,
  apiFetch,
  type TenderNotice,
  type TenderWorkspace,
} from "@/lib/api";
import { UI_TEXT, type Lang } from "@/lib/i18n";
import { ComplianceChecklist } from "./ComplianceChecklist";
import { SectionEditor } from "./SectionEditor";
import { ResponseWorkflow } from "./ResponseWorkflow";

interface Props {
  lang: Lang;
  activeWorkspaceId: number | null;
  onSelectWorkspace: (id: number) => void;
}

function getWorkspaceStageNum(ws: TenderWorkspace): 1 | 2 | 3 | 4 | 5 | 6 {
  const flow = ws.response_workflow || {};
  if (flow.submission || flow.price_approved) return 6;
  if (flow.drafts_approved) return 5;
  if (flow.requirements_reviewed) return 4;
  if (flow.decision === "approve") return 3;
  if (ws.dce_files.length > 0) return 2;
  return 1;
}

function getWorkspaceStage(
  ws: TenderWorkspace,
  lang: Lang
): { label: string; tone: string } {
  const flow = ws.response_workflow || {};
  const t = (en: string, fr: string) => (lang === "fr" ? fr : en);
  if (flow.submission || ws.tender_status === "completed") {
    return {
      label: t("Completed / Submitted", "Terminé / Déposé"),
      tone: "bg-emerald-100 text-emerald-900 border-emerald-300",
    };
  }
  if (ws.is_expired) {
    return {
      label: t("Expired", "Expiré"),
      tone: "bg-rose-100 text-rose-900 border-rose-300",
    };
  }
  if (flow.decision === "reject") {
    return {
      label: t("NO-GO (Rejected)", "NO-GO (Rejeté)"),
      tone: "bg-rose-100 text-rose-900 border-rose-300",
    };
  }
  if (flow.price_approved) {
    return {
      label: t("Stage 6: Validate & Submit", "Étape 6 : Valider & Déposer"),
      tone: "bg-indigo-100 text-indigo-900 border-indigo-300",
    };
  }
  if (flow.drafts_approved) {
    return {
      label: t("Stage 5: Pricing", "Étape 5 : Prix"),
      tone: "bg-indigo-100 text-indigo-900 border-indigo-300",
    };
  }
  if (flow.requirements_reviewed) {
    return {
      label: t("Stage 4: Prepare Response", "Étape 4 : Préparer la réponse"),
      tone: "bg-blue-100 text-blue-900 border-blue-300",
    };
  }
  if (flow.decision === "approve") {
    return {
      label: t("Stage 3: Required Documents", "Étape 3 : Pièces requises"),
      tone: "bg-blue-100 text-blue-900 border-blue-300",
    };
  }
  if (ws.dce_files.length > 0) {
    return {
      label: t("Stage 2: GO / NO-GO", "Étape 2 : GO / NO-GO"),
      tone: "bg-amber-100 text-amber-900 border-amber-300",
    };
  }
  return {
    label: t("Stage 1: Upload DCE", "Étape 1 : Importer DCE"),
    tone: "bg-slate-100 text-slate-800 border-slate-300",
  };
}

function formatWorkspaceDeadline(ws: TenderWorkspace, lang: Lang): string | null {
  if (ws.deadline_date) {
    const locale = lang === "fr" ? "fr-FR" : "en-GB";
    const dateStr = new Date(ws.deadline_date).toLocaleDateString(locale);
    const prefix = lang === "fr" ? "J-" : "D-";
    if (ws.days_remaining !== null && ws.days_remaining !== undefined) {
      return ws.days_remaining >= 0
        ? `${dateStr} (${prefix}${ws.days_remaining})`
        : `${dateStr} (${lang === "fr" ? "Expiré" : "Expired"})`;
    }
    return dateStr;
  }
  return ws.submission_deadline || null;
}

export function WorkspaceView({
  lang,
  activeWorkspaceId,
  onSelectWorkspace,
}: Props) {
  const t = UI_TEXT[lang];
  const [workspaces, setWorkspaces] = useState<TenderWorkspace[]>([]);
  const [current, setCurrent] = useState<TenderWorkspace | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [newBuyer, setNewBuyer] = useState("");
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusKind, setStatusKind] = useState<"info" | "success" | "error">("info");
  const [activeStage, setActiveStage] = useState<1 | 2 | 3 | 4 | 5 | 6>(1);
  const [wsTab, setWsTab] = useState<"IN_PROGRESS" | "EXPIRING_7D" | "COMPLETED" | "EXPIRED" | "REJECTED">("IN_PROGRESS");
  const [stageFilter, setStageFilter] = useState<"ALL" | 1 | 2 | 3 | 4 | 5 | 6>("ALL");

  const isWsCompleted = (ws: TenderWorkspace) =>
    ws.tender_status === "completed" || Boolean(ws.response_workflow?.submission);
  const isWsRejected = (ws: TenderWorkspace) =>
    !isWsCompleted(ws) &&
    (ws.tender_status === "rejected" || ws.response_workflow?.decision === "reject");
  const isWsExpired = (ws: TenderWorkspace) =>
    !isWsCompleted(ws) && !isWsRejected(ws) && Boolean(ws.is_expired);
  const isWsInProgress = (ws: TenderWorkspace) =>
    !isWsCompleted(ws) && !isWsRejected(ws) && !isWsExpired(ws);
  const isWsExpiring7d = (ws: TenderWorkspace) =>
    isWsInProgress(ws) &&
    ws.days_remaining !== null &&
    ws.days_remaining !== undefined &&
    ws.days_remaining >= 0 &&
    ws.days_remaining <= 7;

  const isCurrentLocked = current
    ? isWsCompleted(current) || isWsRejected(current) || isWsExpired(current)
    : false;

  function handleWorkspaceChange(next: TenderWorkspace) {
    setCurrent(next);
    setWorkspaces((prev) => prev.map((w) => (w.id === next.id ? next : w)));
    if (isWsCompleted(next)) setWsTab("COMPLETED");
    else if (isWsRejected(next)) setWsTab("REJECTED");
    else if (isWsExpired(next)) setWsTab("EXPIRED");
  }

  async function refreshList() {
    const list = await apiFetch<TenderWorkspace[]>("/workspaces");
    setWorkspaces(list);
    const targetId = activeWorkspaceId ?? list[0]?.id ?? null;
    if (targetId) {
      const ws = await apiFetch<TenderWorkspace>(`/workspaces/${targetId}`);
      setCurrent(ws);
      if (activeWorkspaceId) {
        if (isWsCompleted(ws)) setWsTab("COMPLETED");
        else if (isWsRejected(ws)) setWsTab("REJECTED");
        else if (isWsExpired(ws)) setWsTab("EXPIRED");
        else setWsTab("IN_PROGRESS");
      }
    }
  }

  useEffect(() => {
    refreshList().catch((e) => setStatusMsg(String(e)));
  }, [activeWorkspaceId]);

  useEffect(() => {
    if (current) {
      setActiveStage(getWorkspaceStageNum(current));
    }
  }, [current?.id]);

  useEffect(() => {
    if (lang !== "en") return;
    const missingNoticeIds = Array.from(
      new Set(
        [...workspaces, ...(current ? [current] : [])]
          .filter((ws) => ws.tender_notice_id && !ws.title_en)
          .map((ws) => ws.tender_notice_id as number)
      )
    );
    if (missingNoticeIds.length === 0) return;

    let cancelled = false;
    apiFetch<TenderNotice[]>("/tenders/enrich", {
      method: "POST",
      body: JSON.stringify({
        tender_ids: missingNoticeIds,
        lang: "en",
        include_translation: true,
        include_summary: false,
      }),
    })
      .then((notices) => {
        if (cancelled) return;
        const byId = new Map(notices.map((n) => [n.id, n]));
        const patchWs = (ws: TenderWorkspace): TenderWorkspace => {
          const n = ws.tender_notice_id ? byId.get(ws.tender_notice_id) : undefined;
          const tr = n?.translations?.en;
          if (!tr) return ws;
          return {
            ...ws,
            title_en: tr.title || ws.title_en,
            buyer_name_en: tr.buyer_name || ws.buyer_name_en,
          };
        };
        setWorkspaces((prev) => prev.map(patchWs));
        setCurrent((prev) => (prev ? patchWs(prev) : prev));
      })
      .catch(() => {
        // Non-fatal fallback to French title
      });

    return () => {
      cancelled = true;
    };
  }, [lang, workspaces.length, current?.id]);

  useEffect(() => {
    if (
      lang !== "en" ||
      !current ||
      current.dce_files.length === 0 ||
      current.response_workflow?.en_translations
    ) {
      return;
    }
    let cancelled = false;
    apiFetch<TenderWorkspace>(`/workspaces/${current.id}/translate-en`, {
      method: "POST",
    })
      .then((updated) => {
        if (!cancelled) setCurrent(updated);
      })
      .catch(() => {
        // Non-fatal fallback to French text
      });
    return () => {
      cancelled = true;
    };
  }, [lang, current?.id, current?.dce_files.length]);

  const enTr = lang === "en" ? current?.response_workflow?.en_translations : undefined;
  const displayWorkspace: TenderWorkspace | null =
    current && enTr
      ? {
          ...current,
          site_visit_details: enTr.site_visit_details || current.site_visit_details,
          evaluation_criteria:
            enTr.evaluation_criteria && enTr.evaluation_criteria.length > 0
              ? enTr.evaluation_criteria
              : current.evaluation_criteria,
          flagged_financial_legal: current.flagged_financial_legal.map((f, idx) => ({
            ...f,
            ...(enTr.flagged_financial_legal?.[idx] || {}),
          })),
          compliance_checklist: current.compliance_checklist.map((item) => {
            const tr = enTr.compliance_checklist?.[item.id];
            return tr ? { ...item, item: tr.item || item.item, notes: tr.notes || item.notes } : item;
          }),
          memoire_sections: current.memoire_sections.map((sec) => {
            const tr = enTr.memoire_sections?.[sec.id];
            return tr
              ? {
                  ...sec,
                  title: tr.title || sec.title,
                  cctp_requirement: tr.cctp_requirement || sec.cctp_requirement,
                  weight_hint: tr.weight_hint || sec.weight_hint,
                }
              : sec;
          }),
          response_workflow: {
            ...current.response_workflow,
            dce_summary: enTr.dce_summary || current.response_workflow?.dce_summary,
          },
        }
      : current;

  async function handleCreateWorkspace(e: React.FormEvent) {
    e.preventDefault();
    if (!newTitle.trim()) return;
    const ws = await apiFetch<TenderWorkspace>("/workspaces", {
      method: "POST",
      body: JSON.stringify({ title: newTitle.trim(), buyer_name: newBuyer.trim() || null }),
    });
    setNewTitle("");
    setNewBuyer("");
    setWorkspaces((prev) => [ws, ...prev]);
    setCurrent(ws);
    onSelectWorkspace(ws.id);
  }

  async function handleDceUpload(e: React.ChangeEvent<HTMLInputElement>, replace = false) {
    if (!current || isCurrentLocked || !e.target.files?.length || uploading) return;
    setUploading(true);
    setStatusMsg(null);
    try {
      const form = new FormData();
      Array.from(e.target.files).forEach((f) => form.append("files", f));
      const updated = await apiFetch<TenderWorkspace>(
        `/workspaces/${current.id}/upload-dce${replace ? "?replace=true" : ""}`,
        { method: "POST", body: form }
      );
      setCurrent(updated);
      setDirty(false);
      setStatusKind("success");
      setStatusMsg(t.dceAnalyzedMsg);
    } catch (err) {
      setStatusKind("error");
      setStatusMsg(String(err));
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }

  function handleToggleChecklist(itemId: string) {
    if (!current || isCurrentLocked) return;
    setDirty(true);
    setCurrent({
      ...current,
      compliance_checklist: current.compliance_checklist.map((item) =>
        item.id === itemId ? { ...item, checked: !item.checked } : item
      ),
    });
  }

  function handleChangeDraft(sectionId: string, nextDraft: string) {
    if (!current || isCurrentLocked) return;
    setDirty(true);
    setCurrent({
      ...current,
      memoire_sections: current.memoire_sections.map((sec) =>
        sec.id === sectionId ? { ...sec, draft_markdown: nextDraft } : sec
      ),
    });
  }

  async function handleSaveWorkspace(silent = false) {
    if (!current || isCurrentLocked) return;
    setSaving(true);
    try {
      const updated = await apiFetch<TenderWorkspace>(`/workspaces/${current.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          compliance_checklist: current.compliance_checklist,
          memoire_sections: current.memoire_sections,
        }),
      });
      setCurrent(updated);
      setDirty(false);
      if (!silent) {
        setStatusKind("success");
        setStatusMsg(t.workspaceSavedMsg);
      }
    } catch (err) {
      setStatusKind("error");
      setStatusMsg(String(err));
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    if (!dirty || !current || uploading || saving) return;
    const timer = setTimeout(() => {
      void handleSaveWorkspace(true);
    }, 1000);
    return () => clearTimeout(timer);
  }, [dirty, current?.compliance_checklist, current?.memoire_sections, uploading]);

  async function handleRegenerate(sectionId: string) {
    if (!current || isCurrentLocked) return;
    setRegeneratingId(sectionId);
    try {
      const updated = await apiFetch<TenderWorkspace>(
        `/workspaces/${current.id}/sections/${sectionId}/regenerate`,
        { method: "POST" }
      );
      setCurrent(updated);
    } finally {
      setRegeneratingId(null);
    }
  }

  async function handleExportDocx() {
    if (!current) return;
    await handleSaveWorkspace();
    const blob = await apiDownloadBlob(`/workspaces/${current.id}/export-docx`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `memoire_technique_${current.id}.docx`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const inProgressWorkspaces = workspaces.filter(isWsInProgress);
  const expiring7dWorkspaces = workspaces.filter(isWsExpiring7d);
  const completedWorkspaces = workspaces.filter(isWsCompleted);
  const expiredWorkspaces = workspaces.filter(isWsExpired);
  const rejectedWorkspaces = workspaces.filter(isWsRejected);
  const tabBaseWorkspaces =
    wsTab === "EXPIRING_7D"
      ? expiring7dWorkspaces
      : wsTab === "COMPLETED"
        ? completedWorkspaces
        : wsTab === "EXPIRED"
          ? expiredWorkspaces
          : wsTab === "REJECTED"
            ? rejectedWorkspaces
            : inProgressWorkspaces;

  const showStageSubFilters = wsTab === "IN_PROGRESS" || wsTab === "EXPIRING_7D";
  const filteredWorkspaces =
    showStageSubFilters && stageFilter !== "ALL"
      ? tabBaseWorkspaces.filter((ws) => getWorkspaceStageNum(ws) === stageFilter)
      : tabBaseWorkspaces;

  useEffect(() => {
    if (filteredWorkspaces.length === 0) {
      if (current && !filteredWorkspaces.some((w) => w.id === current.id)) {
        setCurrent(null);
      }
      return;
    }
    if (!current || !filteredWorkspaces.some((w) => w.id === current.id)) {
      const firstId = filteredWorkspaces[0].id;
      apiFetch<TenderWorkspace>(`/workspaces/${firstId}`)
        .then(setCurrent)
        .catch(() => {});
    }
  }, [wsTab, stageFilter, workspaces.length]);

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 pb-3">
          {(
            [
              { id: "IN_PROGRESS", label: `🚀 ${lang === "fr" ? "En cours" : "In Progress"}`, count: inProgressWorkspaces.length, cls: "bg-blue-700 text-white" },
              { id: "EXPIRING_7D", label: `⏰ ${lang === "fr" ? "Expire ≤ 7 jours" : "Expiring ≤ 7 days"}`, count: expiring7dWorkspaces.length, cls: "bg-amber-600 text-white" },
              { id: "COMPLETED", label: `✅ ${lang === "fr" ? "Terminés" : "Completed"}`, count: completedWorkspaces.length, cls: "bg-emerald-700 text-white" },
              { id: "EXPIRED", label: `⌛ ${lang === "fr" ? "Expirés" : "Expired"}`, count: expiredWorkspaces.length, cls: "bg-rose-700 text-white" },
              { id: "REJECTED", label: `🚫 ${lang === "fr" ? "Rejetés" : "Rejected"}`, count: rejectedWorkspaces.length, cls: "bg-slate-800 text-white" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setWsTab(tab.id);
                setStageFilter("ALL");
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                wsTab === tab.id
                  ? tab.cls
                  : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <span>{tab.label}</span>
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${wsTab === tab.id ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"}`}>
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        {showStageSubFilters && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 pb-3">
            <span className="mr-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {lang === "fr" ? "Étapes :" : "Stages:"}
            </span>
            {(
              [
                { id: "ALL" as const, label: lang === "fr" ? "Toutes" : "All", count: tabBaseWorkspaces.length },
                { id: 1 as const, label: lang === "fr" ? "1. Analyser DCE" : "1. Analyse DCE", count: tabBaseWorkspaces.filter((w) => getWorkspaceStageNum(w) === 1).length },
                { id: 2 as const, label: "2. GO / NO-GO", count: tabBaseWorkspaces.filter((w) => getWorkspaceStageNum(w) === 2).length },
                { id: 3 as const, label: lang === "fr" ? "3. Pièces" : "3. Documents", count: tabBaseWorkspaces.filter((w) => getWorkspaceStageNum(w) === 3).length },
                { id: 4 as const, label: lang === "fr" ? "4. Réponse" : "4. Response", count: tabBaseWorkspaces.filter((w) => getWorkspaceStageNum(w) === 4).length },
                { id: 5 as const, label: lang === "fr" ? "5. Prix" : "5. Pricing", count: tabBaseWorkspaces.filter((w) => getWorkspaceStageNum(w) === 5).length },
                { id: 6 as const, label: lang === "fr" ? "6. Dépôt" : "6. Submit", count: tabBaseWorkspaces.filter((w) => getWorkspaceStageNum(w) === 6).length },
              ]
            ).map((sf) => (
              <button
                key={String(sf.id)}
                type="button"
                onClick={() => setStageFilter(sf.id)}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  stageFilter === sf.id
                    ? "bg-slate-900 text-white"
                    : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                <span>{sf.label}</span>
                <span className={`rounded-full px-1.5 py-0.2 text-[10px] ${stageFilter === sf.id ? "bg-white/20 text-white" : "bg-white text-slate-600 border border-slate-200"}`}>
                  {sf.count}
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              {t.activeWorkspace}
            </label>
            <select
              value={current?.id || ""}
              onChange={(e) => onSelectWorkspace(Number(e.target.value))}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium"
            >
              {filteredWorkspaces.length === 0 && <option value="">{t.noWorkspace}</option>}
              {filteredWorkspaces.map((ws) => {
                const dlText = formatWorkspaceDeadline(ws, lang);
                return (
                  <option key={ws.id} value={ws.id}>
                    {ws.portal_code ? `[${ws.portal_code}] ` : ""}
                    {lang === "en" && ws.title_en ? ws.title_en : ws.title}
                    {ws.reference_code ? ` (${ws.reference_code})` : ""} — [{getWorkspaceStage(ws, lang).label}]
                    {dlText ? ` • ${dlText}` : ""}
                  </option>
                );
              })}
            </select>
          </div>

          <form onSubmit={handleCreateWorkspace} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              placeholder={t.newTitlePlaceholder}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
            />
            <input
              type="text"
              placeholder={t.newBuyerPlaceholder}
              value={newBuyer}
              onChange={(e) => setNewBuyer(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              {t.newWorkspaceBtn}
            </button>
          </form>
        </div>
      </div>

      {current ? (
        <>
          {/* Compact Workspace Title + Stage Badge Header */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  {current.portal_code && (
                    <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-xs font-bold text-white">
                      {current.portal_code}
                    </span>
                  )}
                  <h2 className="text-lg font-bold text-slate-900">
                    {lang === "en" && current.title_en ? current.title_en : current.title}
                  </h2>
                  {(() => {
                    const st = getWorkspaceStage(current, lang);
                    return (
                      <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${st.tone}`}>
                        {st.label}
                      </span>
                    );
                  })()}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>
                    {t.buyer} :{" "}
                    {(lang === "en" && current.buyer_name_en
                      ? current.buyer_name_en
                      : current.buyer_name) || t.unspecified}
                  </span>
                  {current.deadline_date ? (
                    (() => {
                      const daysLeft = current.days_remaining;
                      const isUrgent = daysLeft !== null && daysLeft !== undefined && daysLeft <= 7;
                      const isWarn = daysLeft !== null && daysLeft !== undefined && daysLeft > 7 && daysLeft <= 14;
                      const badgeCls = isUrgent
                        ? "border-rose-200 bg-rose-50 text-rose-800"
                        : isWarn
                          ? "border-amber-200 bg-amber-50 text-amber-800"
                          : "border-slate-200 bg-slate-100 text-slate-800";
                      return (
                        <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium ${badgeCls}`}>
                          <CalendarClock className="h-3.5 w-3.5" />
                          {t.deadline} :{" "}
                          <strong>
                            {new Date(current.deadline_date).toLocaleDateString(
                              lang === "fr" ? "fr-FR" : "en-GB"
                            )}
                          </strong>
                          {daysLeft !== null && daysLeft !== undefined && (
                            <span className="font-bold">
                              ({daysLeft >= 0 ? `${t.daysPrefix}${daysLeft}` : t.expired})
                            </span>
                          )}
                        </span>
                      );
                    })()
                  ) : null}
                  {current.submission_deadline ? (
                    <span>
                      • {t.rcDeadlineLabel}{" "}
                      <strong className="text-slate-800">{current.submission_deadline}</strong>
                    </span>
                  ) : !current.deadline_date ? (
                    <span>
                      • {t.rcDeadlineLabel}{" "}
                      <strong className="text-slate-800">{t.awaitingDce}</strong>
                    </span>
                  ) : null}
                  {current.site_visit_required && (
                    <span className="rounded bg-rose-100 px-2 py-0.5 font-semibold text-rose-800">
                      {t.siteVisitRequired}
                    </span>
                  )}
                </div>
              </div>
              {saving && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {lang === "fr" ? "Enregistrement..." : "Saving..."}
                </span>
              )}
            </div>
            {isCurrentLocked && (
              <div className="mt-3 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {lang === "fr"
                    ? "Dossier verrouillé — Les marchés terminés, expirés ou rejetés sont en lecture seule et ne peuvent plus être modifiés."
                    : "Locked — Completed, expired, or rejected tenders are read-only and locked for further entry or changes."}
                </span>
              </div>
            )}
          </div>

          {/* 6-Step Stage Bar */}
          {(() => {
            const flow = current.response_workflow || {};
            const stages: Array<{ num: 1 | 2 | 3 | 4 | 5 | 6; label: string; done: boolean }> = [
              { num: 1, label: lang === "fr" ? "Analyser DCE" : "Analyse DCE", done: current.dce_files.length > 0 },
              { num: 2, label: "GO / NO-GO", done: flow.decision === "approve" },
              { num: 3, label: lang === "fr" ? "Pièces" : "Documents", done: Boolean(flow.requirements_reviewed) },
              { num: 4, label: lang === "fr" ? "Réponse" : "Response", done: Boolean(flow.drafts_approved) },
              { num: 5, label: lang === "fr" ? "Prix" : "Pricing", done: Boolean(flow.price_approved) },
              { num: 6, label: lang === "fr" ? "Dépôt" : "Submit", done: Boolean(flow.submission) },
            ];
            return (
              <nav className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                {stages.map((st) => {
                  const isActive = activeStage === st.num;
                  return (
                    <button
                      key={st.num}
                      type="button"
                      onClick={() => setActiveStage(st.num)}
                      className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-left text-xs font-semibold transition ${
                        isActive
                          ? "border-blue-500 bg-blue-50 text-blue-950 ring-2 ring-blue-300"
                          : st.done
                            ? "border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100/70"
                            : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      <span
                        className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                          isActive
                            ? "bg-blue-700 text-white"
                            : st.done
                              ? "bg-emerald-600 text-white"
                              : "bg-slate-200 text-slate-700"
                        }`}
                      >
                        {st.done ? "✓" : st.num}
                      </span>
                      <span className="truncate">{st.label}</span>
                    </button>
                  );
                })}
              </nav>
            );
          })()}

          {/* Stage 1 Mini-Page: Analyse DCE */}
          {activeStage === 1 && (
            <div id="dce" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {lang === "fr" ? "Étape 1 : Télécharger & Analyser le DCE" : "Stage 1: Download & Analyse DCE"}
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {lang === "fr"
                      ? "Téléchargez le DCE complet depuis le profil acheteur, puis importez le ZIP ou les fichiers ici."
                      : "Download the complete DCE from the buyer’s portal, then upload the ZIP or files here."}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {current.boamp_url && (
                    <a
                      href={current.boamp_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      {lang === "fr" ? "Télécharger le DCE" : "Download DCE"}
                      {current.source ? ` (${current.source})` : ""}
                    </a>
                  )}
                  <label className={`inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white ${isCurrentLocked ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-blue-700"}`}>
                    {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileUp className="h-3.5 w-3.5" />}
                    {uploading
                      ? t.analyzingDce
                      : current.dce_files.length > 0
                        ? lang === "fr"
                          ? "Réessayer (nouveau DCE)"
                          : "Retry New DCE"
                        : lang === "fr"
                          ? "Analyser le DCE"
                          : "Analyse DCE"}
                    <input
                      type="file"
                      disabled={uploading || isCurrentLocked}
                      multiple
                      accept=".zip,.pdf,.docx,.xlsx,.txt"
                      onChange={(e) => void handleDceUpload(e, current.dce_files.length > 0)}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              {uploading && (
                <div className="flex items-center gap-2.5 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs font-medium text-blue-900">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-700" />
                  <span>
                    {lang === "fr"
                      ? "Analyse du DCE en cours (extraction des pièces, matrice de conformité, rédaction IA)... Tout est enregistré automatiquement à la fin."
                      : "Analyzing DCE files (extracting documents, compliance matrix, AI proposal sections)... Everything is saved automatically when finished."}
                  </span>
                </div>
              )}

              {statusMsg && !uploading && (
                <p
                  className={`rounded-lg border px-3.5 py-2 text-xs font-medium ${
                    statusKind === "success"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                      : statusKind === "error"
                        ? "border-rose-200 bg-rose-50 text-rose-900"
                        : "border-slate-200 bg-slate-100 text-slate-700"
                  }`}
                >
                  {statusMsg}
                </p>
              )}

              {current.dce_files.length > 0 && (() => {
                const totalChars = current.dce_files.reduce(
                  (acc, f) => acc + (typeof f.extracted_chars === "number" ? f.extracted_chars : 0),
                  0
                );
                const dceValid =
                  totalChars > 0 &&
                  (current.compliance_checklist.length > 0 || current.memoire_sections.length > 0);
                return (
                  <details className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs">
                    <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 font-semibold text-slate-700">
                      <span className="inline-flex items-center gap-2">
                        {dceValid ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                            ✓ {lang === "fr" ? "DCE valide" : "DCE Valid"}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                            ⚠ {lang === "fr" ? "DCE incomplet / illisible" : "DCE Incomplete"}
                          </span>
                        )}
                        <span>
                          {lang === "fr"
                            ? `${current.dce_files.length} fichier(s) • ${current.compliance_checklist.length} pièce(s) • ${current.memoire_sections.length} section(s)`
                            : `${current.dce_files.length} file(s) • ${current.compliance_checklist.length} checklist • ${current.memoire_sections.length} section(s)`}
                        </span>
                      </span>
                      <span className="text-[11px] font-normal text-slate-500">
                        {lang === "fr" ? "Voir les fichiers" : "View files"}
                      </span>
                    </summary>
                    <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-slate-200 pt-2.5">
                      {current.dce_files.map((f, i) => (
                        <span
                          key={i}
                          className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700"
                        >
                          <strong className="text-blue-700">[{f.role}]</strong> {f.filename}
                        </span>
                      ))}
                    </div>
                  </details>
                );
              })()}

              {(displayWorkspace?.evaluation_criteria || []).length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {(displayWorkspace?.evaluation_criteria || []).map((c, i) => (
                    <span
                      key={i}
                      className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-800"
                    >
                      {c.name} : {c.weight}
                    </span>
                  ))}
                </div>
              )}

              {current.dce_files.length > 0 && (
                <div className="flex justify-end border-t border-slate-100 pt-3">
                  <button
                    type="button"
                    onClick={() => setActiveStage(2)}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    {lang === "fr" ? "Suivant : GO / NO-GO →" : "Next: GO / NO-GO →"}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Stages 2..6 Mini-Pages */}
          {activeStage >= 2 && (
            <ResponseWorkflow
              key={current.id + ":" + current.dce_files.length}
              workspace={displayWorkspace || current}
              lang={lang}
              activeStage={activeStage}
              locked={isCurrentLocked}
              onStageChange={setActiveStage}
              onChange={handleWorkspaceChange}
              saveEdits={handleSaveWorkspace}
            />
          )}

          {activeStage === 3 && (
            <ComplianceChecklist
              lang={lang}
              checklist={(displayWorkspace || current).compliance_checklist}
              flaggedFinancialLegal={(displayWorkspace || current).flagged_financial_legal}
              locked={isCurrentLocked}
              onToggleItem={handleToggleChecklist}
            />
          )}

          {activeStage === 4 && (
            <div className="space-y-4">
              <h3 className="text-base font-semibold text-slate-900">
                {t.editorHeading} ({current.memoire_sections.length})
              </h3>
              {current.memoire_sections.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
                  {t.emptySections}
                </div>
              ) : (
                (displayWorkspace || current).memoire_sections.map((sec) => (
                  <SectionEditor
                    key={sec.id}
                    lang={lang}
                    section={sec}
                    regenerating={regeneratingId === sec.id}
                    locked={isCurrentLocked}
                    onChangeDraft={handleChangeDraft}
                    onRegenerate={handleRegenerate}
                  />
                ))
              )}
            </div>
          )}
        </>
      ) : (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
          {t.emptyWorkspaceHint}
        </div>
      )}
    </div>
  );
}
