from __future__ import annotations

from datetime import datetime, timezone
import json
import re
import uuid
import zipfile
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from sqlalchemy import desc, or_, select
from sqlalchemy.orm import Session

from app.auth import require_auth
from app.config import get_settings
from app.database import get_db
from app.models.db_models import DocumentChunk, TenderNotice, TenderWorkspace
from app.schemas import WorkspaceCreateRequest, WorkspaceOut, WorkspaceUpdateRequest
from app.services.dce_parser import process_uploaded_dce_files
from app.services.llm_analyzer import LlmAnalyzer
from app.services.mega_sync import ensure_portal_code, sync_workspace_to_mega_async
from app.services.rag_engine import RagEngine
from app.services.response_workflow import workspace_lock_reason
from app.worker import get_or_create_company_profile

router = APIRouter(prefix="/workspaces", tags=["workspaces"], dependencies=[Depends(require_auth)])


def _extract_buyer_info(notice: TenderNotice) -> dict[str, str | None]:
    """Extract buyer address, contact name/email/phone, and portal URL from notice raw_payload."""
    rp = notice.raw_payload or {}
    if not isinstance(rp, dict):
        rp = {}
    donnees = rp.get("donnees")
    if isinstance(donnees, str):
        try:
            donnees = json.loads(donnees)
        except Exception:
            donnees = {}
    if not isinstance(donnees, dict):
        donnees = {}

    org: dict[str, Any] = {}
    comm: dict[str, Any] = {}
    for section in donnees.values():
        if not isinstance(section, dict):
            continue
        if isinstance(section.get("organisme"), dict):
            org = section["organisme"]
        initial = section.get("initial")
        if isinstance(initial, dict) and isinstance(initial.get("communication"), dict):
            comm = initial["communication"]
        if isinstance(section.get("communication"), dict) and not comm:
            comm = section["communication"]

    street = str(org.get("adresse") or rp.get("adresse") or "").strip()
    cp = str(org.get("cp") or org.get("codePostal") or "").strip()
    city = str(org.get("ville") or rp.get("buyer-city") or "").strip()
    dept = str(notice.department or "").strip()
    loc_parts = [p for p in [street, " ".join(x for x in [cp, city] if x)] if p]
    if not loc_parts and dept:
        loc_parts.append(f"Dept. {dept}")
    address = ", ".join(loc_parts) if loc_parts else None

    portal_url = (
        comm.get("urlDocConsul")
        or comm.get("urlProfilAcheteur")
        or comm.get("urlAcheteur")
        or rp.get("url_profil")
        or None
    )
    return {
        "address": address,
        "contact_name": str(comm.get("nomContact") or "").strip() or None,
        "email": str(comm.get("adresseMailContact") or comm.get("courriel") or "").strip() or None,
        "phone": str(comm.get("telContact") or comm.get("telephone") or "").strip() or None,
        "portal_url": str(portal_url).strip() if portal_url else None,
    }


def _with_en_translations(db: Session, workspaces: list[TenderWorkspace]) -> list[WorkspaceOut]:
    notice_ids = [ws.tender_notice_id for ws in workspaces if ws.tender_notice_id is not None]
    notices_by_id: dict[int, TenderNotice] = {}
    if notice_ids:
        for n in db.execute(select(TenderNotice).where(TenderNotice.id.in_(notice_ids))).scalars().all():
            notices_by_id[n.id] = n
    out: list[WorkspaceOut] = []
    for ws in workspaces:
        item = WorkspaceOut.model_validate(ws)
        item.portal_code = (ws.response_workflow or {}).get("portal_code") or f"TRD-{(ws.created_at or datetime.now(timezone.utc)).year}-{ws.id:04d}"
        notice = notices_by_id.get(ws.tender_notice_id) if ws.tender_notice_id else None
        if notice:
            item.boamp_url = notice.boamp_url
            item.source = notice.source
            item.tender_status = notice.status
            if notice.deadline_date:
                dl = notice.deadline_date if notice.deadline_date.tzinfo else notice.deadline_date.replace(tzinfo=timezone.utc)
                now = datetime.now(timezone.utc)
                item.deadline_date = dl
                item.days_remaining = (dl - now).days
                item.is_expired = dl < now
            item.buyer_info = _extract_buyer_info(notice)
            if isinstance(notice.translations, dict):
                en = notice.translations.get("en")
                if isinstance(en, dict):
                    item.title_en = en.get("title") or None
                    item.buyer_name_en = en.get("buyer_name") or None
        out.append(item)
    return out


