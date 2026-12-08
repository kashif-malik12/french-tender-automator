"use client";

import { CalendarClock, Coins, Globe2, Star } from "lucide-react";
import type { TenderNotice } from "@/lib/api";
import { UI_TEXT, type Lang } from "@/lib/i18n";

interface Props {
  lang: Lang;
  tender: TenderNotice;
  onExpand: (tender: TenderNotice) => void;
  onStatusChange: (id: number, status: string) => void;
  onUnfavorite: (id: number) => void;
}

export function FavoriteTile({ lang, tender, onExpand, onStatusChange, onUnfavorite }: Props) {
  const t = UI_TEXT[lang];
  const locale = lang === "fr" ? "fr-FR" : "en-GB";
  const isFrance = tender.region === "FR";
  const score = tender.go_no_go_score ?? 0;
  const daysLeft = tender.days_remaining;
  const isUrgent = daysLeft !== null && daysLeft !== undefined && daysLeft >= 0 && daysLeft <= 7;

  const tr = lang === "en" ? tender.translations?.en : undefined;
  const displayTitle = tr?.title || tender.title;
  const displayBuyer = tr?.buyer_name || tender.buyer_name;
  const aiSummary = tender.ai_summary?.[lang];
  const rawRating = aiSummary?.suitability_rating;
  const rating =
    typeof rawRating === "number" && Number.isFinite(rawRating)
      ? Math.min(5, Math.max(1, Math.round(rawRating)))
      : tender.go_no_go_score != null
        ? Math.min(5, Math.max(1, Math.round(tender.go_no_go_score / 20)))
        : null;

  const scoreColor =
    score >= 75
      ? "bg-emerald-100 text-emerald-800"
      : score >= 55
        ? "bg-amber-100 text-amber-800"
        : "bg-rose-100 text-rose-800";

  const amountText =
    tender.estimated_amount != null && tender.estimated_amount > 0
      ? `${Math.round(tender.estimated_amount).toLocaleString(locale)} ${tender.currency || "EUR"}`
      : lang === "fr"
        ? "Montant n.c."
        : "Unpublished";

  const deadlineText = tender.deadline_date
    ? new Date(tender.deadline_date).toLocaleDateString(locale)
    : lang === "fr"
      ? "Date n.c."
      : "No date";

  const effectiveStatus =
    tender.workspace_stage === "submitted" || tender.status === "completed"
      ? "completed"
      : tender.workspace_stage === "rejected" || tender.status === "rejected"
        ? "rejected"
        : tender.status;
  const isExpired = daysLeft !== null && daysLeft !== undefined && daysLeft < 0;
  const isLocked = effectiveStatus === "completed" || effectiveStatus === "rejected" || isExpired;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onExpand(tender)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onExpand(tender);
        }
      }}
      className={`group flex cursor-pointer flex-col justify-between gap-2.5 rounded-xl border bg-white p-3.5 text-left shadow-sm transition hover:shadow-md ${
        tender.status === "ignored" ? "opacity-70 " : ""
      }${
        isUrgent
          ? "border-rose-300 ring-1 ring-rose-100 hover:border-rose-400"
          : "border-amber-200 hover:border-amber-400"
      }`}
    >
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-start justify-between gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <span
              className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                isFrance ? "bg-blue-100 text-blue-800" : "bg-indigo-100 text-indigo-800"
              }`}
            >
              <Globe2 className="h-2.5 w-2.5" />
              {isFrance ? "FR" : tender.country}
            </span>
            {tender.department && isFrance && (
              <span className="truncate rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
                {tender.department}
              </span>
            )}
            {tender.portal_code && (
              <span className="shrink-0 rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                {tender.portal_code}
              </span>
            )}
            {(tender.has_workspace || tender.workspace_stage) && (() => {
              const st = tender.workspace_stage || "upload_dce";
              const stageMap: Record<string, { en: string; fr: string; cls: string }> = {
                upload_dce: { en: "1. DCE", fr: "1. DCE", cls: "bg-slate-100 text-slate-700" },
                go_no_go: { en: "2. GO/NO-GO", fr: "2. GO/NO-GO", cls: "bg-amber-100 text-amber-800" },
                documents: { en: "3. Docs", fr: "3. Pièces", cls: "bg-blue-100 text-blue-800" },
                response: { en: "4. Response", fr: "4. Réponse", cls: "bg-blue-100 text-blue-800" },
                pricing: { en: "5. Pricing", fr: "5. Prix", cls: "bg-indigo-100 text-indigo-800" },
                submit: { en: "6. Submit", fr: "6. Dépôt", cls: "bg-indigo-100 text-indigo-800" },
                submitted: { en: "✓ Submitted", fr: "✓ Déposé", cls: "bg-emerald-100 text-emerald-800" },
                rejected: { en: "NO-GO", fr: "NO-GO", cls: "bg-rose-100 text-rose-800" },
              };
              const info = stageMap[st] || stageMap.upload_dce;
              return (
                <span
                  title={t.dceOpenedBadge}
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${info.cls}`}
                >
                  {lang === "fr" ? info.fr : info.en}
                </span>
              );
            })()}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {rating !== null && (
              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                {rating}/5★
              </span>
            )}
            <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${scoreColor}`}>
              {score}%
            </span>
            <button
              type="button"
              disabled={isLocked}
              title={t.favActive}
              onClick={(e) => {
                e.stopPropagation();
                if (!isLocked) onUnfavorite(tender.id);
              }}
              className="rounded p-0.5 text-amber-500 hover:bg-amber-50 hover:text-amber-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Star className="h-3.5 w-3.5 fill-amber-400" />
            </button>
          </div>
        </div>

        <h4 className="line-clamp-2 text-xs font-bold leading-snug text-slate-900 group-hover:text-blue-700">
          {displayTitle}
        </h4>

        {displayBuyer && (
          <p className="truncate text-[11px] text-slate-500">{displayBuyer}</p>
        )}
      </div>

      <div className="space-y-2 border-t border-slate-100 pt-2 text-[11px]">
        <div className="flex items-center justify-between gap-2">
          <span
            className={`inline-flex items-center gap-1 font-semibold ${
              isUrgent ? "text-rose-700" : "text-slate-600"
            }`}
          >
            <CalendarClock className="h-3 w-3 shrink-0" />
            {daysLeft !== null && daysLeft !== undefined
              ? `${t.daysPrefix}${daysLeft}`
              : deadlineText}
            {daysLeft !== null && daysLeft !== undefined && (
              <span className="font-normal text-slate-400">({deadlineText})</span>
            )}
          </span>

          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-slate-700">
            <Coins className="h-3 w-3 text-slate-400" />
            {amountText}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <select
            value={effectiveStatus}
            disabled={isLocked}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              e.stopPropagation();
              if (!isLocked) onStatusChange(tender.id, e.target.value);
            }}
            className={`w-full rounded border px-1.5 py-0.5 text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-75 ${
              effectiveStatus === "completed"
                ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                : effectiveStatus === "rejected"
                  ? "border-rose-300 bg-rose-50 text-rose-800"
                  : effectiveStatus === "in_progress"
                    ? "border-blue-300 bg-blue-50 text-blue-800"
                    : effectiveStatus === "ignored"
                      ? "border-slate-300 bg-slate-100 text-slate-600"
                      : "border-amber-300 bg-amber-50 text-amber-800"
            }`}
          >
            <option value="shortlisted">{t.favPending}</option>
            <option value="in_progress">{t.favInProgress}</option>
            <option value="completed">{t.favCompleted}</option>
            <option value="ignored">{t.favIgnored}</option>
            <option value="rejected">{t.favRejected}</option>
          </select>
        </div>
      </div>
    </div>
  );
}
