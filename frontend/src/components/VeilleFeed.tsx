"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Archive,
  Building2,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Globe2,
  RefreshCw,
  Save,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { apiFetch, type CompanyProfile, type TenderNotice } from "@/lib/api";
import { getCpvLabel, SERVICE_CPV_CODES, UI_TEXT, type Lang } from "@/lib/i18n";
import { FavoriteTile } from "./FavoriteTile";
import { GoNoGoCard } from "./GoNoGoCard";

export type TriageFilter = "UNSEEN" | "ALL" | "PASS" | "ARCHIVED" | "FAVORITES" | "FAVORITES_7D" | "IN_PROGRESS";

interface Props {
  lang: Lang;
  onOpenWorkspaceForTender: (tender: TenderNotice) => void;
  triageFilter?: TriageFilter;
  onTriageFilterChange?: (next: TriageFilter) => void;
}

type RegionFilter = "ALL" | "FR" | "EU";
type FavStatusFilter = "PENDING" | "OPEN" | "IN_PROGRESS" | "COMPLETED" | "IGNORED" | "EXPIRED" | "REJECTED" | "TOTAL";
type SortMode = "fit" | "post_desc" | "post_asc" | "deadline_asc" | "amount_desc" | "amount_asc";
const PAGE_SIZE = 50;