@router.get("", response_model=list[WorkspaceOut])
def list_workspaces(db: Session = Depends(get_db)) -> list[WorkspaceOut]:
    stmt = (
        select(TenderWorkspace)
        .outerjoin(TenderNotice, TenderWorkspace.tender_notice_id == TenderNotice.id)
        .where(
            or_(
                TenderWorkspace.tender_notice_id.is_(None),
                TenderNotice.status.in_(["in_progress", "completed", "rejected"]),
            )
        )
        .order_by(desc(TenderWorkspace.updated_at))
    )
    return _with_en_translations(db, list(db.execute(stmt).scalars().all()))


@router.post("", response_model=WorkspaceOut)
def create_workspace(
    payload: WorkspaceCreateRequest,
    db: Session = Depends(get_db),
) -> TenderWorkspace:
    buyer_name = payload.buyer_name
    reference_code = payload.reference_code
    title = payload.title

    if payload.tender_notice_id:
        notice = db.scalar(select(TenderNotice).where(TenderNotice.id == payload.tender_notice_id).with_for_update())
        if not notice:
            raise HTTPException(404, "Tender not found.")
        existing = db.scalar(select(TenderWorkspace).where(TenderWorkspace.tender_notice_id == notice.id)
                             .order_by(TenderWorkspace.updated_at.desc()).limit(1))
        if existing:
            return existing
        if notice:
            buyer_name = buyer_name or notice.buyer_name
            reference_code = reference_code or notice.boamp_id
            title = title or notice.title

    ws = TenderWorkspace(
        tender_notice_id=payload.tender_notice_id,
        title=title[:512],
        buyer_name=buyer_name[:255] if buyer_name else None,
        reference_code=reference_code[:128] if reference_code else None,
    )
    db.add(ws)
    db.flush()
    ensure_portal_code(ws)
    db.commit()
    db.refresh(ws)
    sync_workspace_to_mega_async(ws.id)
    return ws


