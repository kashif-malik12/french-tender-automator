from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import case, desc, or_, select
from sqlalchemy.orm import Session

from app.auth import require_auth
from app.database import get_db
from app.models.db_models import CompanyProfile, TenderNotice, TenderWorkspace
from app.schemas import (
    BulkMarkSeenRequest,
    CompanyProfileSchema,
    SyncTendersRequest,
    TenderEnrichRequest,
    TenderNoticeOut,
    TenderStatusUpdate,
)
from app.services.llm_analyzer import EXCLUDED_CRITERIA_TRACKING, LlmAnalyzer
from app.services.mega_sync import ensure_portal_code, sync_workspace_to_mega_async
from app.services.response_workflow import workspace_lock_reason
from app.worker import (
    get_or_create_company_profile,
    poll_boamp_tenders,
    rescore_existing_tenders,
    sync_boamp_to_db,
)

router = APIRouter(tags=["tenders"], dependencies=[Depends(require_auth)])

ALLOWED_STATUSES = {
    "new",
    "shortlisted",
    "in_progress",
    "completed",
    "ignored",
    "seen",
    "archived",
    "rejected",
}


def _profile_to_schema(profile: CompanyProfile) -> CompanyProfileSchema:
    return CompanyProfileSchema(
        id=profile.id,
        name=profile.name,
        president=profile.president,
        siren=profile.siren,
        siret=profile.siret,
        tva_number=profile.tva_number,
        naf_code=profile.naf_code,
        address=profile.address,
        description=profile.description,
        capabilities=profile.capabilities,
        certifications=profile.certifications,
        target_cpv_codes=profile.target_cpv_codes,
        target_departments=profile.target_departments,
        target_keywords=profile.target_keywords,
        procedure_types=profile.procedure_types,
        min_days_remaining=profile.min_days_remaining,
        min_target_amount=profile.min_target_amount,
        max_target_amount=profile.max_target_amount,
        include_all_france=profile.include_all_france,
        include_eu=profile.include_eu,
        min_suitability_score=profile.min_suitability_score,
        last_fr_eu_sync_at=profile.last_fr_eu_sync_at,
        excluded_criteria=(
            list(profile.excluded_criteria)
            if profile.excluded_criteria is not None
            else list(EXCLUDED_CRITERIA_TRACKING)
        ),
    )


def _notice_to_out(
    notice: TenderNotice,
    has_workspace: bool = False,
    workspace_stage: str | None = None,
    portal_code: str | None = None,
) -> TenderNoticeOut:
    days_remaining: int | None = None
    if notice.deadline_date:
        dl = notice.deadline_date
        if dl.tzinfo is None:
            dl = dl.replace(tzinfo=timezone.utc)
        days_remaining = (dl - datetime.now(timezone.utc)).days

    return TenderNoticeOut(
        id=notice.id,
        boamp_id=notice.boamp_id,
        source=notice.source,
        region=notice.region,
        country=notice.country,
        title=notice.title,
        buyer_name=notice.buyer_name,
        department=notice.department,
        cpv_codes=notice.cpv_codes,
        procedure_type=notice.procedure_type,
        publication_date=notice.publication_date,
        deadline_date=notice.deadline_date,
        days_remaining=days_remaining,
        estimated_amount=notice.estimated_amount,
        currency=notice.currency,
        boamp_url=notice.boamp_url,
        description=notice.description,
        attribution=notice.attribution,
        go_no_go_score=notice.go_no_go_score,
        go_no_go_summary=notice.go_no_go_summary,
        translations=notice.translations or {},
        ai_summary=notice.ai_summary or {},
        status=notice.status,
        has_workspace=has_workspace,
        workspace_stage=workspace_stage,
        portal_code=portal_code,
        created_at=notice.created_at,
    )


