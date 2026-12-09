"use client";

import {
  Archive,
  CalendarClock,
  Check,
  Coins,
  ExternalLink,
  FolderPlus,
  Globe2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Star,
} from "lucide-react";
import type { TenderNotice } from "@/lib/api";
import { getCpvLabel, UI_TEXT, type Lang } from "@/lib/i18n";

interface Props {
  lang: Lang;
  tender: TenderNotice;
  isEnriching?: boolean;
  onStatusChange: (id: number, status: string) => void;
  onCreateWorkspace: (tender: TenderNotice) => void;
  onRefreshAi?: (id: number) => void;
}

function formatAmount(lang: Lang, amount?: number | null, currency = "EUR"): string {
  const t = UI_TEXT[lang];
  if (amount == null || amount <= 0) {
    return t.amountUnpublished;
  }
  const locale = lang === "fr" ? "fr-FR" : "en-GB";
  return `${Math.round(amount).toLocaleString(locale)} ${currency} ${t.amountHt}`;
}

export function GoNoGoCard({
  lang,
  tender,
  isEnriching = false,
  onStatusChange,
  onCreateWorkspace,
  onRefreshAi,
}: Props) {
  const t = UI_TEXT[lang];
  const score = tender.go_no_go_score ?? 0;
  const badgeColor =
    score >= 75
      ? "bg-emerald-100 text-emerald-800 border-emerald-300"
      : score >= 55
        ? "bg-amber-100 text-amber-800 border-amber-300"
        : "bg-rose-100 text-rose-800 border-rose-300";

  const isFrance = tender.region === "FR";
  const daysLeft = tender.days_remaining;
  const deadlineUrgent = daysLeft !== null && daysLeft !== undefined && daysLeft <= 10;
  const isFav =
    tender.status === "shortlisted" ||
    tender.status === "in_progress" ||
    tender.status === "completed" ||
    tender.status === "ignored";
  const isPassed = tender.status === "seen" || tender.status === "rejected";
  const effectiveStatus =
    tender.workspace_stage === "submitted" || tender.status === "completed"
      ? "completed"
      : tender.workspace_stage === "rejected" || tender.status === "rejected"
        ? "rejected"
        : tender.status;
  const isExpired = daysLeft !== null && daysLeft !== undefined && daysLeft < 0;
  const isLocked =
    effectiveStatus === "completed" ||
    effectiveStatus === "rejected" ||
    (tender.has_workspace && isExpired);

  const tr = lang === "en" ? tender.translations?.en : undefined;
  const displayTitle = tr?.title || tender.title;
  const displayBuyer = tr?.buyer_name || tender.buyer_name;
  const displayProcedure = tr?.procedure_type || tender.procedure_type;
  const displayGoNoGo =
    tr?.go_no_go_summary && tr.go_no_go_summary.length > 0
      ? tr.go_no_go_summary
      : tender.go_no_go_summary;
  const aiSummary = tender.ai_summary?.[lang];

  return (
    <div
      className={`rounded-xl border bg-white p-5 shadow-sm transition ${
        isFav
          ? "border-amber-300 ring-1 ring-amber-200"
          : isPassed
            ? "border-slate-200 opacity-85"
            : "border-slate-200 hover:border-slate-300"
      }`}
    >
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left column: Tender details, score, and actions */}
        <div className="flex flex-col justify-between lg:col-span-7">
          <div>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-[240px] flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold ${
                      isFrance
                        ? "bg-blue-100 text-blue-800"
                        : "bg-indigo-100 text-indigo-800"
                    }`}
                  >
                    <Globe2 className="h-3 w-3" />
                    {isFrance ? "France" : `${lang === "en" ? "EU" : "UE"} (${tender.country})`} • {tender.source}
                  </span>

                  <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-slate-700">
                    {tender.boamp_id}
                  </span>

                  {tender.department && isFrance && (
                    <span className="rounded bg-blue-50 px-2 py-0.5 font-medium text-blue-700">
                      Dept. {tender.department}
                    </span>
                  )}

                  {displayProcedure && (
                    <span className="rounded bg-slate-100 px-2 py-0.5">
                      {displayProcedure}
                    </span>
                  )}

                  {tender.cpv_codes?.slice(0, 2).map((cpv) => {
                    const lbl = getCpvLabel(cpv, lang);
                    return (
                      <span
                        key={cpv}
                        title={lbl}
                        className="rounded bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-600"
                      >
                        CPV {cpv}{lbl ? ` • ${lbl}` : ""}
                      </span>
                    );
                  })}

                  {isPassed && (
                    <span className="rounded bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                      ⏭️ {t.passBadge}
                    </span>
                  )}
                  {tender.has_workspace && (
                    <span className="rounded bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-800">
                      📁 {t.dceOpenedBadge}
                    </span>
                  )}
                </div>

                <h3 className="text-base font-semibold text-slate-900" title={tender.title}>
                  {displayTitle}
                </h3>

                <p className="text-sm text-slate-600">
                  {t.buyer} :{" "}
                  <span className="font-medium text-slate-800">
                    {displayBuyer || t.unspecified}
                  </span>
                </p>

                <div className="flex flex-wrap items-center gap-2.5 pt-1 text-xs">
                  <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2.5 py-1 font-medium text-slate-700">
                    🗞️ {t.postedLabel} :{" "}
                    <strong>
                      {tender.publication_date
                        ? new Date(tender.publication_date).toLocaleDateString(
                            lang === "fr" ? "fr-FR" : "en-GB"
                          )
                        : t.unspecified}
                    </strong>
                  </span>

                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                      deadlineUrgent
                        ? "bg-rose-50 text-rose-800 border border-rose-200"
                        : "bg-slate-100 text-slate-800"
                    }`}
                  >
                    <CalendarClock className="h-3.5 w-3.5" />
                    {t.deadline} :{" "}
                    <strong>
                      {tender.deadline_date
                        ? new Date(tender.deadline_date).toLocaleDateString(
                            lang === "fr" ? "fr-FR" : "en-GB"
                          )
                        : t.checkDceDeadline}
                    </strong>
                    {daysLeft !== null && daysLeft !== undefined && (
                      <span className="ml-1 font-bold">
                        ({daysLeft >= 0 ? `${t.daysPrefix}${daysLeft}` : t.expired})
                      </span>
                    )}
                  </span>

                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-medium text-emerald-900">
                    <Coins className="h-3.5 w-3.5 text-emerald-700" />
                    {t.targetAmount} :{" "}
                    <strong>{formatAmount(lang, tender.estimated_amount, tender.currency)}</strong>
                  </span>
                </div>
              </div>

              <div className={`rounded-lg border px-3 py-2 text-center ${badgeColor}`}>
                <div className="text-[11px] font-medium uppercase tracking-wider">{t.suitability}</div>
                <div className="text-xl font-bold">{score}/100</div>
              </div>
            </div>

            {displayGoNoGo?.length > 0 && (
              <ul className="mt-3 space-y-1 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
                {displayGoNoGo.map((bullet, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-600" />
                    <span>{bullet}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
            <span className="text-[11px] text-slate-400">{tender.attribution}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {isFav && (
                <select
                  value={effectiveStatus}
                  disabled={isLocked}
                  onChange={(e) => !isLocked && onStatusChange(tender.id, e.target.value)}
                  className="rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs font-semibold text-amber-900 disabled:cursor-not-allowed disabled:opacity-70"
                >
                  <option value="shortlisted">{t.favPending}</option>
                  <option value="in_progress">{t.favInProgress}</option>
                  <option value="completed">{t.favCompleted}</option>
                  <option value="ignored">{t.favIgnored}</option>
                  <option value="rejected">{t.favRejected}</option>
                </select>
              )}
              <button
                type="button"
                disabled={isLocked}
                onClick={() => !isLocked && onStatusChange(tender.id, isFav ? "seen" : "shortlisted")}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${
                  isFav
                    ? "border-amber-500 bg-amber-500 text-white hover:bg-amber-600"
                    : "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100"
                }`}
              >
                <Star className={`h-3.5 w-3.5 ${isFav ? "fill-current" : ""}`} />
                {isFav ? t.favActive : t.favInactive}
              </button>

              <button
                type="button"
                disabled={isLocked}
                onClick={() => !isLocked && onStatusChange(tender.id, isPassed ? "new" : "seen")}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isPassed ? <RotateCcw className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
                {isPassed ? t.unpass : t.markPass}
              </button>

              {tender.boamp_url && (
                <a
                  href={tender.boamp_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  {tender.source === "TED" ? t.viewTed : t.viewBoamp}
                </a>
              )}

              {tender.status !== "archived" && (
                <button
                  type="button"
                  onClick={() => onStatusChange(tender.id, "archived")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
                >
                  <Archive className="h-3.5 w-3.5" />
                  {t.archive}
                </button>
              )}
              <button
                type="button"
                onClick={() => onCreateWorkspace(tender)}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                {t.openDce}
              </button>
            </div>
          </div>
        </div>

        {/* Right column: AI Summary & Details */}
        <div className="flex flex-col justify-between rounded-lg border border-indigo-100 bg-gradient-to-br from-slate-50 to-indigo-50/40 p-4 lg:col-span-5">
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-indigo-900">
                <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
                {t.aiSummaryTitle}
              </span>
              <div className="flex items-center gap-1.5">
                {lang === "en" && tr?.title && (
                  <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                    {t.translatedBadge}
                  </span>
                )}
                {onRefreshAi && (
                  <button
                    type="button"
                    disabled={isEnriching}
                    onClick={() => onRefreshAi(tender.id)}
                    title={t.refreshAiBtn}
                    className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-2.5 w-2.5 ${isEnriching ? "animate-spin" : ""}`} />
                    {t.refreshAiBtn}
                  </button>
                )}
              </div>
            </div>

            {aiSummary ? (
              <div className="space-y-2.5">
                <p className="text-xs leading-relaxed text-slate-800">
                  {aiSummary.overview}
                </p>

                {aiSummary.actual_work && (
                  <div className="rounded-md border border-indigo-100 bg-white/80 p-2.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-800">
                      {t.actualWorkLabel}
                    </div>
                    <p className="mt-0.5 text-xs leading-relaxed text-slate-700">
                      {aiSummary.actual_work}
                    </p>
                  </div>
                )}

                {aiSummary.suitability_analysis && (() => {
                  const rawRating = aiSummary.suitability_rating;
                  const rating =
                    typeof rawRating === "number" && Number.isFinite(rawRating)
                      ? Math.min(5, Math.max(1, Math.round(rawRating)))
                      : tender.go_no_go_score != null
                        ? Math.min(5, Math.max(1, Math.round(tender.go_no_go_score / 20)))
                        : null;
                  const ratingBadgeClass =
                    rating !== null && rating >= 4
                      ? "border-emerald-300 bg-emerald-100 text-emerald-900"
                      : rating === 3
                        ? "border-amber-300 bg-amber-100 text-amber-900"
                        : "border-rose-300 bg-rose-100 text-rose-900";
                  return (
                    <div className="rounded-md border border-emerald-200/80 bg-emerald-50/60 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                          {t.suitabilityLabel}
                        </span>
                        {rating !== null && (
                          <span
                            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-bold ${ratingBadgeClass}`}
                          >
                            <span>{rating}/5</span>
                            <span aria-hidden="true">
                              {"★".repeat(rating)}
                              {"☆".repeat(5 - rating)}
                            </span>
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs leading-relaxed text-emerald-950">
                        {aiSummary.suitability_analysis}
                      </p>
                    </div>
                  );
                })()}

                {aiSummary.key_points && aiSummary.key_points.length > 0 && (
                  <ul className="space-y-1 border-t border-indigo-100/80 pt-2 text-xs text-slate-700">
                    {aiSummary.key_points.map((pt, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500" />
                        <span>{pt}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : isEnriching ? (
              <div className="space-y-2 py-2">
                <div className="flex items-center gap-2 text-xs font-medium text-indigo-700">
                  <span className="h-2 w-2 animate-ping rounded-full bg-indigo-500" />
                  {t.aiSummaryLoading}
                </div>
                <div className="h-3 w-full animate-pulse rounded bg-indigo-100/70" />
                <div className="h-3 w-5/6 animate-pulse rounded bg-indigo-100/70" />
                <div className="h-3 w-2/3 animate-pulse rounded bg-indigo-100/70" />
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-slate-500">
                {t.aiSummaryEmpty}
              </p>
            )}
          </div>

          {(tr?.description || tender.description) && (
            <details className="mt-3 border-t border-indigo-100/80 pt-2 text-xs text-slate-600">
              <summary className="cursor-pointer font-medium text-indigo-700 hover:text-indigo-900">
                {t.aiSummaryFullText}
              </summary>
              <p className="mt-2 max-h-44 overflow-y-auto whitespace-pre-line rounded bg-white/80 p-2 text-[11px] leading-relaxed text-slate-600">
                {lang === "en" && tr?.description ? tr.description : tender.description}
              </p>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
