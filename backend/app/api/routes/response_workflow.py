from __future__ import annotations

import re
import tempfile
import uuid
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Annotated, Literal
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, HttpUrl
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask

from app.auth import require_auth
from app.config import get_settings
from app.database import get_db
from app.models.db_models import KnowledgeDocument, TenderNotice, TenderWorkspace
from app.services.mega_sync import sync_workspace_to_mega_async
from app.services.rag_engine import RagEngine
from app.schemas import WorkspaceOut
from app.services.docx_builder import build_memoire_docx
from app.services.llm_analyzer import LlmAnalyzer
from app.services.rag_engine import RagEngine
from app.services.response_workflow import price_response, response_blockers, snapshot, workspace_lock_reason
from app.worker import get_or_create_company_profile

router = APIRouter(prefix="/workspaces", tags=["response"], dependencies=[Depends(require_auth)])
Amount = Annotated[Decimal, Field(ge=0, le=100_000_000, decimal_places=2)]


class ResponseUpdate(BaseModel):
    decision: Literal["approve", "review", "reject"] | None = None
    eligibility: Literal["unknown", "verified", "failed"] | None = None
    decision_notes: str | None = Field(default=None, max_length=4000)
    requirements_reviewed: bool | None = None
    approved_deadline: datetime | None = None
    portal_url: HttpUrl | None = None
    admin_draft: str | None = Field(default=None, max_length=40000)
    drafts_approved: bool | None = None
    price_approved: bool | None = None
    generated_items: dict[str, Literal["technical", "administrative"]] | None = None
    outcome: Literal["pending", "won", "lost", "withdrawn"] | None = None


class PriceInput(BaseModel):
    labour: Amount
    overhead: Amount
    other: Amount
    margin: Annotated[Decimal, Field(ge=0, lt=100, decimal_places=2)]


class Submission(BaseModel):
    reference: str = Field(min_length=1, max_length=250)
    submitted_at: datetime


def get_workspace(db, workspace_id, *, locked=False):
    stmt = select(TenderWorkspace).where(TenderWorkspace.id == workspace_id)
    ws = db.scalar(stmt.with_for_update() if locked else stmt)
    if ws is None:
        raise HTTPException(404, "Workspace not found")
    return ws


def save(db, ws, flow):
    ws.response_workflow = flow
    db.commit()
    db.refresh(ws)
    return ws


def require_editable(flow):
    if flow.get("submission"):
        raise HTTPException(409, "This response was submitted.")


def require_workspace_editable(db: Session, ws: TenderWorkspace) -> None:
    notice = db.get(TenderNotice, ws.tender_notice_id) if ws.tender_notice_id else None
    reason = workspace_lock_reason(ws, notice)
    if reason:
        raise HTTPException(409, reason)


def require_approved(flow):
    require_editable(flow)
    if flow.get("decision") != "approve" or flow.get("eligibility") != "verified":
        raise HTTPException(409, "Approve the opportunity first.")


def document_path(ws, record, db):
    settings = get_settings()
    if record.get("knowledge_id"):
        doc = db.get(KnowledgeDocument, record["knowledge_id"])
        candidate = Path(doc.storage_path).resolve() if doc else None
        root = settings.kb_dir.resolve()
    else:
        root = (settings.dce_dir / f"ws_{ws.id}" / "response").resolve()
        candidate = (root / record["stored_name"]).resolve()
    if not candidate or not candidate.is_relative_to(root) or not candidate.is_file():
        raise HTTPException(409, f"Missing document: {record['filename']}")
    return candidate