def _compute_workspace_stage(ws: TenderWorkspace) -> str:
    flow = ws.response_workflow or {}
    if flow.get("submission"):
        return "submitted"
    if flow.get("decision") == "reject":
        return "rejected"
    if flow.get("price_approved"):
        return "submit"
    if flow.get("drafts_approved"):
        return "pricing"
    if flow.get("requirements_reviewed"):
        return "response"
    if flow.get("decision") == "approve":
        return "documents"
    if ws.dce_files:
        return "go_no_go"
    return "upload_dce"


def _workspace_stages_by_notice(db: Session, notices: list[TenderNotice]) -> dict[int, tuple[str, str | None]]:
    if not notices:
        return {}
    notice_ids = [n.id for n in notices]
    status_by_id = {n.id: n.status for n in notices}
    rows = db.execute(
        select(TenderWorkspace)
        .where(TenderWorkspace.tender_notice_id.in_(notice_ids))
        .order_by(TenderWorkspace.updated_at.asc())
    ).scalars().all()
    stages: dict[int, tuple[str, str | None]] = {}
    for ws in rows:
        nid = ws.tender_notice_id
        if nid is None:
            continue
        if ws.dce_files or status_by_id.get(nid) in {"in_progress", "completed", "rejected"}:
            code = (ws.response_workflow or {}).get("portal_code") or f"TRD-{(ws.created_at or datetime.now(timezone.utc)).year}-{ws.id:04d}"
            stages[nid] = (_compute_workspace_stage(ws), code)
    return stages


@router.get("/profile", response_model=CompanyProfileSchema)
def get_company_profile(db: Session = Depends(get_db)) -> CompanyProfileSchema:
    profile = get_or_create_company_profile(db)
    return _profile_to_schema(profile)


@router.put("/profile", response_model=CompanyProfileSchema)
def update_company_profile(
    payload: CompanyProfileSchema,
    db: Session = Depends(get_db),
) -> CompanyProfileSchema:
    profile = get_or_create_company_profile(db)
    profile.name = payload.name
    profile.president = payload.president
    profile.siren = payload.siren
    profile.siret = payload.siret
    profile.tva_number = payload.tva_number
    profile.naf_code = payload.naf_code
    profile.address = payload.address
    profile.description = payload.description
    profile.capabilities = payload.capabilities
    profile.certifications = payload.certifications
    profile.target_cpv_codes = payload.target_cpv_codes
    profile.target_departments = payload.target_departments
    profile.target_keywords = payload.target_keywords
    profile.procedure_types = payload.procedure_types
    profile.min_days_remaining = payload.min_days_remaining
    profile.min_target_amount = payload.min_target_amount
    profile.max_target_amount = payload.max_target_amount
    profile.include_all_france = payload.include_all_france
    profile.include_eu = payload.include_eu
    profile.min_suitability_score = payload.min_suitability_score
    profile.excluded_criteria = list(payload.excluded_criteria)
    db.commit()
    db.refresh(profile)
    rescore_existing_tenders(db)
    return _profile_to_schema(profile)