export function VeilleFeed({
  lang,
  onOpenWorkspaceForTender,
  triageFilter: controlledTriageFilter,
  onTriageFilterChange,
}: Props) {
  const t = UI_TEXT[lang];
  const locale = lang === "fr" ? "fr-FR" : "en-GB";
  const [tenders, setTenders] = useState<TenderNotice[]>([]);
  const [archiveResult, setArchiveResult] = useState<TenderNotice[] | "error" | null>(null);
  const [profile, setProfile] = useState<CompanyProfile | null>(null);
  const lastSyncAt = profile?.last_fr_eu_sync_at;
  const [deptsInput, setDeptsInput] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [cpvInput, setCpvInput] = useState("");
  const [newCpvInput, setNewCpvInput] = useState("");
  const [kwInput, setKwInput] = useState("");
  const [internalTriageFilter, setInternalTriageFilter] = useState<TriageFilter>("UNSEEN");
  const triageFilter = controlledTriageFilter ?? internalTriageFilter;
  const isArchivedTab = triageFilter === "ARCHIVED";
  const archivedTenders = Array.isArray(archiveResult) ? archiveResult : [];
  const setTriageFilter = (next: TriageFilter) => {
    setInternalTriageFilter(next);
    onTriageFilterChange?.(next);
  };
  const [favStatusFilter, setFavStatusFilter] = useState<FavStatusFilter>("PENDING");
  const [regionFilter, setRegionFilter] = useState<RegionFilter>("ALL");
  const [sortMode, setSortMode] = useState<SortMode>("fit");
  const [minScoreFilter, setMinScoreFilter] = useState<number>(50);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [showFilters, setShowFilters] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [enrichingIds, setEnrichingIds] = useState<number[]>([]);
  const [expandedTenderId, setExpandedTenderId] = useState<number | null>(null);
  const lastExpandedPosition = useRef<{ id: number; index: number } | null>(null);
  const [unseenIndex, setUnseenIndex] = useState<number>(0);
  const attemptedEnrichRef = useRef<Set<string>>(new Set());

  async function loadAll(overrideRegion?: RegionFilter, overrideMinScore?: number, history = showHistory) {
    const activeRegion = overrideRegion ?? regionFilter;
    const params = new URLSearchParams({ limit: history ? "500" : "300", only_relevant: String(!history), only_open: String(!history), include_archived: String(history) });
    if (activeRegion !== "ALL") {
      params.set("region", activeRegion);
    }
    if (overrideMinScore !== undefined && !history) {
      params.set("min_score", String(overrideMinScore));
    }

    const [p, list] = await Promise.all([
      apiFetch<CompanyProfile>("/profile"),
      apiFetch<TenderNotice[]>(`/tenders?${params.toString()}`),
    ]);
    setProfile(p);
    setDeptsInput((p.target_departments || []).join(", "));
    setCpvInput((p.target_cpv_codes || []).join(", "));
    setKwInput((p.target_keywords || []).join(", "));
    if (overrideMinScore === undefined) {
      setMinScoreFilter(p.min_suitability_score ?? 50);
    }
    setTenders(list);
  }

  useEffect(() => {
    loadAll().catch((e) => setMessage(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isArchivedTab) return;

    const controller = new AbortController();
    const params = new URLSearchParams({
      status: "archived", limit: "500", only_relevant: "false", only_open: "false",
    });
    if (regionFilter !== "ALL") params.set("region", regionFilter);

    setArchiveResult(null);
    apiFetch<TenderNotice[]>(`/tenders?${params}`, { signal: controller.signal })
      .then((list) => {
        if (!controller.signal.aborted) setArchiveResult(list);
      })
      .catch(() => {
        if (!controller.signal.aborted) setArchiveResult("error");
      });
    return () => controller.abort();
  }, [isArchivedTab, regionFilter]);

  async function handleRegionChange(next: RegionFilter) {
    if (isArchivedTab && next !== regionFilter) setArchiveResult(null);
    setRegionFilter(next);
    setCurrentPage(1);
    await loadAll(next, minScoreFilter);
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!profile) return;
    setSavingProfile(true);
    setMessage(null);
    try {
      const updated = await apiFetch<CompanyProfile>("/profile", {
        method: "PUT",
        body: JSON.stringify({
          ...profile,
          min_suitability_score: minScoreFilter,
          target_departments: deptsInput.split(",").map((s) => s.trim()).filter(Boolean),
          target_cpv_codes: cpvInput.split(",").map((s) => s.trim()).filter(Boolean),
          target_keywords: kwInput.split(",").map((s) => s.trim()).filter(Boolean),
        }),
      });
      setProfile(updated);
      setCurrentPage(1);
      await loadAll(regionFilter, minScoreFilter);
      setMessage(t.profileSaved);
    } catch (err) {
      setMessage(String(err));
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleSyncTenders() {
    setSyncing(true);
    setMessage(null);
    try {
      const res = await apiFetch<{
        fetched: number;
        fr_fetched: number;
        eu_fetched: number;
        inserted: number;
        updated: number;
        filtered_out: number;
        ted_failed: boolean;
      }>("/tenders/sync", {
        method: "POST",
        body: JSON.stringify({ limit: 40, eu_limit: 30, include_eu: true, async_mode: false }),
      });
      setCurrentPage(1);
      await loadAll(regionFilter, minScoreFilter);
      if (res.ted_failed) {
        setMessage(t.syncPartial);
        return;
      }
      setMessage(
        lang === "en"
          ? `FR & EU sync complete: ${res.fr_fetched} France + ${res.eu_fetched} EU analyzed → ${res.inserted} new, ${res.updated} updated (${res.filtered_out} out-of-scope filtered).`
          : `Veille FR & UE terminée : ${res.fr_fetched} France + ${res.eu_fetched} UE analysés → ${res.inserted} nouveaux, ${res.updated} mis à jour (${res.filtered_out} hors périmètre filtrés).`
      );
    } catch (err) {
      setMessage(String(err));
    } finally {
      setSyncing(false);
    }
  }

  function handleOpenWorkspace(tender: TenderNotice) {
    setTenders((prev) =>
      prev.map((item) => (item.id === tender.id ? { ...item, has_workspace: true } : item))
    );
    onOpenWorkspaceForTender(tender);
  }

  async function handleStatusChange(id: number, status: string) {
    const updated = await apiFetch<TenderNotice>(`/tenders/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    if (status === "archived") {
      setTenders((prev) => prev.filter((item) => item.id !== id));
    } else {
      setTenders((prev) => prev.map((item) => (item.id === id ? updated : item)));
      if (archivedTenders.some((item) => item.id === id)) {
        setArchiveResult((prev) => Array.isArray(prev) ? prev.filter((item) => item.id !== id) : prev);
        await loadAll(regionFilter, minScoreFilter);
      }
    }
  }

  const isExpired = (item: TenderNotice) =>
    item.days_remaining !== null && item.days_remaining !== undefined && item.days_remaining < 0;
  const isCompletedItem = (item: TenderNotice) =>
    item.status === "completed" || item.workspace_stage === "submitted";
  const isRejectedItem = (item: TenderNotice) =>
    !isCompletedItem(item) && (item.status === "rejected" || item.workspace_stage === "rejected");
  const isExpiredItem = (item: TenderNotice) =>
    isExpired(item) && !isCompletedItem(item) && !isRejectedItem(item) && item.status !== "ignored";
  const isPendingItem = (item: TenderNotice) =>
    !isCompletedItem(item) && !isRejectedItem(item) && !isExpired(item) && item.status === "shortlisted";
  const isInProgressItem = (item: TenderNotice) =>
    !isCompletedItem(item) && !isRejectedItem(item) && !isExpired(item) && item.status === "in_progress";

  // Unseen = "new"; Favorites = "shortlisted" | "in_progress" | "completed" | "ignored" | "rejected"; Pass = "seen" | "rejected"
  const unseenPool = tenders.filter((item) => item.status === "new");
  const favPool = tenders.filter(
    (item) =>
      item.status === "shortlisted" ||
      item.status === "in_progress" ||
      item.status === "completed" ||
      item.status === "ignored" ||
      item.status === "rejected" ||
      item.workspace_stage === "rejected"
  );
  const favPendingPool = favPool.filter(isPendingItem);
  const favUrgentPool = favPool.filter(
    (item) =>
      item.days_remaining !== null &&
      item.days_remaining !== undefined &&
      item.days_remaining >= 0 &&
      item.days_remaining <= 7
  );
  const favUrgentPendingPool = favUrgentPool.filter(isPendingItem);
  const inProgressPool = tenders.filter(isInProgressItem);
  const passPool = tenders.filter(
    (item) => item.status === "seen" || item.status === "rejected"
  );

  const isFavTab = triageFilter === "FAVORITES" || triageFilter === "FAVORITES_7D";
  const isTileView = isFavTab || triageFilter === "IN_PROGRESS";
  const favBasePool = triageFilter === "FAVORITES_7D" ? favUrgentPool : favPool;

  const visibleTenders = isArchivedTab ? archivedTenders :
    triageFilter === "UNSEEN"
      ? unseenPool
      : triageFilter === "ALL"
        ? tenders
        : triageFilter === "PASS"
          ? passPool
          : triageFilter === "IN_PROGRESS"
            ? inProgressPool
            : favStatusFilter === "OPEN"
              ? favBasePool.filter((i) => isPendingItem(i) || isInProgressItem(i))
              : favStatusFilter === "PENDING"
                ? favBasePool.filter(isPendingItem)
                : favStatusFilter === "IN_PROGRESS"
                  ? favBasePool.filter(isInProgressItem)
                  : favStatusFilter === "COMPLETED"
                    ? favBasePool.filter(isCompletedItem)
                    : favStatusFilter === "IGNORED"
                      ? favBasePool.filter((i) => i.status === "ignored")
                      : favStatusFilter === "EXPIRED"
                        ? favBasePool.filter(isExpiredItem)
                        : favStatusFilter === "REJECTED"
                          ? favBasePool.filter(isRejectedItem)
                          : favBasePool;

  const sortedVisible = [...visibleTenders].sort((a, b) => {
    if (sortMode === "post_desc") {
      return (b.publication_date || "").localeCompare(a.publication_date || "");
    }
    if (sortMode === "post_asc") {
      return (a.publication_date || "9999").localeCompare(b.publication_date || "9999");
    }
    if (sortMode === "deadline_asc") {
      return (a.deadline_date || "9999").localeCompare(b.deadline_date || "9999");
    }
    if (sortMode === "amount_desc") {
      return (b.estimated_amount ?? -1) - (a.estimated_amount ?? -1);
    }
    if (sortMode === "amount_asc") {
      const av = a.estimated_amount && a.estimated_amount > 0 ? a.estimated_amount : Number.MAX_SAFE_INTEGER;
      const bv = b.estimated_amount && b.estimated_amount > 0 ? b.estimated_amount : Number.MAX_SAFE_INTEGER;
      return av - bv;
    }
    if (a.region !== b.region) return a.region === "FR" ? -1 : 1;
    if ((b.go_no_go_score ?? 0) !== (a.go_no_go_score ?? 0)) {
      return (b.go_no_go_score ?? 0) - (a.go_no_go_score ?? 0);
    }
    return (a.deadline_date || "9999").localeCompare(b.deadline_date || "9999");
  });

  const expandedIndex = sortedVisible.findIndex((item) => item.id === expandedTenderId);
  const expandedTender = sortedVisible[expandedIndex];
  const hasPrevExpanded = expandedIndex > 0;
  const hasNextExpanded = expandedIndex >= 0 && expandedIndex < sortedVisible.length - 1;
  const expandedEffectiveStatus = expandedTender
    ? expandedTender.workspace_stage === "submitted" || expandedTender.status === "completed"
      ? "completed"
      : expandedTender.workspace_stage === "rejected" || expandedTender.status === "rejected"
        ? "rejected"
        : expandedTender.status
    : "";
  const isExpandedLocked = expandedTender
    ? expandedEffectiveStatus === "completed" ||
      expandedEffectiveStatus === "rejected" ||
      (expandedTender.has_workspace && isExpired(expandedTender))
    : false;

  useLayoutEffect(() => {
    if (expandedTenderId === null) {
      lastExpandedPosition.current = null;
      return;
    }
    if (expandedIndex >= 0) {
      lastExpandedPosition.current = { id: expandedTenderId, index: expandedIndex };
      return;
    }

    const previous = lastExpandedPosition.current;
    if (previous?.id === expandedTenderId) {
      // A filtered-out tender leaves the next item at its old position.
      const next = sortedVisible[Math.min(previous.index, sortedVisible.length - 1)];
      setExpandedTenderId(next?.id ?? null);
    }
  }, [expandedIndex, expandedTenderId, sortedVisible]);

  useEffect(() => {
    if (expandedTenderId === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setExpandedTenderId(null);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const idx = sortedVisible.findIndex((item) => item.id === expandedTenderId);
        if (idx < 0) return;
        if (e.key === "ArrowLeft" && idx > 0) {
          e.preventDefault();
          setExpandedTenderId(sortedVisible[idx - 1].id);
        } else if (e.key === "ArrowRight" && idx < sortedVisible.length - 1) {
          e.preventDefault();
          setExpandedTenderId(sortedVisible[idx + 1].id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expandedTenderId, sortedVisible]);

  const totalPages = Math.max(1, Math.ceil(sortedVisible.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const pageItems = sortedVisible.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE
  );

  // Auto-enrich visible page items with AI summary (and English translation when lang === "en")
  useEffect(() => {
    if (isArchivedTab) return;
    const missing = pageItems.filter((item) => {
      const key = `${item.id}:${lang}`;
      if (attemptedEnrichRef.current.has(key)) return false;
      const summaryEntry = item.ai_summary?.[lang];
      const hasSummary = Boolean(summaryEntry && summaryEntry.actual_work);
      const hasTranslation = lang === "fr" || Boolean(item.translations?.en?.title);
      return !hasSummary || !hasTranslation;
    });

    if (missing.length === 0) return;

    let cancelled = false;
    const batch = missing.slice(0, 12);
    const batchIds = batch.map((b) => b.id);
    for (const id of batchIds) {
      attemptedEnrichRef.current.add(`${id}:${lang}`);
    }
    setEnrichingIds((prev) => Array.from(new Set([...prev, ...batchIds])));

    apiFetch<TenderNotice[]>("/tenders/enrich", {
      method: "POST",
      body: JSON.stringify({
        tender_ids: batchIds,
        lang,
        include_translation: lang === "en",
        include_summary: true,
      }),
    })
      .then((updatedList) => {
        if (cancelled) return;
        const byId = new Map(updatedList.map((u) => [u.id, u]));
        setTenders((prev) => prev.map((item) => byId.get(item.id) ?? item));
      })
      .catch(() => {
        // Non-fatal: UI still shows original text
      })
      .finally(() => {
        if (!cancelled) {
          setEnrichingIds((prev) => prev.filter((id) => !batchIds.includes(id)));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isArchivedTab, lang, pageItems]);

  async function handleRefreshAi(id: number) {
    setEnrichingIds((prev) => Array.from(new Set([...prev, id])));
    try {
      const updatedList = await apiFetch<TenderNotice[]>("/tenders/enrich", {
        method: "POST",
        body: JSON.stringify({
          tender_ids: [id],
          lang,
          include_translation: lang === "en",
          include_summary: true,
          force: true,
        }),
      });
      if (updatedList.length > 0) {
        const updated = updatedList[0];
        setTenders((prev) => prev.map((item) => (item.id === id ? updated : item)));
        setArchiveResult((prev) => Array.isArray(prev)
          ? prev.map((item) => (item.id === id ? updated : item))
          : prev);
      }
    } catch (err) {
      setMessage(String(err));
    } finally {
      setEnrichingIds((prev) => prev.filter((item) => item !== id));
    }
  }

  async function handleMarkPageSeen() {
    const ids = pageItems
      .filter((item) => item.status === "new")
      .map((item) => item.id);
    if (!ids.length) return;
    await apiFetch("/tenders/mark-seen", {
      method: "POST",
      body: JSON.stringify({ tender_ids: ids }),
    });
    const idSet = new Set(ids);
    setTenders((prev) =>
      prev.map((item) => (idSet.has(item.id) ? { ...item, status: "seen" } : item))
    );
  }

  const franceTenders = pageItems.filter((item) => item.region === "FR");
  const euTenders = pageItems.filter((item) => item.region === "EU");
  const frTotal = visibleTenders.filter((item) => item.region === "FR").length;
  const euTotal = visibleTenders.filter((item) => item.region === "EU").length;
  const urgentCount = visibleTenders.filter(
    (item) =>
      item.days_remaining !== null &&
      item.days_remaining !== undefined &&
      item.days_remaining >= 0 &&
      item.days_remaining <= 14
  ).length;
  const avgScore =
    visibleTenders.length > 0
      ? Math.round(
          visibleTenders.reduce((acc, item) => acc + (item.go_no_go_score ?? 0), 0) /
            visibleTenders.length
        )
      : 0;

  const renderPager = () =>
    visibleTenders.length > PAGE_SIZE ? (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-600 shadow-sm">
        <span>
          {t.showingLabel}{" "}
          <strong>
            {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(visibleTenders.length, safePage * PAGE_SIZE)}
          </strong>{" "}
          {t.ofLabel} <strong>{visibleTenders.length}</strong> ({t.pageLabel} {safePage}/{totalPages})
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            {t.prev50}
          </button>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            {t.next50}
          </button>
        </div>
      </div>
    ) : null;

  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
      {/* Main Left Column: Triage Tabs, Filters, and Tenders / Tiles */}
      <div className="space-y-4 lg:col-span-9">
      {/* Triage tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: "UNSEEN", label: `🆕 ${t.triageUnseen}`, count: unseenPool.length },
              { id: "ALL", label: `📋 ${t.triageAll}`, count: tenders.length },
              { id: "PASS", label: `⏭️ ${t.triagePass}`, count: passPool.length },
              { id: "FAVORITES", label: `⭐ ${t.triageFavorites}`, count: favPendingPool.length },
              { id: "FAVORITES_7D", label: `⏰ ${t.triageFavorites7d}`, count: favUrgentPendingPool.length },
              { id: "IN_PROGRESS", label: `🚀 ${t.triageInProgress}`, count: inProgressPool.length },
              { id: "ARCHIVED", label: t.triageArchived, count: null },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={triageFilter === tab.id}
              onClick={() => {
                if (tab.id === "ARCHIVED" && !isArchivedTab) setArchiveResult(null);
                setTriageFilter(tab.id);
                setCurrentPage(1);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                triageFilter === tab.id
                  ? tab.id === "FAVORITES"
                    ? "bg-amber-600 text-white"
                    : tab.id === "FAVORITES_7D"
                      ? "bg-rose-600 text-white"
                      : tab.id === "IN_PROGRESS"
                        ? "bg-blue-700 text-white"
                        : "bg-slate-900 text-white"
                  : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {tab.id === "ARCHIVED" && <Archive className="h-3.5 w-3.5" />}
              <span>{tab.label}</span>
              {tab.count !== null && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                    triageFilter === tab.id ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          ))}
        </div>

        {triageFilter === "UNSEEN" && pageItems.length > 0 && (
          <button
            type="button"
            onClick={handleMarkPageSeen}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <CheckCheck className="h-3.5 w-3.5" />
            {t.markVisiblePass}
          </button>
        )}
      </div>

      {/* Favorites Status Sub-Filters (Pending / All Open / In Progress / Completed / Ignored / Expired / Total) */}
      {isFavTab && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/50 px-3 py-2">
          {(
            [
              {
                id: "PENDING",
                label: t.favPending,
                count: favBasePool.filter(isPendingItem).length,
              },
              {
                id: "OPEN",
                label: t.favFilterOpen,
                count: favBasePool.filter((i) => isPendingItem(i) || isInProgressItem(i)).length,
              },
              {
                id: "IN_PROGRESS",
                label: t.favInProgress,
                count: favBasePool.filter(isInProgressItem).length,
              },
              {
                id: "COMPLETED",
                label: t.favCompleted,
                count: favBasePool.filter(isCompletedItem).length,
              },
              {
                id: "IGNORED",
                label: t.favIgnored,
                count: favBasePool.filter((i) => i.status === "ignored").length,
              },
              {
                id: "EXPIRED",
                label: t.favExpired,
                count: favBasePool.filter(isExpiredItem).length,
              },
              {
                id: "REJECTED",
                label: t.favRejected,
                count: favBasePool.filter(isRejectedItem).length,
              },
              { id: "TOTAL", label: t.favFilterTotal, count: favBasePool.length },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => {
                setFavStatusFilter(f.id);
                setCurrentPage(1);
              }}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                favStatusFilter === f.id
                  ? "bg-amber-600 text-white shadow-sm"
                  : "border border-amber-200 bg-white text-slate-700 hover:bg-amber-100/60"
              }`}
            >
              <span>{f.label}</span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                  favStatusFilter === f.id
                    ? "bg-white/20 text-white"
                    : "bg-slate-100 text-slate-600"
                }`}
              >
                {f.count}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Region Filter + Sort Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: "ALL", label: t.regionAll },
              { id: "FR", label: t.regionFr },
              { id: "EU", label: t.regionEu },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleRegionChange(tab.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                regionFilter === tab.id
                  ? "bg-blue-700 text-white"
                  : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <select
          value={sortMode}
          onChange={(e) => {
            setSortMode(e.target.value as SortMode);
            setCurrentPage(1);
          }}
          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
        >
          <option value="fit">{t.sortFit}</option>
          <option value="post_desc">{t.sortPostDesc}</option>
          <option value="post_asc">{t.sortPostAsc}</option>
          <option value="deadline_asc">{t.sortDeadlineAsc}</option>
          <option value="amount_desc">{t.sortAmountDesc}</option>
          <option value="amount_asc">{t.sortAmountAsc}</option>
        </select>
      </div>

      {pageItems.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
          {isArchivedTab ? (
            <span role="status">
              {archiveResult === null ? t.loadingArchived : archiveResult === "error" ? t.archiveLoadError : t.emptyArchived}
            </span>
          ) : triageFilter === "UNSEEN" && tenders.length > 0
            ? t.emptyUnseen
            : triageFilter === "FAVORITES_7D"
              ? t.emptyFavorites7d
              : triageFilter === "IN_PROGRESS"
                ? t.emptyInProgress
                : t.emptyTenders}
        </div>
      ) : triageFilter === "UNSEEN" ? (
        (() => {
          const safeIdx = Math.min(unseenIndex, sortedVisible.length - 1);
          const currentUnseen = sortedVisible[safeIdx];
          return (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 shadow-sm">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safeIdx <= 0}
                    onClick={() => setUnseenIndex(Math.max(0, safeIdx - 1))}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    {lang === "fr" ? "← Précédent" : "← Previous"}
                  </button>
                  <span className="text-xs font-bold text-slate-700">
                    {safeIdx + 1} / {sortedVisible.length}
                  </span>
                  <button
                    type="button"
                    disabled={safeIdx >= sortedVisible.length - 1}
                    onClick={() => setUnseenIndex(Math.min(sortedVisible.length - 1, safeIdx + 1))}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                  >
                    {lang === "fr" ? "Suivant →" : "Next →"}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleStatusChange(currentUnseen.id, "shortlisted")}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    {t.favInactive}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStatusChange(currentUnseen.id, "seen")}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    {t.markPass}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStatusChange(currentUnseen.id, "archived")}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
                  >
                    {t.archive}
                  </button>
                </div>
              </div>
              <GoNoGoCard
                key={currentUnseen.id}
                lang={lang}
                tender={currentUnseen}
                isEnriching={enrichingIds.includes(currentUnseen.id)}
                onStatusChange={handleStatusChange}
                onCreateWorkspace={handleOpenWorkspace}
                onRefreshAi={handleRefreshAi}
              />
            </div>
          );
        })()
      ) : (
        <div className="space-y-6">
          {renderPager()}
          {(regionFilter === "ALL" || regionFilter === "FR") && franceTenders.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between border-b border-blue-200 pb-2">
                <h3 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-blue-900">
                  <Globe2 className="h-4 w-4 text-blue-700" />
                  {t.frSectionTitle} ({franceTenders.length}/{frTotal})
                </h3>
                <span className="text-xs text-slate-500">{t.frSectionSub}</span>
              </div>
              {isTileView ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {franceTenders.map((item) => (
                    <FavoriteTile
                      key={item.id}
                      lang={lang}
                      tender={item}
                      onExpand={(tender) => setExpandedTenderId(tender.id)}
                      onStatusChange={handleStatusChange}
                      onUnfavorite={(id) => handleStatusChange(id, "seen")}
                    />
                  ))}
                </div>
              ) : (
                franceTenders.map((item) => (
                  <GoNoGoCard
                    key={item.id}
                    lang={lang}
                    tender={item}
                    isEnriching={enrichingIds.includes(item.id)}
                    onStatusChange={handleStatusChange}
                    onCreateWorkspace={handleOpenWorkspace}
                    onRefreshAi={handleRefreshAi}
                  />
                ))
              )}
            </section>
          )}

          {(regionFilter === "ALL" || regionFilter === "EU") && euTenders.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between border-b border-indigo-200 pb-2">
                <h3 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-indigo-900">
                  <Globe2 className="h-4 w-4 text-indigo-700" />
                  {t.euSectionTitle} ({euTenders.length}/{euTotal})
                </h3>
                <span className="text-xs text-slate-500">{t.euSectionSub}</span>
              </div>
              {isTileView ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {euTenders.map((item) => (
                    <FavoriteTile
                      key={item.id}
                      lang={lang}
                      tender={item}
                      onExpand={(tender) => setExpandedTenderId(tender.id)}
                      onStatusChange={handleStatusChange}
                      onUnfavorite={(id) => handleStatusChange(id, "seen")}
                    />
                  ))}
                </div>
              ) : (
                euTenders.map((item) => (
                  <GoNoGoCard
                    key={item.id}
                    lang={lang}
                    tender={item}
                    isEnriching={enrichingIds.includes(item.id)}
                    onStatusChange={handleStatusChange}
                    onCreateWorkspace={handleOpenWorkspace}
                    onRefreshAi={handleRefreshAi}
                  />
                ))
              )}
            </section>
          )}
          {renderPager()}
        </div>
      )}
      </div>

      {/* Right Side Column: Company Profile, KPIs, and Out-of-Scope Toggle */}
      <aside className="space-y-4 lg:sticky lg:top-20 lg:col-span-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 shrink-0 text-blue-700" />
              <h2 className="truncate text-sm font-bold text-slate-900">
                {profile?.name || "TRADISTER SASU"}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {profile?.naf_code && (
                <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-800">
                  NAF {profile.naf_code}
                </span>
              )}
              {profile?.siret && (
                <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700">
                  SIRET {profile.siret}
                </span>
              )}
            </div>
            <p className="text-[11px] leading-relaxed text-slate-600">
              {profile?.tva_number ? `${t.vatLabel} ${profile.tva_number}` : ""}
              {profile?.address ? `${profile?.tva_number ? " • " : ""}${profile.address}` : ""}
            </p>
            <p className="text-[11px] leading-relaxed text-slate-500">
              {t.targetAmountLabel}{" "}
              <strong className="text-slate-700">
                {profile?.min_target_amount ? `${profile.min_target_amount.toLocaleString(locale)} €` : "0 €"} –{" "}
                {profile?.max_target_amount ? `${profile.max_target_amount.toLocaleString(locale)} €` : t.unlimited}
              </strong>
              <br />
              {t.scopeLabel}{" "}
              <strong className="text-slate-700">
                {profile?.include_all_france ? t.allFranceScope : t.deptScope}{" "}
                {profile?.include_eu ? t.andEuScope : ""}
              </strong>
            </p>
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {showFilters ? t.hideFilters : t.showFilters}
            </button>
            <button
              type="button"
              disabled={syncing}
              onClick={handleSyncTenders}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? t.syncingBtn : t.syncBtn}
            </button>
          </div>
          {profile && (
            <p className="mt-1.5 text-[11px] text-slate-600" role="status">
              {lastSyncAt ? (
                <>
                  {t.lastSync}{" · "}
                  <time dateTime={lastSyncAt}>
                    {new Date(lastSyncAt).toLocaleString(locale, {
                      timeZone: "Europe/Paris",
                      year: "numeric",
                      month: "short",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                      timeZoneName: "short",
                    })}
                  </time>
                </>
              ) : t.noSyncRecorded}
            </p>
          )}

          {showFilters && profile && (
            <form onSubmit={handleSaveProfile} className="mt-3 space-y-2.5 border-t border-slate-100 pt-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-600">{t.companyLabel}</label>
                <input
                  type="text"
                  value={profile.name}
                  onChange={(e) => setProfile({ ...profile, name: e.target.value })}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600">{t.presidentField}</label>
                <input
                  type="text"
                  value={profile.president ?? ""}
                  onChange={(e) => setProfile({ ...profile, president: e.target.value })}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600">{t.deptsLabel}</label>
                <input
                  type="text"
                  value={deptsInput}
                  onChange={(e) => setDeptsInput(e.target.value)}
                  placeholder="75, 92, 91, 93, 94, 78, 95, 77"
                  className="mt-0.5 w-full rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600">{t.cpvLabel}</label>
                {(() => {
                  const cpvList = cpvInput
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean);
                  const addCpv = () => {
                    const clean = newCpvInput.replace(/\D/g, "").slice(0, 8);
                    if (!clean || cpvList.includes(clean)) {
                      setNewCpvInput("");
                      return;
                    }
                    setCpvInput([...cpvList, clean].join(", "));
                    setNewCpvInput("");
                  };
                  const removeCpv = (code: string) => {
                    setCpvInput(cpvList.filter((c) => c !== code).join(", "));
                  };
                  return (
                    <div className="mt-1 space-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        {cpvList.map((code) => {
                          const lbl = getCpvLabel(code, lang);
                          return (
                            <span
                              key={code}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-800"
                            >
                              <span className="font-mono font-semibold">{code}</span>
                              {lbl && <span className="text-slate-600">: {lbl}</span>}
                              <button
                                type="button"
                                onClick={() => removeCpv(code)}
                                title={lang === "fr" ? "Retirer" : "Remove"}
                                className="ml-0.5 rounded px-1 text-slate-400 hover:bg-rose-100 hover:text-rose-700"
                              >
                                ×
                              </button>
                            </span>
                          );
                        })}
                      </div>
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={newCpvInput}
                          onChange={(e) => setNewCpvInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              addCpv();
                            }
                          }}
                          placeholder={lang === "fr" ? "Ajouter code CPV (ex. 72700000)" : "Add CPV code (e.g. 72700000)"}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1 font-mono text-xs"
                        />
                        <button
                          type="button"
                          onClick={addCpv}
                          className="shrink-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          + {lang === "fr" ? "Ajouter" : "Add"}
                        </button>
                      </div>
                    </div>
                  );
                })()}
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600">{t.kwLabel}</label>
                <textarea
                  rows={5}
                  value={kwInput}
                  onChange={(e) => setKwInput(e.target.value)}
                  className="mt-0.5 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs leading-relaxed"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600">{t.minAmtLabel}</label>
                  <input
                    type="number"
                    value={profile.min_target_amount ?? 0}
                    onChange={(e) =>
                      setProfile({ ...profile, min_target_amount: Number(e.target.value) || 0 })
                    }
                    className="mt-0.5 w-full rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600">{t.maxAmtLabel}</label>
                  <input
                    type="number"
                    value={profile.max_target_amount ?? 500000}
                    onChange={(e) =>
                      setProfile({ ...profile, max_target_amount: Number(e.target.value) || 0 })
                    }
                    className="mt-0.5 w-full rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600">
                  {t.minScoreLabel} ({minScoreFilter}/100)
                </label>
                <input
                  type="range"
                  min={20}
                  max={85}
                  step={5}
                  value={minScoreFilter}
                  onChange={(e) => setMinScoreFilter(Number(e.target.value))}
                  className="mt-1 w-full"
                />
              </div>
              {profile.excluded_criteria && profile.excluded_criteria.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2">
                  <div className="text-[11px] font-semibold text-amber-900">{t.excludedHeading}</div>
                  <p className="mt-0.5 text-[10px] text-amber-800">{t.excludedHint}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {profile.excluded_criteria.map((item, idx) => {
                      const displayItem =
                        lang === "en" && UI_TEXT.en.excludedItemsEn[idx]
                          ? UI_TEXT.en.excludedItemsEn[idx]
                          : item;
                      return (
                        <span
                          key={item}
                          className="inline-flex items-center gap-1 rounded border border-amber-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-700"
                        >
                          <span>{displayItem}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setProfile({
                                ...profile,
                                excluded_criteria: profile.excluded_criteria?.filter((x) => x !== item),
                              })
                            }
                            title={lang === "fr" ? "Supprimer" : "Delete"}
                            className="rounded px-0.5 text-slate-400 hover:bg-rose-100 hover:text-rose-700"
                          >
                            ×
                          </button>
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="space-y-1.5 text-xs text-slate-700">
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={profile.include_all_france}
                    onChange={(e) =>
                      setProfile({ ...profile, include_all_france: e.target.checked })
                    }
                  />
                  {t.includeAllFrance}
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={profile.include_eu}
                    onChange={(e) => setProfile({ ...profile, include_eu: e.target.checked })}
                  />
                  {t.includeEu}
                </label>
              </div>
              <button
                type="submit"
                disabled={savingProfile}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Save className="h-3.5 w-3.5" />
                {t.saveFilters}
              </button>
            </form>
          )}

          {message && (
            <p className="mt-2.5 rounded-lg bg-slate-100 px-2.5 py-1.5 text-[11px] text-slate-700">
              {message}
            </p>
          )}
        </div>

        {/* KPI Strip (2x2 in right sidebar) */}
        <div className="grid grid-cols-2 gap-2.5">
          <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
            <div className="text-[11px] text-slate-500">{t.kpiRelevant}</div>
            <div className="mt-0.5 text-xl font-bold text-slate-900">{visibleTenders.length}</div>
          </div>
          <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-3 shadow-sm">
            <div className="text-[11px] text-blue-700">{t.kpiFr}</div>
            <div className="mt-0.5 text-xl font-bold text-blue-900">{frTotal}</div>
          </div>
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 shadow-sm">
            <div className="text-[11px] text-indigo-700">{t.kpiEu}</div>
            <div className="mt-0.5 text-xl font-bold text-indigo-900">{euTotal}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
            <div className="text-[11px] text-slate-500">{t.kpiAvgUrgent}</div>
            <div className="mt-0.5 text-lg font-bold text-slate-900">
              {avgScore}/100{" "}
              <span className="block text-[11px] font-medium text-rose-700">
                • {urgentCount} {t.urgentShort}
              </span>
            </div>
          </div>
        </div>

        <label className="flex items-start gap-2 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700 shadow-sm">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={showHistory}
            onChange={async (event) => {
              const next = event.target.checked;
              setShowHistory(next);
              setCurrentPage(1);
              try {
                await loadAll(regionFilter, minScoreFilter, next);
              } catch (error) {
                setShowHistory(!next);
                setMessage(String(error));
              }
            }}
          />
          <span>
            {lang === "fr"
              ? "Inclure les avis hors cible, clos et archivés"
              : "Include out-of-scope, closed and archived notices"}
          </span>
        </label>
      </aside>

      {expandedTender && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm"
          onClick={() => setExpandedTenderId(null)}
        >
          <div
            className="relative max-h-[90vh] w-full max-w-5xl overflow-y-auto rounded-2xl bg-slate-100 p-3 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {expandedIndex >= 0 && (
                  <>
                    <button
                      type="button"
                      disabled={!hasPrevExpanded}
                      onClick={() => hasPrevExpanded && setExpandedTenderId(sortedVisible[expandedIndex - 1].id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      {lang === "fr" ? "Précédent" : "Previous"}
                    </button>
                    <span className="text-xs font-semibold text-slate-600">
                      {expandedIndex + 1} / {sortedVisible.length}
                    </span>
                    <button
                      type="button"
                      disabled={!hasNextExpanded}
                      onClick={() => hasNextExpanded && setExpandedTenderId(sortedVisible[expandedIndex + 1].id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {lang === "fr" ? "Suivant" : "Next"}
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
                <select
                  aria-label="Status"
                  value={expandedEffectiveStatus}
                  disabled={isExpandedLocked}
                  onChange={(e) => {
                    if (!isExpandedLocked) {
                      void handleStatusChange(expandedTender.id, e.target.value);
                    }
                  }}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-semibold shadow-sm disabled:cursor-not-allowed disabled:opacity-70 ${
                    expandedEffectiveStatus === "completed"
                      ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                      : expandedEffectiveStatus === "rejected"
                        ? "border-rose-300 bg-rose-50 text-rose-800"
                        : expandedEffectiveStatus === "in_progress"
                          ? "border-blue-300 bg-blue-50 text-blue-800"
                          : expandedEffectiveStatus === "ignored"
                            ? "border-slate-300 bg-white text-slate-600"
                            : "border-amber-300 bg-amber-50 text-amber-900"
                  }`}
                >
                  <option value="shortlisted">{t.favPending}</option>
                  <option value="in_progress">{t.favInProgress}</option>
                  <option value="completed">{t.favCompleted}</option>
                  <option value="ignored">{t.favIgnored}</option>
                  <option value="rejected">{t.favRejected}</option>
                </select>
              </div>
              <button
                type="button"
                onClick={() => setExpandedTenderId(null)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
              >
                <X className="h-3.5 w-3.5" />
                {t.closeModal}
              </button>
            </div>
            <GoNoGoCard
              lang={lang}
              tender={expandedTender}
              isEnriching={enrichingIds.includes(expandedTender.id)}
              onStatusChange={handleStatusChange}
              onCreateWorkspace={(tender) => {
                setExpandedTenderId(null);
                handleOpenWorkspace(tender);
              }}
              onRefreshAi={handleRefreshAi}
            />
          </div>
        </div>
      )}
    </div>
  );
}