@router.patch("/{workspace_id}/response", response_model=WorkspaceOut)
def update_response(workspace_id: int, body: ResponseUpdate, db: Session = Depends(get_db)):
    ws = get_workspace(db, workspace_id, locked=True)
    flow = dict(ws.response_workflow or {})
    values = body.model_dump(exclude_unset=True, exclude_none=True, mode="json")
    if "outcome" in values:
        if not flow.get("submission") or set(values) != {"outcome"}:
            raise HTTPException(409, "Record submission before updating its outcome.")
        return save(db, ws, {**flow, **values})
    require_workspace_editable(db, ws)
    require_editable(flow)
    if flow.get("decision") == "approve" and {"decision", "decision_notes", "eligibility"}.intersection(values):
        raise HTTPException(409, "The approved GO decision is read-only.")
    if values.get("decision") == "approve" and (not ws.dce_files or (values.get("eligibility") or flow.get("eligibility")) != "verified" or not (values.get("decision_notes") or flow.get("decision_notes") or "").strip()):
        raise HTTPException(400, "Add a DCE and the reasons for approval first.")
    if body.approved_deadline and body.approved_deadline.tzinfo is None:
        raise HTTPException(400, "The deadline must include a time zone.")
    if body.portal_url and body.portal_url.scheme != "https":
        raise HTTPException(400, "Use the official HTTPS procurement portal URL.")
    if "generated_items" in values:
        ids = {x.get("id") for x in ws.compliance_checklist}
        if values["generated_items"].keys() - ids:
            raise HTTPException(400, "Unknown checklist item.")
    if "admin_draft" in values and values["admin_draft"] != flow.get("admin_draft") and "drafts_approved" not in values:
        flow["drafts_approved"] = False
    flow.update(values)
    if flow.get("eligibility") == "failed":
        flow["decision"] = "reject"
    flow.pop("validated", None)
    if flow.get("decision") == "reject" and ws.tender_notice_id:
        notice = db.get(TenderNotice, ws.tender_notice_id)
        if notice and notice.status != "completed":
            notice.status = "rejected"
    saved_ws = save(db, ws, flow)
    if flow.get("decision") == "reject":
        sync_workspace_to_mega_async(saved_ws.id)
    return saved_ws


@router.post("/{workspace_id}/response/pricing", response_model=WorkspaceOut)
def calculate_pricing(workspace_id: int, body: PriceInput, db: Session = Depends(get_db)):
    ws = get_workspace(db, workspace_id, locked=True)
    require_workspace_editable(db, ws)
    flow = dict(ws.response_workflow or {})
    require_approved(flow)
    flow["pricing"] = price_response(**body.model_dump())
    flow["price_approved"] = False
    flow.pop("validated", None)
    return save(db, ws, flow)


@router.post("/{workspace_id}/response/generate", response_model=WorkspaceOut)
def generate_response(workspace_id: int, db: Session = Depends(get_db)):
    ws = get_workspace(db, workspace_id, locked=True)
    require_workspace_editable(db, ws)
    flow = dict(ws.response_workflow or {})
    require_approved(flow)
    profile = get_or_create_company_profile(db)
    rag = RagEngine()
    analyzer = LlmAnalyzer()
    sections = []
    for section in ws.memoire_sections or flow.get("outline", []):
        if (section.get("draft_markdown") or "").strip():
            sections.append(section)
            continue
        title = section.get("title") or "Approche technique"
        requirement = section.get("cctp_requirement") or ""
        hits = rag.retrieve_knowledge_chunks(db, f"{title} {requirement}", top_k=4)
        draft = analyzer.draft_memoire_section(title, requirement, profile, hits)
        sections.append({**section, "id": section.get("id") or uuid.uuid4().hex,
                         "title": title, "cctp_requirement": requirement, **draft})
    ws.memoire_sections = sections
    if not flow.get("admin_draft"):
        items = "\n".join("- " + str(i.get("item", "")) for i in ws.compliance_checklist if i.get("mandatory"))
        flow["admin_draft"] = (f"Objet : {ws.title}\nRéférence : {ws.reference_code or '[à compléter]'}\n"
                               f"Acheteur : {ws.buyer_name or '[à compléter]'}\n\n"
                               "Candidat et signataire habilité : [à vérifier]\n"
                               "Formulaires officiels et justificatifs à joindre :\n" + items +
                               "\n\nDéclarations et engagements : [à vérifier avec les pièces officielles]")
    flow["drafts_approved"] = False
    flow.pop("validated", None)
    return save(db, ws, flow)


