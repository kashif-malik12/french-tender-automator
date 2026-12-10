"use client";

import { useEffect, useState } from "react";
import { apiDownloadBlob, apiFetch, type KnowledgeDocument, type TenderWorkspace } from "@/lib/api";
import type { Lang } from "@/lib/i18n";

const button = "rounded-lg bg-blue-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50";
const field = "rounded border border-slate-300 px-2 py-1.5 text-sm";
const panel = "space-y-3 rounded-xl border border-slate-200 bg-white p-4";

export function ResponseWorkflow({ workspace, lang, activeStage, locked = false, onStageChange, onChange, saveEdits }: {
  workspace: TenderWorkspace;
  lang: Lang;
  activeStage: 1 | 2 | 3 | 4 | 5 | 6;
  locked?: boolean;
  onStageChange: (stage: 1 | 2 | 3 | 4 | 5 | 6) => void;
  onChange: (workspace: TenderWorkspace) => void;
  saveEdits: () => Promise<void>;
}) {
  const t = (en: string, fr: string) => lang === "fr" ? fr : en;
  const flow = workspace.response_workflow ?? {};
  const approved = flow.decision === "approve";
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string[]>([]);
  const [bibliography, setBibliography] = useState<KnowledgeDocument[]>([]);
  const [requirement, setRequirement] = useState("");
  const [knowledgeId, setKnowledgeId] = useState("");
  const [generatedKind, setGeneratedKind] = useState<"technical" | "administrative">("technical");
  const [notes, setNotes] = useState(flow.decision_notes || "");
  const [draft, setDraft] = useState(flow.admin_draft || "");
  const [deadline, setDeadline] = useState(flow.approved_deadline?.slice(0, 16) || "");
  const [localCost, setLocalCost] = useState({
    labour: flow.pricing?.labour ?? "", overhead: flow.pricing?.overhead ?? "0",
    other: flow.pricing?.other ?? "0", margin: flow.pricing?.margin ?? "20",
  });
  const [portal, setPortal] = useState(flow.portal_url || "");
  const [receiptRef, setReceiptRef] = useState("");
  const [submittedAt, setSubmittedAt] = useState("");
  const [newItem, setNewItem] = useState("");
  const [newSource, setNewSource] = useState("");
  const [briefLoading, setBriefLoading] = useState(false);
  const path = `/workspaces/${workspace.id}/response`;
  const brief = flow.go_no_go_brief?.[lang];

  useEffect(() => {
    if (approved || !workspace.dce_files.length || brief?.actual_work || briefLoading) return;
    let cancelled = false;
    setBriefLoading(true);
    apiFetch<TenderWorkspace>(`/workspaces/${workspace.id}/decision-brief?lang=${lang}`, {
      method: "POST",
    })
      .then((updated) => {
        if (!cancelled) onChange(updated);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setBriefLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace.id, workspace.dce_files.length, lang, approved]);
  const formatCet = (utcLocal: string) => {
    if (!utcLocal) return "";
    const d = new Date(utcLocal + "Z");
    if (Number.isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-GB", {
      timeZone: "Europe/Paris",
      dateStyle: "short",
      timeStyle: "short",
      timeZoneName: "short",
    }).format(d);
  };
  const submitted = Boolean(flow.submission);
  const isLocked = Boolean(
    locked ||
      submitted ||
      workspace.is_expired ||
      workspace.tender_status === "completed" ||
      workspace.tender_status === "rejected" ||
      flow.decision === "reject"
  );
  const isDecisionLocked = isLocked || approved;
  const hasDce = workspace.dce_files.length > 0;
  const approvalNotes = notes.trim();
  const savedDecision = approved ? "GO" : flow.decision === "reject" ? "NO-GO" : "REVIEW";

  async function act(run: () => Promise<void>) {
    setBusy(true);
    setFeedback([]);
    try { await run(); }
    catch (error) { setFeedback([error instanceof Error ? error.message : String(error)]); }
    finally { setBusy(false); }
  }

  async function update(body: object, endpoint = "", method = "PATCH") {
    const next = await apiFetch<TenderWorkspace>(path + endpoint, {method, body: JSON.stringify(body)});
    onChange(next);
    return next;
  }

  async function download(endpoint: string, name: string, method: "POST" | "GET" = "POST") {
    const blob = await apiDownloadBlob(path + endpoint, method);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function attach(kind: "response" | "receipt", file?: File) {
    return act(async () => {
      await saveEdits();
      const form = new FormData();
      form.set("kind", kind);
      form.set("requirement_id", requirement);
      if (file) form.set("file", file);
      else form.set("knowledge_id", knowledgeId);
      onChange(await apiFetch<TenderWorkspace>(path + "/documents", {method:"POST", body:form}));
    });
  }

  return <div className="space-y-4">
    {activeStage === 2 && <section className={panel} id="decision">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">GO / NO-GO</h3>
        {!isDecisionLocked && hasDce && (
          <button
            type="button"
            disabled={briefLoading || busy}
            onClick={() => act(async () => {
              setBriefLoading(true);
              try {
                onChange(await apiFetch<TenderWorkspace>(`/workspaces/${workspace.id}/decision-brief?lang=${lang}&force=true`, { method: "POST" }));
              } finally {
                setBriefLoading(false);
              }
            })}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {briefLoading ? t("Analyzing work...", "Analyse en cours...") : t("Refresh Decision Brief", "Actualiser l'analyse")}
          </button>
        )}
      </div>

      {workspace.buyer_info && (workspace.buyer_info.address || workspace.buyer_info.email || workspace.buyer_info.phone || workspace.buyer_info.portal_url) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
          {workspace.buyer_info.address && (
            <span><strong>{t("Address:", "Adresse :")}</strong> {workspace.buyer_info.address}</span>
          )}
          {(workspace.buyer_info.contact_name || workspace.buyer_info.email || workspace.buyer_info.phone) && (
            <span>
              <strong>{t("Contact:", "Contact :")}</strong>{" "}
              {[workspace.buyer_info.contact_name, workspace.buyer_info.email, workspace.buyer_info.phone].filter(Boolean).join(" • ")}
            </span>
          )}
          {workspace.buyer_info.portal_url && (
            <a
              href={workspace.buyer_info.portal_url}
              target="_blank"
              rel="noreferrer"
              className="font-semibold text-blue-700 underline hover:text-blue-900"
            >
              {t("Buyer Portal (DCE)", "Profil acheteur (DCE)")}
            </a>
          )}
        </div>
      )}

      {brief?.actual_work ? (
        <div className="space-y-2.5 rounded-lg border border-indigo-200 bg-indigo-50/50 p-3.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded px-2 py-0.5 text-[11px] font-bold ${
              brief.verdict_hint === "GO"
                ? "bg-emerald-100 text-emerald-900"
                : brief.verdict_hint === "NO-GO"
                  ? "bg-rose-100 text-rose-900"
                  : "bg-amber-100 text-amber-900"
            }`}>
              {t("AI Hint:", "Avis IA :")} {brief.verdict_hint || "REVIEW"}
            </span>
            {brief.verdict_reason && <span className="font-medium text-slate-800">{brief.verdict_reason}</span>}
          </div>
          <div>
            <div className="font-bold text-slate-900">{t("What the actual work is", "Travaux et prestations demandés")}</div>
            <p className="mt-0.5 leading-relaxed text-slate-700">{brief.actual_work}</p>
          </div>
          {brief.fit_for_tradister && (
            <div>
              <div className="font-bold text-slate-900">{t("Can TRADISTER deliver it?", "Adéquation pour TRADISTER")}</div>
              <p className="mt-0.5 leading-relaxed text-slate-700">{brief.fit_for_tradister}</p>
            </div>
          )}
          {brief.dealbreakers && brief.dealbreakers.length > 0 && (
            <div>
              <div className="font-bold text-rose-900">{t("Watch-outs / Dealbreakers", "Points bloquants / Vigilance")}</div>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-rose-950">
                {brief.dealbreakers.map((d, i) => <li key={i}>{d}</li>)}
              </ul>
            </div>
          )}
        </div>
      ) : briefLoading && !isDecisionLocked ? (
        <p className="rounded-lg border border-indigo-100 bg-indigo-50/40 p-3 text-xs text-indigo-800">
          {t("Generating work & fit decision brief from DCE...", "Génération de l'analyse d'adéquation depuis le DCE...")}
        </p>
      ) : null}
      {(flow.evidence ?? []).length > 0 && <details className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-sm"><summary className="cursor-pointer font-medium text-slate-800">{t("Evidence from the DCE","Extraits du DCE")} ({flow.evidence?.length})</summary><ul className="mt-2 max-h-56 space-y-2 overflow-y-auto pt-1">{flow.evidence?.map((line, i) => <li key={i} className="text-xs"><b>{line.role} · {line.file}</b><div className="text-slate-600">{line.excerpt}</div></li>)}</ul></details>}
      <label className="block space-y-1 text-sm font-medium">
        <span>{t("Decision notes", "Motif de la décision")}</span>
        <textarea
          className={field + " w-full"} rows={3} maxLength={4000}
          value={isDecisionLocked ? flow.decision_notes ?? "" : notes}
          readOnly={isDecisionLocked} disabled={busy} onChange={(e) => setNotes(e.target.value)}
          aria-describedby={isDecisionLocked ? undefined : "approval-requirements"}
          placeholder={t("Summarize why you can bid and cite the relevant DCE section.", "Expliquez pourquoi vous pouvez répondre et citez la section pertinente du DCE.")}
        />
      </label>
      {approved && <p className="text-sm text-slate-600">{t("The approved decision is read-only.", "La décision approuvée est en lecture seule.")}</p>}
      {!isDecisionLocked && (
        <div className="space-y-2">
          <div id="approval-requirements" className="space-y-1 text-sm text-slate-700">
            <p>{t(
              "Approving GO confirms that TRADISTER meets the mandatory eligibility requirements in the DCE.",
              "En approuvant GO, vous confirmez que TRADISTER satisfait aux conditions d’éligibilité obligatoires du DCE."
            )}</p>
            {!hasDce && <p className="text-amber-900">{t("Upload the DCE in step 1 before approving GO.", "Ajoutez le DCE à l’étape 1 avant d’approuver GO.")}</p>}
            {!approvalNotes && <p className="text-amber-900">{t("Enter decision notes to enable Approve GO.", "Indiquez le motif de la décision pour activer le bouton Approuver GO.")}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {(["approve", "review", "reject"] as const).map((decision) => (
              <button
                key={decision} type="button" className={button}
                disabled={busy || (decision === "approve" && (!hasDce || !approvalNotes))}
                onClick={() => act(async () => {
                  await update({
                    decision,
                    decision_notes: approvalNotes,
                    ...(decision === "approve" ? { eligibility: "verified" } : {}),
                  });
                  if (decision === "approve") onStageChange(3);
                })}
              >
                {decision === "approve" ? t("Approve GO", "Approuver GO") : decision === "reject" ? t("Reject NO-GO", "Rejeter NO-GO") : t("Keep in review", "Conserver REVIEW")}
              </button>
            ))}
          </div>
          {busy && <p role="status" className="text-sm text-slate-600">{t("Working…", "Traitement en cours…")}</p>}
        </div>
      )}
      {feedback.length > 0 && (
        <ul role="alert" className="rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
          {feedback.map((line, i) => <li key={i}>{line}</li>)}
        </ul>
      )}
      <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-xs">
        <span>{t("Saved decision", "Décision enregistrée")} · <strong>{savedDecision}</strong></span>
        <div className="flex gap-2">
          <button type="button" onClick={()=>onStageChange(1)} className="rounded border border-slate-300 px-3 py-1 font-semibold text-slate-700 hover:bg-slate-50">← {t("Back","Retour")}</button>
          {approved && <button type="button" onClick={()=>onStageChange(3)} className="rounded bg-slate-900 px-3 py-1 font-semibold text-white hover:bg-slate-800">{t("Next: Documents →","Suivant : Pièces →")}</button>}
        </div>
      </div>
    </section>}

    {activeStage === 3 && <section className={panel} id="documents">
      <h3 className="font-semibold">{t("Required Documents","Pièces requises")}</h3>
      <p className="text-sm text-slate-600">{t("Compare the checklist below to the official RC. Add omitted items and record the exact source. Obtain missing signed forms and certificates from the buyer’s portal or the issuing body, then upload them.","Comparez la liste ci-dessous au RC. Ajoutez les pièces manquantes et leur référence. Récupérez les formulaires et certificats sur le profil acheteur ou auprès de l’organisme émetteur, puis joignez-les.")}</p>
      {!isLocked && <div className="flex flex-wrap gap-2">
        <input className={field} value={newItem} onChange={e=>setNewItem(e.target.value)} placeholder={t("Required document","Pièce obligatoire")}/>
        <input className={field} value={newSource} onChange={e=>setNewSource(e.target.value)} placeholder={t("File and section","Fichier et section")}/>
        <button type="button" className={button} disabled={busy || !newItem.trim() || !newSource.trim()} onClick={()=>act(async()=>{
          const item={id:crypto.randomUUID(),item:newItem.trim(),source:newSource.trim(),mandatory:true,checked:false,human_review_required:true};
          const next=await apiFetch<TenderWorkspace>(`/workspaces/${workspace.id}`,{method:"PATCH",body:JSON.stringify({compliance_checklist:[...workspace.compliance_checklist,item],memoire_sections:workspace.memoire_sections})});
          onChange(next);setNewItem("");setNewSource("");
        })}>{t("Add requirement","Ajouter la pièce")}</button>
        <button type="button" className={button} disabled={busy || !workspace.dce_files.length} onClick={()=>act(async()=>{await saveEdits(); const next = !flow.requirements_reviewed; await update({requirements_reviewed:next}); if (next) onStageChange(4);})}>
          {flow.requirements_reviewed?t("Reopen requirements review","Rouvrir la revue"):t("Confirm complete requirements","Confirmer la liste officielle")}
        </button>
      </div>}
      {requirement && !isLocked && <button type="button" className="text-sm text-blue-800 underline" disabled={busy} onClick={()=>act(async()=>{
        const next=await apiFetch<TenderWorkspace>(`/workspaces/${workspace.id}`,{method:"PATCH",body:JSON.stringify({
          compliance_checklist:workspace.compliance_checklist.map(item=>item.id===requirement?{...item,mandatory:!item.mandatory,checked:false}:item),
          memoire_sections:workspace.memoire_sections
        })});onChange(next);
      })}>{t("Toggle selected item mandatory / optional","Basculer la pièce sélectionnée obligatoire / facultative")}</button>}
      {approved && !isLocked && <div className="flex flex-wrap items-center gap-2">
        <select className={field} value={requirement} onChange={e=>setRequirement(e.target.value)}>
          <option value="">{t("Select requirement","Sélectionner une pièce")}</option>
          {workspace.compliance_checklist.map(i=><option key={i.id} value={i.id}>{i.item}</option>)}
        </select>
        <label className="text-sm">{t("Upload official file","Joindre la pièce officielle")} <input type="file" disabled={busy || !requirement} onChange={e=>{const f=e.target.files?.[0];if(f) void attach("response",f);e.target.value="";}}/></label>
        <button type="button" className={button} disabled={busy} onClick={()=>act(async()=>setBibliography(await apiFetch<KnowledgeDocument[]>("/knowledge-base")))}>{t("Load Knowledge Base","Charger la base documentaire")}</button>
        {bibliography.length>0 && <><select className={field} value={knowledgeId} onChange={e=>setKnowledgeId(e.target.value)}><option value="">{t("Select company document","Choisir un document interne")}</option>{bibliography.map(d=><option key={d.id} value={d.id}>{d.title}</option>)}</select>
        <button type="button" className={button} disabled={busy || !knowledgeId || !requirement} onClick={()=>attach("response")}>{t("Attach selected document","Joindre le document")}</button></>}
        <select className={field} value={generatedKind} onChange={e=>setGeneratedKind(e.target.value as "technical"|"administrative")}><option value="technical">{t("Technical draft","Mémoire technique")}</option><option value="administrative">{t("Administrative note","Note administrative")}</option></select>
        <button type="button" className={button} disabled={busy || !requirement} onClick={()=>act(async()=>{await saveEdits();await update({generated_items:{...flow.generated_items,[requirement]:generatedKind}});})}>{t("Use generated document","Utiliser le document généré")}</button>
      </div>}
      <ul className="text-sm">{flow.documents?.filter(d=>d.kind==="response").map(d=><li key={d.id}>{d.filename} · {workspace.compliance_checklist.find(i=>i.id===d.requirement_id)?.item ?? t("Needs assignment","À réaffecter")} {!isLocked && <button type="button" className="text-rose-700 underline" disabled={busy} onClick={()=>act(async()=>onChange(await apiFetch<TenderWorkspace>(path+"/documents/"+d.id,{method:"DELETE"})))}>{t("Remove","Retirer")}</button>}</li>)}
      {Object.entries(flow.generated_items ?? {}).map(([id,kind])=><li key={id}>{workspace.compliance_checklist.find(i=>i.id===id)?.item} · {kind === "technical"?t("Technical draft","Mémoire technique"):t("Administrative note","Note administrative")}</li>)}</ul>
      <div className="flex justify-between border-t border-slate-100 pt-2 text-xs">
        <button type="button" onClick={()=>onStageChange(2)} className="rounded border border-slate-300 px-3 py-1 font-semibold text-slate-700 hover:bg-slate-50">← {t("Back","Retour")}</button>
        <button type="button" onClick={()=>onStageChange(4)} className="rounded bg-slate-900 px-3 py-1 font-semibold text-white hover:bg-slate-800">{t("Next: Response →","Suivant : Réponse →")}</button>
      </div>
    </section>}

    {activeStage === 4 && <section className={panel} id="drafts">
      <h3 className="font-semibold">{t("Prepare Response","Préparer la réponse")}</h3>
      <button type="button" className={button} disabled={busy || isLocked || !approved} onClick={()=>act(async()=>{await saveEdits();const ws=await update({},"/generate","POST");setDraft(ws.response_workflow?.admin_draft || "");})}>
        {t("Generate Technical Proposal and administrative draft","Générer le mémoire technique et le brouillon administratif")}
      </button>
      <label className="block text-sm">{t("Administrative draft. Edit and keep the official forms attached separately.","Brouillon administratif. Modifiez-le et joignez séparément les formulaires officiels.")}<textarea className={field+" mt-1 w-full"} rows={6} value={draft} disabled={isLocked} onChange={e=>setDraft(e.target.value)}/></label>
      <button type="button" className={button} disabled={busy || isLocked || !approved} onClick={()=>act(async()=>{await saveEdits();await update({admin_draft:draft,drafts_approved:true}); onStageChange(5);})}>{t("Save and approve both drafts","Enregistrer et valider les deux brouillons")}</button>
      <p className="text-sm text-slate-600">{t("Edit the technical sections below before approval. Verify every claim, reference and commitment.","Relisez les sections techniques ci-dessous avant validation. Vérifiez chaque capacité, référence et engagement.")}</p>
      <div className="flex justify-between border-t border-slate-100 pt-2 text-xs">
        <button type="button" onClick={()=>onStageChange(3)} className="rounded border border-slate-300 px-3 py-1 font-semibold text-slate-700 hover:bg-slate-50">← {t("Back","Retour")}</button>
        <button type="button" onClick={()=>onStageChange(5)} className="rounded bg-slate-900 px-3 py-1 font-semibold text-white hover:bg-slate-800">{t("Next: Pricing →","Suivant : Prix →")}</button>
      </div>
    </section>}

    {activeStage === 5 && <section className={panel} id="pricing">
      <h3 className="font-semibold">{t("Pricing and profitability, excluding VAT","Prix et rentabilité, hors TVA")}</h3>
      <div className="grid gap-2 sm:grid-cols-4">{(["labour","overhead","other","margin"] as const).map((k,i)=><label key={k} className="text-sm">{[t("Labour (€)","Main-d’œuvre (€)"),t("Overhead (€)","Frais indirects (€)"),t("Other costs (€)","Autres coûts (€)"),t("Target gross margin (%)","Marge brute cible (%)")][i]}<input type="number" min={0} step="0.01" className={field+" mt-1 w-full"} value={localCost[k]} onChange={e=>setLocalCost({...localCost,[k]:e.target.value})} disabled={isLocked}/></label>)}</div>
      <button type="button" className={button} disabled={busy || isLocked || !approved} onClick={()=>act(async()=>{await saveEdits();await update(localCost,"/pricing","POST");})}>{t("Calculate Pricing","Calculer le prix")}</button>
      {flow.pricing && <p className="text-sm">{t("Calculated offer","Offre calculée")} {flow.pricing.price} € · {t("Cost","Coût")} {flow.pricing.cost} € · {t("Gross profit","Marge brute")} {flow.pricing.profit} €</p>}
      <button type="button" className={button} disabled={busy || isLocked || !flow.pricing || !approved} onClick={()=>act(async()=>{await saveEdits();await update({price_approved:true}); onStageChange(6);})}>{flow.price_approved?t("Price approved","Prix validé"):t("Approve calculated price","Valider le prix calculé")}</button>
      <div className="flex justify-between border-t border-slate-100 pt-2 text-xs">
        <button type="button" onClick={()=>onStageChange(4)} className="rounded border border-slate-300 px-3 py-1 font-semibold text-slate-700 hover:bg-slate-50">← {t("Back","Retour")}</button>
        <button type="button" onClick={()=>onStageChange(6)} className="rounded bg-slate-900 px-3 py-1 font-semibold text-white hover:bg-slate-800">{t("Next: Submit →","Suivant : Dépôt →")}</button>
      </div>
    </section>}

    {activeStage === 6 && <section className={panel} id="submit">
      <h3 className="font-semibold">{t("Validate, export and submit","Valider, exporter et déposer")}</h3>
      <p className="text-sm text-slate-600">{t("Confirm the deadline using the official portal and enter it in UTC. Submit the package manually on that portal, then upload its receipt.","Vérifiez la date officielle et saisissez-la en UTC. Déposez le dossier manuellement sur le profil acheteur, puis joignez l’accusé.")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label={t("Official deadline UTC","Échéance officielle UTC")} className={field} type="datetime-local" value={deadline} disabled={isLocked} onChange={e=>setDeadline(e.target.value)}/>
        {deadline && <span className="text-xs font-medium text-slate-600">({formatCet(deadline)})</span>}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy || isLocked} onClick={()=>act(async()=>{
          await saveEdits();
          if (deadline) await update({approved_deadline:new Date(deadline+"Z").toISOString()});
          const result=await apiFetch<{valid:boolean;issues:string[]}>(path+"/validate",{method:"POST"});
          setFeedback(result.valid?[t("Response validated. Download the package and submit it on the official portal.","Dossier validé. Téléchargez-le et déposez-le sur le portail officiel.")]:result.issues);
        })}>{t("Validate Submission","Valider le dossier")}</button>
        <button type="button" className={button} disabled={busy} onClick={()=>act(async()=>{
          await download("/package",`tradister-reponse-${workspace.id}.zip`);
        })}>{t("Download Response Package","Télécharger le dossier ZIP")}</button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm">{t("Official procurement portal URL","Adresse du profil acheteur")} <input className={field} type="url" value={portal} disabled={isLocked} onChange={e=>setPortal(e.target.value)}/></label>
        {!isLocked && <button type="button" className={button} disabled={busy || !portal} onClick={()=>act(async()=>{await saveEdits();await update({portal_url:portal});})}>{t("Save portal URL","Enregistrer l’adresse")}</button>}
        {flow.portal_url && <a className="text-blue-800 underline" href={flow.portal_url} target="_blank" rel="noreferrer">{t("Open official portal","Ouvrir le portail officiel")}</a>}
      </div>
      {!isLocked && <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm">{t("Portal receipt","Accusé de dépôt")} <input type="file" disabled={busy || !approved} onChange={e=>{const f=e.target.files?.[0];if(f)void attach("receipt",f);e.target.value="";}}/></label>
        {flow.documents?.filter(d=>d.kind==="receipt").map(d=><span className="text-sm" key={d.id}>{d.filename}</span>)}
        <input className={field} placeholder={t("Receipt reference","Référence de dépôt")} value={receiptRef} onChange={e=>setReceiptRef(e.target.value)}/>
        <label className="text-sm">{t("Submission time (UTC)","Dépôt (UTC)")} <input className={field} type="datetime-local" value={submittedAt} onChange={e=>setSubmittedAt(e.target.value)}/></label>
        {submittedAt && <span className="text-xs font-medium text-slate-600">({formatCet(submittedAt)})</span>}
        <button type="button" className={button} disabled={busy || !receiptRef.trim() || !submittedAt} onClick={()=>act(async()=>{await update({reference:receiptRef,submitted_at:new Date(submittedAt+"Z").toISOString()},"/submit","POST");})}>{t("Mark as Submitted","Marquer comme déposé")}</button>
      </div>}
      {flow.submission && <div className="text-sm">{flow.submission.reference} · {new Date(flow.submission.submitted_at).toLocaleString()}
        {flow.documents?.filter(doc=>doc.kind==="receipt").map(doc=><button type="button" key={doc.id} className="ml-2 text-blue-800 underline"
          onClick={()=>act(()=>download("/documents/"+doc.id,doc.filename,"GET"))}>{doc.filename}</button>)}
        <label className="ml-3">{t("Tender outcome","Résultat")} <select className={field} value={flow.outcome || "pending"} onChange={e=>{const outcome=e.target.value;void act(async()=>{await update({outcome});});}} disabled={busy}>
        <option value="pending">{t("Pending","En attente")}</option><option value="won">{t("Won","Remporté")}</option><option value="lost">{t("Lost","Perdu")}</option><option value="withdrawn">{t("Withdrawn","Retiré")}</option></select></label>
      </div>}
      {feedback.length>0 && <ul className="rounded bg-slate-100 p-3 text-sm text-slate-800" aria-live="polite">{feedback.map((line,i)=><li key={i}>{line}</li>)}</ul>}
      <div className="flex justify-start border-t border-slate-100 pt-2 text-xs">
        <button type="button" onClick={()=>onStageChange(5)} className="rounded border border-slate-300 px-3 py-1 font-semibold text-slate-700 hover:bg-slate-50">← {t("Back","Retour")}</button>
      </div>
    </section>}
  </div>;
}