@router.get("/tenders", response_model=list[TenderNoticeOut])
def list_tenders(
    region: str | None = Query(default=None, description="FR or EU"),
    source: str | None = Query(default=None, description="BOAMP or TED"),
    status: str | None = Query(default=None),
    department: str | None = Query(default=None),
    min_score: int | None = Query(default=None, ge=0, le=100),
    only_relevant: bool = Query(default=True),
    only_open: bool = Query(default=True),
    include_archived: bool = Query(default=False),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
) -> list[TenderNoticeOut]:
    profile = get_or_create_company_profile(db)
    effective_min_score = (
        min_score
        if min_score is not None
        else (profile.min_suitability_score if only_relevant else 0)
    )

    # Order France (FR) first, then EU, then highest suitability, then soonest deadline
    region_order = case((TenderNotice.region == "FR", 0), else_=1)
    stmt = select(TenderNotice).order_by(
        region_order.asc(),
        desc(TenderNotice.go_no_go_score),
        TenderNotice.deadline_date.asc().nulls_last(),
        desc(TenderNotice.publication_date),
    )

    if region:
        stmt = stmt.where(TenderNotice.region == region.upper())
    if source:
        stmt = stmt.where(TenderNotice.source == source.upper())
    if status:
        stmt = stmt.where(TenderNotice.status == status)
    elif not include_archived:
        stmt = stmt.where(TenderNotice.status != "archived")
    if department:
        stmt = stmt.where(TenderNotice.department == department)
    if effective_min_score > 0:
        stmt = stmt.where(TenderNotice.go_no_go_score >= effective_min_score)
    if only_open:
        now = datetime.now(timezone.utc)
        stmt = stmt.where(
            or_(
                TenderNotice.deadline_date >= now,
                TenderNotice.deadline_date.is_(None),
                TenderNotice.status.in_(["shortlisted", "in_progress", "completed", "ignored", "rejected"]),
            )
        )

    stmt = stmt.limit(limit)
    notices = list(db.execute(stmt).scalars().all())
    ws_stages = _workspace_stages_by_notice(db, notices)
    return [
        _notice_to_out(
            n,
            has_workspace=(n.id in ws_stages),
            workspace_stage=ws_stages[n.id][0] if n.id in ws_stages else None,
            portal_code=ws_stages[n.id][1] if n.id in ws_stages else None,
        )
        for n in notices
    ]


@router.post("/tenders/sync")
def trigger_boamp_sync(
    payload: SyncTendersRequest,
    db: Session = Depends(get_db),
) -> dict:
    if payload.async_mode:
        task = poll_boamp_tenders.delay(payload.limit, payload.eu_limit, payload.include_eu)
        return {"queued": True, "task_id": task.id}
    try:
        stats = sync_boamp_to_db(
            db,
            limit=payload.limit,
            eu_limit=payload.eu_limit,
            include_eu=payload.include_eu,
        )
        return {"queued": False, **stats}
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Échec de synchronisation FR/UE : {exc}",
        ) from exc


@router.post("/tenders/mark-seen")
def bulk_mark_tenders_seen(
    payload: BulkMarkSeenRequest,
    db: Session = Depends(get_db),
) -> dict:
    if not payload.tender_ids:
        return {"updated": 0}
    notices = list(
        db.execute(
            select(TenderNotice).where(
                TenderNotice.id.in_(payload.tender_ids),
                TenderNotice.status == "new",
            )
        )
        .scalars()
        .all()
    )
    for n in notices:
        n.status = "seen"
    db.commit()
    return {"updated": len(notices)}


@router.patch("/tenders/{tender_id}", response_model=TenderNoticeOut)
def update_tender_status(
    tender_id: int,
    payload: TenderStatusUpdate,
    db: Session = Depends(get_db),
) -> TenderNoticeOut:
    if payload.status not in ALLOWED_STATUSES:
        raise HTTPException(status_code=400, detail=f"Invalid status: {payload.status}")
    tender = db.get(TenderNotice, tender_id)
    if not tender:
        raise HTTPException(status_code=404, detail="Tender not found")
    existing_ws = db.scalar(
        select(TenderWorkspace)
        .where(TenderWorkspace.tender_notice_id == tender.id)
        .limit(1)
    )
    if existing_ws:
        if reason := workspace_lock_reason(existing_ws, tender):
            raise HTTPException(status_code=409, detail=reason)
    tender.status = payload.status
    sync_ws_id: int | None = None
    if payload.status == "in_progress":
        if not existing_ws:
            existing_ws = TenderWorkspace(
                tender_notice_id=tender.id,
                title=tender.title[:512],
                buyer_name=tender.buyer_name[:255] if tender.buyer_name else None,
                reference_code=tender.boamp_id[:128] if tender.boamp_id else None,
            )
            db.add(existing_ws)
            db.flush()
        ensure_portal_code(existing_ws)
        sync_ws_id = existing_ws.id
    elif existing_ws and payload.status in {"completed", "ignored", "shortlisted"}:
        sync_ws_id = existing_ws.id
    db.commit()
    db.refresh(tender)
    if sync_ws_id is not None:
        sync_workspace_to_mega_async(sync_ws_id)
    ws_stages = _workspace_stages_by_notice(db, [tender])
    return _notice_to_out(
        tender,
        has_workspace=(tender.id in ws_stages),
        workspace_stage=ws_stages[tender.id][0] if tender.id in ws_stages else None,
        portal_code=ws_stages[tender.id][1] if tender.id in ws_stages else None,
    )