@router.post("/{workspace_id}/response/documents", response_model=WorkspaceOut)
async def attach_document(workspace_id: int, requirement_id: str = Form(""),
                          kind: Literal["response", "receipt"] = Form("response"),
                          knowledge_id: int | None = Form(None), file: UploadFile | None = File(None),
                          db: Session = Depends(get_db)):
    ws = get_workspace(db, workspace_id, locked=True)
    require_workspace_editable(db, ws)
    flow = dict(ws.response_workflow or {})
    require_approved(flow)
    if (knowledge_id is None) == (file is None) or (kind == "receipt" and knowledge_id is not None):
        raise HTTPException(400, "Choose exactly one file.")
    if kind == "response" and requirement_id not in {x.get("id") for x in ws.compliance_checklist}:
        raise HTTPException(400, "Choose a checklist requirement.")
    if len(flow.get("documents", [])) >= 80:
        raise HTTPException(400, "Document limit reached.")
    identifier = uuid.uuid4().hex
    if knowledge_id is not None:
        doc = db.get(KnowledgeDocument, knowledge_id)
        if not doc:
            raise HTTPException(404, "Knowledge document not found.")
        record = {"knowledge_id": doc.id, "filename": doc.filename}
        document_path(ws, record, db)
    else:
        assert file is not None
        name = Path((file.filename or "").replace("\\", "/")).name
        if Path(name).suffix.lower() not in {".pdf", ".docx", ".xlsx", ".csv", ".txt", ".odt", ".ods", ".xml", ".p7s", ".zip"}:
            raise HTTPException(400, "Unsupported response document format.")
        raw = await file.read(20 * 1024 * 1024 + 1)
        if not raw or len(raw) > 20 * 1024 * 1024:
            raise HTTPException(400, "Document must be between 1 byte and 20 MiB.")
        folder = get_settings().dce_dir / f"ws_{ws.id}" / "response"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / identifier).write_bytes(raw)
        record = {"stored_name": identifier, "filename": name[:240]}
    flow["documents"] = [*flow.get("documents", []), {**record, "id": identifier, "kind": kind,
                                                       "requirement_id": requirement_id if kind == "response" else ""}]
    if kind == "response":
        flow.pop("validated", None)
    saved_ws = save(db, ws, flow)
    sync_workspace_to_mega_async(saved_ws.id)
    return saved_ws


@router.get("/{workspace_id}/response/documents/{document_id}")
def download_document(workspace_id: int, document_id: str, db: Session = Depends(get_db)):
    ws = get_workspace(db, workspace_id)
    for record in (ws.response_workflow or {}).get("documents", []):
        if record["id"] == document_id:
            return FileResponse(document_path(ws, record, db), filename=record["filename"],
                                media_type="application/octet-stream")
    raise HTTPException(404, "Document not found.")


@router.delete("/{workspace_id}/response/documents/{document_id}", response_model=WorkspaceOut)
def remove_document(workspace_id: int, document_id: str, db: Session = Depends(get_db)):
    ws = get_workspace(db, workspace_id, locked=True)
    require_workspace_editable(db, ws)
    flow = dict(ws.response_workflow or {})
    require_editable(flow)
    flow["documents"] = [row for row in flow.get("documents", []) if row["id"] != document_id]
    flow.pop("validated", None)
    return save(db, ws, flow)


@router.post("/{workspace_id}/response/validate")
def validate_response(workspace_id: int, db: Session = Depends(get_db)):
    ws = get_workspace(db, workspace_id, locked=True)
    require_workspace_editable(db, ws)
    flow = dict(ws.response_workflow or {})
    require_editable(flow)
    blockers = response_blockers(ws)
    for record in flow.get("documents", []):
        if record["kind"] == "response":
            try:
                document_path(ws, record, db)
            except HTTPException as exc:
                blockers.append(str(exc.detail))
    if not blockers:
        flow["validated"] = snapshot(ws)
        save(db, ws, flow)
    return {"valid": not blockers, "issues": blockers}