@router.get("/{workspace_id}", response_model=WorkspaceOut)
def get_workspace(workspace_id: int, db: Session = Depends(get_db)) -> WorkspaceOut:
    ws = db.get(TenderWorkspace, workspace_id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")
    return _with_en_translations(db, [ws])[0]


@router.post("/{workspace_id}/decision-brief", response_model=WorkspaceOut)
def generate_decision_brief(
    workspace_id: int,
    lang: str = Query(default="en", pattern="^(fr|en)$"),
    force: bool = Query(default=False),
    db: Session = Depends(get_db),
) -> WorkspaceOut:
    ws = db.get(TenderWorkspace, workspace_id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")

    flow = dict(ws.response_workflow or {})
    briefs = dict(flow.get("go_no_go_brief") or {})
    if not force and isinstance(briefs.get(lang), dict) and briefs[lang].get("actual_work"):
        return _with_en_translations(db, [ws])[0]
    notice = db.get(TenderNotice, ws.tender_notice_id) if ws.tender_notice_id else None
    if flow.get("decision") == "approve" or workspace_lock_reason(ws, notice):
        return _with_en_translations(db, [ws])[0]

    excerpts = []
    for role, limit in (("RC", 17), ("CCTP", 26), ("CCAP", 8)):
        chunks = db.scalars(
            select(DocumentChunk)
            .where(DocumentChunk.tender_workspace_id == ws.id, DocumentChunk.document_role == role)
            .order_by(DocumentChunk.id)
        ).all()
        if len(chunks) > limit:
            indexes = {i * (len(chunks) - 1) // (limit - 1) for i in range(limit)}
            chunks = [chunk for i, chunk in enumerate(chunks) if i in indexes]
        excerpts.extend(f"[{role}] {chunk.content}" for chunk in chunks if chunk.content)
    if not excerpts:
        chunks = db.scalars(
            select(DocumentChunk).where(DocumentChunk.tender_workspace_id == ws.id)
            .order_by(DocumentChunk.id).limit(24)
        ).all()
        excerpts = [f"[{chunk.document_role}] {chunk.content}" for chunk in chunks if chunk.content]
    if not excerpts:
        return _with_en_translations(db, [ws])[0]

    profile = get_or_create_company_profile(db)
    brief = LlmAnalyzer().generate_go_no_go_brief(excerpts, profile, lang=lang)
    if brief:
        db.refresh(ws, with_for_update=True)
        flow = dict(ws.response_workflow or {})
        if flow.get("decision") != "approve":
            flow["go_no_go_brief"] = {**(flow.get("go_no_go_brief") or {}), lang: brief}
            ws.response_workflow = flow
            db.commit()
            db.refresh(ws)
    return _with_en_translations(db, [ws])[0]


@router.post("/{workspace_id}/translate-en", response_model=WorkspaceOut)
def translate_workspace_en(
    workspace_id: int,
    db: Session = Depends(get_db),
) -> WorkspaceOut:
    ws = db.get(TenderWorkspace, workspace_id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")

    flow = dict(ws.response_workflow or {})
    if isinstance(flow.get("en_translations"), dict) and flow["en_translations"]:
        return _with_en_translations(db, [ws])[0]

    payload = {
        "dce_summary": flow.get("dce_summary") or "",
        "site_visit_details": ws.site_visit_details or "",
        "evaluation_criteria": ws.evaluation_criteria or [],
        "flagged_financial_legal": [
            {
                "clause_or_sheet": f.get("clause_or_sheet", ""),
                "risk_level": f.get("risk_level", ""),
                "summary": f.get("summary", ""),
                "action": f.get("action", ""),
            }
            for f in (ws.flagged_financial_legal or [])
        ],
        "compliance_checklist": {
            str(item.get("id")): {
                "item": item.get("item", ""),
                "notes": item.get("notes", ""),
            }
            for item in (ws.compliance_checklist or [])
            if isinstance(item, dict) and item.get("id")
        },
        "memoire_sections": {
            str(sec.get("id")): {
                "title": sec.get("title", ""),
                "cctp_requirement": sec.get("cctp_requirement", ""),
                "weight_hint": sec.get("weight_hint", ""),
            }
            for sec in (ws.memoire_sections or [])
            if isinstance(sec, dict) and sec.get("id")
        },
    }
    translated = LlmAnalyzer().translate_workspace_to_en(payload)
    if translated:
        db.refresh(ws, with_for_update=True)
        ws.response_workflow = {**(ws.response_workflow or {}), "en_translations": translated}
        db.commit()
        db.refresh(ws)
    return _with_en_translations(db, [ws])[0]


@router.patch("/{workspace_id}", response_model=WorkspaceOut)
def update_workspace(
    workspace_id: int,
    payload: WorkspaceUpdateRequest,
    db: Session = Depends(get_db),
) -> TenderWorkspace:
    ws = db.get(TenderWorkspace, workspace_id, with_for_update=True)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")

    notice = db.get(TenderNotice, ws.tender_notice_id) if ws.tender_notice_id else None
    if reason := workspace_lock_reason(ws, notice):
        raise HTTPException(409, reason)
    if payload.memoire_sections is not None and payload.memoire_sections != ws.memoire_sections:
        ws.response_workflow = {**(ws.response_workflow or {}), "drafts_approved": False}

    if payload.title is not None:
        ws.title = payload.title[:512]
    if payload.buyer_name is not None:
        ws.buyer_name = payload.buyer_name[:255]
    if payload.reference_code is not None:
        ws.reference_code = payload.reference_code[:128]
    if payload.compliance_checklist is not None:
        old_scope = [{k: v for k, v in item.items() if k != "checked"} for item in ws.compliance_checklist]
        new_scope = [{k: v for k, v in item.items() if k != "checked"} for item in payload.compliance_checklist]
        if new_scope != old_scope:
            flow = {**(ws.response_workflow or {}), "requirements_reviewed": False}
            ids = {item.get("id") for item in payload.compliance_checklist}
            if isinstance(flow.get("generated_items"), dict):
                flow["generated_items"] = {
                    item_id: kind for item_id, kind in flow["generated_items"].items() if item_id in ids
                }
            ws.response_workflow = flow
        ws.compliance_checklist = payload.compliance_checklist
    if payload.memoire_sections is not None:
        ws.memoire_sections = payload.memoire_sections

    db.commit()
    db.refresh(ws)
    return ws


@router.post("/{workspace_id}/upload-dce", response_model=WorkspaceOut)
async def upload_dce_archive(
    workspace_id: int,
    files: list[UploadFile] = File(...),
    replace: bool = Query(default=False),
    db: Session = Depends(get_db),
) -> WorkspaceOut:
    ws = db.get(TenderWorkspace, workspace_id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")

    notice = db.get(TenderNotice, ws.tender_notice_id) if ws.tender_notice_id else None
    if reason := workspace_lock_reason(ws, notice):
        raise HTTPException(409, reason)
    if not files or len(files) > 20:
        raise HTTPException(400, "Upload between 1 and 20 files.")
    remaining = 50 * 1024 * 1024
    settings = get_settings()
    ws_dir = settings.dce_dir / f"ws_{ws.id}"
    ws_dir.mkdir(parents=True, exist_ok=True)

    saved_paths: list[Path] = []
    for upload in files:
        safe_name = Path(upload.filename or "dce_file").name
        dest = ws_dir / f"{uuid.uuid4().hex[:8]}_{safe_name}"
        raw = await upload.read(remaining + 1)
        if len(raw) > remaining:
            raise HTTPException(413, "Total DCE upload exceeds 50 MiB.")
        remaining -= len(raw)
        dest.write_bytes(raw)
        saved_paths.append(dest)

    try:
        expanded = 0
        for path in saved_paths:
            if path.suffix.lower() == ".zip":
                with zipfile.ZipFile(path) as archive:
                    expanded += sum(item.file_size for item in archive.infolist())
        if expanded > 150 * 1024 * 1024:
            raise ValueError("Combined ZIP expansion exceeds 150 MiB.")
        parsed_docs = process_uploaded_dce_files(saved_paths, ws_dir)
    except (ValueError, zipfile.BadZipFile) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not any(doc.text.strip() for doc in parsed_docs):
        raise HTTPException(422, "The DCE has no readable text. Upload a text-readable version.")
    profile = get_or_create_company_profile(db)
    rag = RagEngine()
    rag.index_dce_documents(db, ws, parsed_docs)

    analyzer = LlmAnalyzer()
    analysis = analyzer.analyze_dce_documents(parsed_docs, profile)

    if replace:
        existing_by_name: dict[str, Any] = {}
        ws.memoire_sections = []
    else:
        existing_by_name = {f.get("filename"): f for f in (ws.dce_files or []) if isinstance(f, dict) and f.get("filename")}
    for doc in parsed_docs:
        existing_by_name[doc.filename] = {
            "filename": doc.filename,
            "role": doc.role,
            "size": doc.size,
            "extracted_chars": len(doc.text),
            "notes": doc.notes,
        }

    ws.dce_files = list(existing_by_name.values())
    deadline = analysis.get("submission_deadline")
    if not deadline and ws.tender_notice_id:
        notice = db.get(TenderNotice, ws.tender_notice_id)
        if notice and notice.deadline_date:
            dt_utc = notice.deadline_date if notice.deadline_date.tzinfo else notice.deadline_date.replace(tzinfo=ZoneInfo("UTC"))
            dt_paris = dt_utc.astimezone(ZoneInfo("Europe/Paris"))
            deadline = f"{dt_utc.strftime('%d/%m/%Y %H:%M UTC')} ({dt_paris.strftime('%H:%M %Z')})"
    ws.submission_deadline = deadline
    ws.site_visit_required = bool(analysis.get("site_visit_required", False))
    ws.site_visit_details = analysis.get("site_visit_details")
    ws.lots = analysis.get("lots", [])
    ws.evaluation_criteria = analysis.get("evaluation_criteria", [])
    ws.compliance_checklist = analysis.get("compliance_checklist", [])
    ws.flagged_financial_legal = analysis.get("flagged_financial_legal", [])
    if not ws.memoire_sections and analysis.get("proposed_outline"):
        ws.memoire_sections = [
            {
                "id": str(sec.get("id") or f"sec_{idx + 1}"),
                "title": sec.get("title") or f"Section {idx + 1}",
                "cctp_requirement": sec.get("cctp_requirement") or "",
                "weight_hint": sec.get("weight_hint") or "",
                "draft_markdown": "",
                "citations": [],
            }
            for idx, sec in enumerate(analysis.get("proposed_outline") or [])
            if isinstance(sec, dict)
        ]

    # Preserve edited sections. A new DCE requires a fresh decision and validation.
    previous = ws.response_workflow or {}
    snippets = []
    pattern = re.compile(r"obligatoire|must|mandatory|shall|deadline|date limite|certificat|références|turnover|assurance|insurance|submission", re.I)
    for doc in parsed_docs:
        for line in doc.text.splitlines():
            if len(snippets) >= 24:
                break
            if pattern.search(line):
                snippets.append({"file": doc.filename, "role": doc.role, "excerpt": line.strip()[:350]})
    checklist = []
    for item in ws.compliance_checklist:
        if not isinstance(item, dict):
            continue
        source = str(item.get("source") or "DCE")
        checklist.append({**item, "id": str(item.get("id") or uuid.uuid4().hex), "source": source,
                          "checked": False, "human_review_required": True})
    ws.compliance_checklist = checklist
    ws.response_workflow = {
        "recommendation": "REVIEW",
        "portal_code": previous.get("portal_code"),
        "mega_folder_name": previous.get("mega_folder_name"),
        "mega_parent": previous.get("mega_parent"),
        "go_no_go_brief": {"fr": analysis["go_no_go_brief"]} if isinstance(analysis.get("go_no_go_brief"), dict) else {},
        "portal_url": previous.get("portal_url"),
        "evidence": snippets,
        "outline": analysis.get("proposed_outline") or [],
        "admin_draft": previous.get("admin_draft", ""),
        "pricing": previous.get("pricing"),
        "drafts_approved": False,
        "requirements_reviewed": False,
        "documents": [{**doc, "requirement_id": ""} for doc in previous.get("documents", [])],
    }
    ensure_portal_code(ws)
    db.commit()
    db.refresh(ws)
    sync_workspace_to_mega_async(ws.id)
    return _with_en_translations(db, [ws])[0]


@router.post("/{workspace_id}/sections/{section_id}/regenerate", response_model=WorkspaceOut)
def regenerate_section_draft(
    workspace_id: int,
    section_id: str,
    db: Session = Depends(get_db),
) -> TenderWorkspace:
    ws = db.get(TenderWorkspace, workspace_id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")

    notice = db.get(TenderNotice, ws.tender_notice_id) if ws.tender_notice_id else None
    if reason := workspace_lock_reason(ws, notice):
        raise HTTPException(409, reason)
    profile = get_or_create_company_profile(db)
    rag = RagEngine()
    analyzer = LlmAnalyzer()

    updated_sections = []
    found = False
    for sec in ws.memoire_sections or []:
        if sec.get("id") == section_id:
            found = True
            rag_hits = rag.retrieve_knowledge_chunks(
                db, f"{sec.get('title', '')} {sec.get('cctp_requirement', '')}", top_k=5
            )
            draft_res = analyzer.draft_memoire_section(
                sec.get("title", "Section"),
                sec.get("cctp_requirement", ""),
                profile,
                rag_hits,
            )
            sec = {
                **sec,
                "draft_markdown": draft_res["draft_markdown"],
                "citations": draft_res["citations"],
            }
        updated_sections.append(sec)

    if not found:
        raise HTTPException(status_code=404, detail="Section not found")

    ws.response_workflow = {**(ws.response_workflow or {}), "drafts_approved": False}
    ws.memoire_sections = updated_sections
    db.commit()
    db.refresh(ws)
    return ws