@router.post("/tenders/enrich", response_model=list[TenderNoticeOut])
def enrich_tenders(
    payload: TenderEnrichRequest,
    db: Session = Depends(get_db),
) -> list[TenderNoticeOut]:
    if not payload.tender_ids:
        return []

    notices = list(
        db.execute(
            select(TenderNotice).where(TenderNotice.id.in_(payload.tender_ids))
        )
        .scalars()
        .all()
    )
    by_id = {n.id: n for n in notices}

    to_process: list[TenderNotice] = []
    for n in notices:
        trans = n.translations or {}
        summ = n.ai_summary or {}
        needs_trans = payload.include_translation and (payload.force or payload.lang not in trans)
        needs_summ = payload.include_summary and (
            payload.force
            or payload.lang not in summ
            or "actual_work" not in (summ.get(payload.lang) or {})
        )
        if needs_trans or needs_summ:
            to_process.append(n)

    if to_process:
        from concurrent.futures import ThreadPoolExecutor

        profile = get_or_create_company_profile(db)
        company_ctx = (
            f"{profile.name} — {profile.description} | "
            f"Capabilities: {', '.join(profile.capabilities or [])} | "
            f"Target budget: {profile.min_target_amount}-{profile.max_target_amount} EUR"
        )
        analyzer = LlmAnalyzer()
        chunk_size = 4
        chunks = [to_process[i : i + chunk_size] for i in range(0, len(to_process), chunk_size)]

        def _run_chunk(chunk: list[TenderNotice]) -> dict[int, dict]:
            batch_input = [
                {
                    "id": n.id,
                    "region": n.region,
                    "country": n.country,
                    "title": n.title,
                    "buyer_name": n.buyer_name,
                    "procedure_type": n.procedure_type,
                    "cpv_codes": n.cpv_codes,
                    "estimated_amount": n.estimated_amount,
                    "go_no_go_score": n.go_no_go_score,
                    "go_no_go_summary": n.go_no_go_summary,
                    "description": n.description,
                    "raw_payload": n.raw_payload,
                }
                for n in chunk
            ]
            return analyzer.enrich_tenders_batch(
                batch_input,
                lang=payload.lang,
                include_translation=payload.include_translation,
                include_summary=payload.include_summary,
                company_context=company_ctx,
            )

        merged_results: dict[int, dict] = {}
        with ThreadPoolExecutor(max_workers=3) as pool:
            for res in pool.map(_run_chunk, chunks):
                merged_results.update(res)

        any_persisted = False
        for n in to_process:
            data = merged_results.get(n.id)
            if not data or data.get("_fallback"):
                continue
            if payload.include_translation and "translation" in data:
                n.translations = {**(n.translations or {}), payload.lang: data["translation"]}
                any_persisted = True
            if payload.include_summary and "ai_summary" in data:
                n.ai_summary = {**(n.ai_summary or {}), payload.lang: data["ai_summary"]}
                any_persisted = True
        if any_persisted:
            db.commit()
            for n in to_process:
                db.refresh(n)

    ws_stages = _workspace_stages_by_notice(db, [by_id[tid] for tid in payload.tender_ids if tid in by_id])
    return [
        _notice_to_out(
            by_id[tid],
            has_workspace=(tid in ws_stages),
            workspace_stage=ws_stages[tid][0] if tid in ws_stages else None,
            portal_code=ws_stages[tid][1] if tid in ws_stages else None,
        )
        for tid in payload.tender_ids
        if tid in by_id
    ]
