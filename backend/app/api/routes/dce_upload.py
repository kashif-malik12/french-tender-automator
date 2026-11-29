from __future__ import annotations

import re
import uuid
import zipfile
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from app.auth import require_auth
from app.config import get_settings
from app.database import get_db
from app.models.db_models import TenderNotice, TenderWorkspace
from app.schemas import WorkspaceCreateRequest, WorkspaceOut, WorkspaceUpdateRequest
from app.services.dce_parser import process_uploaded_dce_files
from app.services.llm_analyzer import LlmAnalyzer
from app.services.rag_engine import RagEngine
from app.worker import get_or_create_company_profile

router = APIRouter(prefix="/workspaces", tags=["workspaces"], dependencies=[Depends(require_auth)])


@router.get("", response_model=list[WorkspaceOut])
def list_workspaces(db: Session = Depends(get_db)) -> list[TenderWorkspace]:
    stmt = select(TenderWorkspace).order_by(desc(TenderWorkspace.updated_at))
    return list(db.execute(stmt).scalars().all())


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
            notice.status = "in_progress"

    ws = TenderWorkspace(
        tender_notice_id=payload.tender_notice_id,
        title=title[:512],
        buyer_name=buyer_name[:255] if buyer_name else None,
        reference_code=reference_code[:128] if reference_code else None,
    )
    db.add(ws)
    db.commit()
    db.refresh(ws)
    return ws


@router.get("/{workspace_id}", response_model=WorkspaceOut)
def get_workspace(workspace_id: int, db: Session = Depends(get_db)) -> TenderWorkspace:
    ws = db.get(TenderWorkspace, workspace_id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")
    return ws


@router.patch("/{workspace_id}", response_model=WorkspaceOut)
def update_workspace(
    workspace_id: int,
    payload: WorkspaceUpdateRequest,
    db: Session = Depends(get_db),
) -> TenderWorkspace:
    ws = db.get(TenderWorkspace, workspace_id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")

    if (ws.response_workflow or {}).get("submission"):
        raise HTTPException(409, "This response was submitted.")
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
            ws.response_workflow = {**(ws.response_workflow or {}), "requirements_reviewed": False}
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
    db: Session = Depends(get_db),
) -> TenderWorkspace:
    ws = db.get(TenderWorkspace, workspace_id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")

    if (ws.response_workflow or {}).get("submission"):
        raise HTTPException(409, "This response was submitted.")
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

    existing_files = list(ws.dce_files or [])
    for doc in parsed_docs:
        existing_files.append(
            {
                "filename": doc.filename,
                "role": doc.role,
                "size": doc.size,
                "extracted_chars": len(doc.text),
                "notes": doc.notes,
            }
        )

    ws.dce_files = existing_files
    ws.submission_deadline = analysis.get("submission_deadline")
    ws.site_visit_required = bool(analysis.get("site_visit_required", False))
    ws.site_visit_details = analysis.get("site_visit_details")
    ws.lots = analysis.get("lots", [])
    ws.evaluation_criteria = analysis.get("evaluation_criteria", [])
    ws.compliance_checklist = analysis.get("compliance_checklist", [])
    ws.flagged_financial_legal = analysis.get("flagged_financial_legal", [])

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
        "portal_url": previous.get("portal_url"),
        "evidence": snippets,
        "outline": analysis.get("proposed_outline") or [],
        "admin_draft": previous.get("admin_draft", ""),
        "pricing": previous.get("pricing"),
        "drafts_approved": False,
        "requirements_reviewed": False,
        "documents": [{**doc, "requirement_id": ""} for doc in previous.get("documents", [])],
    }
    db.commit()
    db.refresh(ws)
    return ws


@router.post("/{workspace_id}/sections/{section_id}/regenerate", response_model=WorkspaceOut)
def regenerate_section_draft(
    workspace_id: int,
    section_id: str,
    db: Session = Depends(get_db),
) -> TenderWorkspace:
    ws = db.get(TenderWorkspace, workspace_id)
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found")

    if (ws.response_workflow or {}).get("submission"):
        raise HTTPException(409, "This response was submitted.")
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
