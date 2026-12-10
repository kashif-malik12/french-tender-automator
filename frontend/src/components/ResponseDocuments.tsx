"use client";

import { useState } from "react";
import { AlertTriangle, ChevronDown, FileText } from "lucide-react";
import { apiDownloadBlob, apiFetch, type ChecklistItem, type KnowledgeDocument, type TenderWorkspace } from "@/lib/api";
import { UI_TEXT, type Lang } from "@/lib/i18n";

const primary = "rounded-lg bg-blue-800 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-900 disabled:opacity-50";
const secondary = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const field = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";

interface Props {
  lang: Lang;
  workspace: TenderWorkspace;
  displayWorkspace: TenderWorkspace;
  locked: boolean;
  onChange: (workspace: TenderWorkspace) => void;
  onBack: () => void;
  onViewDce: () => void;
  onContinue: () => void;
}

export function ResponseDocuments({ lang, workspace, displayWorkspace, locked, onChange, onBack, onViewDce, onContinue }: Props) {
  const t = (en: string, fr: string) => lang === "fr" ? fr : en;
  const labels = UI_TEXT[lang];
  const checklist = displayWorkspace.compliance_checklist;
  const flags = displayWorkspace.flagged_financial_legal;
  const flow = workspace.response_workflow ?? {};
  const approved = flow.decision === "approve";
  const confirmed = Boolean(flow.requirements_reviewed);
  const documents = (flow.documents ?? []).filter((doc) => doc.kind === "response");
  const mandatory = checklist.filter((item) => item.mandatory);
  const optional = checklist.filter((item) => !item.mandatory);
  const unassigned = documents.filter((doc) => !checklist.some((item) => item.id === doc.requirement_id));
  const workspacePath = "/workspaces/" + workspace.id;
  const responsePath = workspacePath + "/response";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [newItem, setNewItem] = useState("");
  const [newSource, setNewSource] = useState("");
  const [knowledgeFor, setKnowledgeFor] = useState("");
  const [knowledgeId, setKnowledgeId] = useState("");
  const [knowledge, setKnowledge] = useState<KnowledgeDocument[] | null>(null);

  function evidenceFor(item: ChecklistItem) {
    const files = documents.filter((doc) => doc.requirement_id === item.id);
    const draft = flow.generated_items?.[item.id];
    const draftReady = draft === "technical"
      ? workspace.memoire_sections.length > 0 && workspace.memoire_sections.every((section) => section.draft_markdown.trim())
      : draft === "administrative" && Boolean(flow.admin_draft?.trim());
    const deadlineRecorded = item.id === "chk-rc-deadline" && Boolean(flow.approved_deadline);
    return { files, draft, deadlineRecorded, hasEvidence: files.length > 0 || Boolean(draftReady) || deadlineRecorded };
  }

  const readyCount = mandatory.filter((item) => item.checked && evidenceFor(item).hasEvidence).length;

  async function act(run: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await run();
    } catch (err) {
      let message = err instanceof Error ? err.message : String(err);
      if (message.startsWith("{")) {
        try {
          const detail = JSON.parse(message).detail;
          if (typeof detail === "string") message = detail;
        } catch {
          // Keep the original error when the response is not JSON.
        }
      }
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  async function update(path: string, options: RequestInit) {
    onChange(await apiFetch<TenderWorkspace>(path, options));
  }

  function saveChecklist(items: ChecklistItem[]) {
    return update(workspacePath, { method: "PATCH", body: JSON.stringify({ compliance_checklist: items }) });
  }

  function saveResponse(values: object) {
    return update(responsePath, { method: "PATCH", body: JSON.stringify(values) });
  }

  function attach(itemId: string, file?: File) {
    return act(async () => {
      const form = new FormData();
      form.set("kind", "response");
      form.set("requirement_id", itemId);
      if (file) form.set("file", file);
      else form.set("knowledge_id", knowledgeId);
      await update(responsePath + "/documents", { method: "POST", body: form });
      if (!file) setKnowledgeId("");
    });
  }

  function renderFile(doc: (typeof documents)[number]) {
    const path = responsePath + "/documents/" + doc.id;
    return (
      <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
        <span className="flex min-w-0 items-center gap-2 text-slate-800">
          <FileText className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
          <span className="break-all">{doc.filename}</span>
        </span>
        <div className="flex items-center gap-3">
          <button type="button" className="font-medium text-blue-800 underline disabled:opacity-50" disabled={busy}
            onClick={() => act(async () => {
              const url = URL.createObjectURL(await apiDownloadBlob(path, "GET"));
              const link = document.createElement("a");
              link.href = url;
              link.download = doc.filename;
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            })}>
            {t("Download", "Télécharger")}
          </button>
          {!locked && (
            <button type="button" className="font-medium text-rose-700 underline disabled:opacity-50" disabled={busy}
              onClick={() => act(() => update(path, { method: "DELETE" }))}>
              {t("Remove", "Retirer")}
            </button>
          )}
        </div>
      </li>
    );
  }

  function renderRequirement(item: ChecklistItem) {
    const { files, draft, deadlineRecorded, hasEvidence } = evidenceFor(item);
    const ready = item.checked && hasEvidence;
    const status = ready ? t("Ready", "Prêt")
      : hasEvidence ? t("Needs verification", "À vérifier")
      : draft ? t("Draft pending", "Brouillon à préparer")
      : t("Evidence missing", "Justificatif manquant");

    return (
      <details key={item.id} className="group rounded-xl border border-slate-200 bg-white">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 [&::-webkit-details-marker]:hidden">
          <FileText className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
          <div className="min-w-[12ch] flex-1">
            <p className="break-words text-sm font-semibold text-slate-900">{item.item}</p>
            {item.source && <p className="mt-0.5 break-words text-xs text-slate-500">{item.source}</p>}
          </div>
          <span className={"rounded-full px-2.5 py-1 text-xs font-medium " +
            (ready ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900")}>{status}</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-500 group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="space-y-3 border-t border-slate-200 bg-slate-50/60 px-4 py-4">
          {item.notes && <p className="whitespace-pre-line text-sm text-slate-700">{item.notes}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
              <input type="checkbox" className="h-4 w-4 accent-blue-800" checked={item.checked} disabled={locked || busy}
                onChange={(event) => {
                  const checked = event.target.checked;
                  void act(() => saveChecklist(workspace.compliance_checklist.map((row) =>
                    row.id === item.id ? { ...row, checked } : row)));
                }} />
              {t("Verified against the DCE", "Vérifié avec le DCE")}
            </label>
            {!locked && (
              <button type="button" className="text-sm font-medium text-blue-800 underline disabled:opacity-50" disabled={busy}
                onClick={() => act(() => saveChecklist(workspace.compliance_checklist.map((row) =>
                  row.id === item.id ? { ...row, mandatory: !row.mandatory, checked: false } : row)))}>
                {item.mandatory ? t("Mark optional", "Rendre facultatif") : t("Mark required", "Rendre obligatoire")}
              </button>
            )}
          </div>
          {item.id === "chk-rc-deadline" && (
            <p className="text-sm text-slate-700">
              {deadlineRecorded ? t("Official deadline recorded.", "Date limite officielle enregistrée.")
                : t("The official deadline can be recorded in Step 6.", "Renseignez la date limite officielle à l’étape 6.")}
            </p>
          )}
          {files.length > 0 && <ul className="space-y-2">{files.map(renderFile)}</ul>}
          {(draft || (approved && !locked)) && (
            <label className="block space-y-1 text-sm font-medium text-slate-700">
              <span>{t("Linked response draft", "Brouillon de réponse associé")}</span>
              <select className={field} value={draft ?? ""} disabled={busy || locked}
                onChange={(event) => {
                  const kind = event.target.value as "technical" | "administrative" | "";
                  const generated = { ...flow.generated_items };
                  if (kind) generated[item.id] = kind;
                  else delete generated[item.id];
                  void act(() => saveResponse({ generated_items: generated }));
                }}>
                <option value="">{t("No draft linked", "Aucun brouillon associé")}</option>
                <option value="technical">{t("Technical proposal", "Mémoire technique")}</option>
                <option value="administrative">{t("Administrative draft", "Brouillon administratif")}</option>
              </select>
            </label>
          )}
          {approved && !locked && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-end gap-3">
                <label className="block min-w-0 flex-1 space-y-1 text-sm font-medium text-slate-700">
                  <span>{t("Attach a file", "Joindre un fichier")}</span>
                  <input type="file" className="block w-full text-sm file:mr-2 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-2 file:py-1 file:text-slate-700"
                    disabled={busy} onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void attach(item.id, file);
                      event.target.value = "";
                    }} />
                </label>
                <button type="button" className={secondary} disabled={busy}
                  onClick={() => act(async () => {
                    setKnowledgeId("");
                    if (knowledge === null) setKnowledge(await apiFetch<KnowledgeDocument[]>("/knowledge-base"));
                    setKnowledgeFor(item.id);
                  })}>
                  {t("Use company document", "Utiliser un document interne")}
                </button>
              </div>
              {knowledgeFor === item.id && (
                knowledge?.length ? (
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="min-w-[12rem] flex-1 space-y-1 text-sm font-medium text-slate-700">
                      <span>{t("Company document", "Document interne")}</span>
                      <select className={field} value={knowledgeId} disabled={busy} onChange={(event) => setKnowledgeId(event.target.value)}>
                        <option value="">{t("Choose a document", "Choisir un document")}</option>
                        {knowledge.map((doc) => <option key={doc.id} value={doc.id}>{doc.title}</option>)}
                      </select>
                    </label>
                    <button type="button" className={secondary} disabled={busy || !knowledgeId}
                      onClick={() => void attach(item.id)}>{t("Attach document", "Joindre le document")}</button>
                  </div>
                ) : <p className="text-sm text-slate-600">{t("No company documents available.", "Aucun document interne disponible.")}</p>
              )}
            </div>
          )}
        </div>
      </details>
    );
  }

  return (
    <section id="documents" className="space-y-6 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <header className="space-y-2">
        <h3 className="text-xl font-semibold text-slate-950">{t("Review the buyer’s requirements", "Vérifier les exigences de l’acheteur")}</h3>
        <p className="text-sm text-slate-700">{t(
          "Compare the list below with the buyer’s consultation rules (RC). Add anything missing, then confirm the list.",
          "Comparez la liste ci-dessous avec le règlement de consultation (RC). Ajoutez les exigences manquantes, puis confirmez la liste."
        )}</p>
        {!confirmed && workspace.dce_files.length > 0 && !workspace.dce_files.some((file) => file.role === "RC") && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">{t(
            "The uploaded files have no identified RC. Check the buyer’s portal for the full consultation rules before confirming.",
            "Aucun RC n’a été identifié dans les fichiers importés. Consultez le règlement complet sur le profil acheteur avant de confirmer."
          )}</p>
        )}
        <button type="button" className="text-sm font-medium text-blue-800 underline" onClick={onViewDce}>
          {t("View DCE analysis in Step 1", "Voir l’analyse du DCE à l’étape 1")}
        </button>
      </header>

      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
      {busy && <p role="status" className="text-sm text-slate-600">{t("Working…", "Traitement en cours…")}</p>}

      <div className="space-y-3">
        {checklist.length ? (
          <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200">
            {[...mandatory, ...optional].map((item) => (
              <li key={item.id} className="px-4 py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <p className="min-w-[12ch] flex-1 break-words text-sm font-medium text-slate-900">{item.item}</p>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                    {item.mandatory ? t("Required", "Obligatoire") : t("Optional", "Facultative")}
                  </span>
                </div>
                {item.notes && <p className="mt-1 whitespace-pre-line text-sm text-slate-700">{item.notes}</p>}
                {item.source && <p className="mt-1 break-words text-xs text-slate-500">{item.source}</p>}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-slate-600">{t("There are no requirements on the list yet.", "La liste ne contient encore aucune exigence.")}</p>}
        {!locked && (
          <details className="rounded-xl border border-slate-200 p-3">
            <summary className="cursor-pointer text-sm font-semibold text-blue-800">{t("Add a requirement", "Ajouter une exigence")}</summary>
            <form className="mt-3 grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={(event) => {
              event.preventDefault();
              void act(async () => {
                await saveChecklist([...workspace.compliance_checklist, {
                  id: crypto.randomUUID(), item: newItem.trim(), source: newSource.trim(),
                  mandatory: true, checked: false, human_review_required: true,
                }]);
                setNewItem("");
                setNewSource("");
              });
            }}>
              <label className="min-w-0 space-y-1 text-sm font-medium text-slate-700">
                <span>{t("Requirement", "Exigence")}</span>
                <input className={field} required value={newItem} onChange={(event) => setNewItem(event.target.value)} />
              </label>
              <label className="min-w-0 space-y-1 text-sm font-medium text-slate-700">
                <span>{t("DCE file and section", "Fichier et section du DCE")}</span>
                <input className={field} required value={newSource} onChange={(event) => setNewSource(event.target.value)} />
              </label>
              <button type="submit" className={secondary} disabled={busy || !newItem.trim() || !newSource.trim()}>{t("Add", "Ajouter")}</button>
            </form>
          </details>
        )}
      </div>

      {flags.length > 0 && (
        <details className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold text-amber-950 [&::-webkit-details-marker]:hidden">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {labels.flaggedTitle} ({flags.length})
          </summary>
          <ul className="mt-3 space-y-2">
            {flags.map((flag, index) => (
              <li key={index} className="rounded-lg border border-amber-200 bg-white p-3 text-sm">
                <p className="font-semibold text-slate-900">{flag.file} · {flag.clause_or_sheet} · {flag.risk_level}</p>
                <p className="mt-1 text-slate-700">{flag.summary}</p>
                <p className="mt-1 text-amber-950">{labels.actionLabel} {flag.action}</p>
              </li>
            ))}
          </ul>
        </details>
      )}

      <footer className="space-y-3 border-t border-slate-200 pt-4">
        {!locked && (
          <p className="text-sm text-slate-700">
            {!approved ? t("Approve GO in Step 2 to continue.", "Approuvez GO à l’étape 2 pour continuer.")
              : !confirmed ? t("Once the list matches the RC, confirm it and start writing your response. You can attach files later.", "Une fois la liste conforme au RC, confirmez-la pour rédiger votre réponse. Vous pourrez joindre les fichiers plus tard.")
              : t("List confirmed. You can continue writing your response.", "Liste confirmée. Vous pouvez poursuivre la rédaction de votre réponse.")}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" className={secondary} onClick={onBack}>{t("Back to GO / NO-GO", "Retour au GO / NO-GO")}</button>
          <div className="flex flex-wrap gap-2">
            {!locked && confirmed && (
              <button type="button" className={secondary} disabled={busy}
                onClick={() => act(() => saveResponse({ requirements_reviewed: false }))}>
                {t("Reopen list review", "Rouvrir la revue de la liste")}
              </button>
            )}
            <button type="button" className={primary}
              disabled={busy || (!locked && (!approved || !workspace.dce_files.length))}
              onClick={() => {
                if (confirmed || locked) onContinue();
                else void act(async () => {
                  await saveResponse({ requirements_reviewed: true });
                  onContinue();
                });
              }}>
              {confirmed || locked ? t("Continue to Response", "Continuer vers la réponse")
                : t("Confirm list & start response", "Confirmer la liste et commencer la réponse")}
            </button>
          </div>
        </div>
      </footer>

      {(checklist.length > 0 || unassigned.length > 0) && (
        <details className="group/evidence rounded-xl border border-slate-200 bg-slate-50 p-4">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-slate-900 [&::-webkit-details-marker]:hidden">
            {t("Attachments and verification", "Justificatifs et vérification")}
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-500 group-open/evidence:rotate-180" aria-hidden="true" />
          </summary>
          <div className="mt-4 space-y-3">
            <p className="text-sm text-slate-700" aria-live="polite">
              {t("Required items ready for submission", "Exigences obligatoires prêtes pour le dépôt")} <strong>{readyCount} / {mandatory.length}</strong>
            </p>
            {[...mandatory, ...optional].map(renderRequirement)}
            {unassigned.length > 0 && (
              <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/60 p-4">
                <h4 className="text-sm font-semibold text-amber-950">{t("Unassigned attachments", "Pièces jointes sans exigence")}</h4>
                <p className="text-sm text-amber-900">{t("Download and reattach these files to the appropriate requirement.", "Téléchargez ces fichiers puis joignez-les à l’exigence correspondante.")}</p>
                <ul className="space-y-2">{unassigned.map(renderFile)}</ul>
              </div>
            )}
          </div>
        </details>
      )}
    </section>
  );
}