@router.post("/{workspace_id}/response/package")
def download_package(workspace_id: int, db: Session = Depends(get_db)):
    ws = get_workspace(db, workspace_id, locked=True)
    flow = ws.response_workflow or {}
    if flow.get("validated") != snapshot(ws) or response_blockers(ws):
        raise HTTPException(409, "Validate the current response before exporting.")
    docs = [(row, document_path(ws, row, db)) for row in flow.get("documents", []) if row["kind"] == "response"]
    temp = tempfile.TemporaryDirectory(prefix="tradister-response-")
    try:
        folder = Path(temp.name)
        proposal = folder / "memoire_technique.docx"
        build_memoire_docx(ws, get_or_create_company_profile(db), proposal)
        package = folder / "response.zip"
        with ZipFile(package, "w", ZIP_DEFLATED) as zip_file:
            zip_file.write(proposal, proposal.name)
            zip_file.writestr("note_administrative.txt", flow["admin_draft"])
            for index, (row, path) in enumerate(docs, 1):
                filename = re.sub(r"[^\w. -]", "_", row["filename"], flags=re.UNICODE).strip(". ") or "document"
                zip_file.write(path, f"pieces/{index:02d}-{filename}")
    except BaseException:
        temp.cleanup()
        raise
    return FileResponse(package, filename=f"tradister-reponse-{ws.id}.zip", media_type="application/zip",
                        background=BackgroundTask(temp.cleanup))


@router.post("/{workspace_id}/response/submit", response_model=WorkspaceOut)
def mark_submitted(workspace_id: int, body: Submission, db: Session = Depends(get_db)):
    ws = get_workspace(db, workspace_id, locked=True)
    require_workspace_editable(db, ws)
    flow = dict(ws.response_workflow or {})
    require_approved(flow)
    if flow.get("validated") != snapshot(ws) or response_blockers(ws):
        raise HTTPException(409, "Validate the current response first.")
    receipts = [row for row in flow.get("documents", []) if row["kind"] == "receipt"]
    if not receipts or not body.reference.strip() or not body.submitted_at.tzinfo or body.submitted_at > datetime.now(timezone.utc):
        raise HTTPException(400, "Record the portal reference, actual submission time and receipt.")
    document_path(ws, receipts[-1], db)
    flow["submission"] = {"reference": body.reference.strip(), "submitted_at": body.submitted_at.isoformat(),
                          "receipt_id": receipts[-1]["id"]}
    flow["outcome"] = "pending"
    if ws.tender_notice_id:
        notice = db.get(TenderNotice, ws.tender_notice_id)
        if notice:
            notice.status = "completed"
    saved_ws = save(db, ws, flow)
    _archive_submission_to_kb(db, saved_ws)
    sync_workspace_to_mega_async(saved_ws.id)
    return saved_ws


def _archive_submission_to_kb(db: Session, ws: TenderWorkspace) -> None:
    """Index submitted tender proposal sections into the Knowledge Base for future RAG reuse."""
    try:
        parts = [f"# {ws.title}", f"Acheteur: {ws.buyer_name or 'N/A'}"]
        admin_draft = (ws.response_workflow or {}).get("admin_draft")
        if admin_draft:
            parts.append(f"## Brouillon administratif\n{admin_draft}")
        for sec in ws.memoire_sections or []:
            title = sec.get("title") or sec.get("id") or "Section"
            draft = (sec.get("draft_markdown") or "").strip()
            if draft:
                parts.append(f"## {title}\n{draft}")
        full_text = "\n\n".join(parts).strip()
        if not full_text:
            return
        settings = get_settings()
        settings.kb_dir.mkdir(parents=True, exist_ok=True)
        filename = f"submitted_ws_{ws.id}.md"
        dest_path = settings.kb_dir / filename
        raw_bytes = full_text.encode("utf-8")
        dest_path.write_bytes(raw_bytes)
        kb_doc = KnowledgeDocument(
            title=f"Soumission #{ws.id} — {ws.title}"[:255],
            category="methodology",
            filename=filename,
            storage_path=str(dest_path),
            file_type="md",
            file_size=len(raw_bytes),
            chunk_count=0,
        )
        db.add(kb_doc)
        db.commit()
        db.refresh(kb_doc)
        RagEngine().index_knowledge_document(db, kb_doc, full_text)
    except Exception:
        db.rollback()
