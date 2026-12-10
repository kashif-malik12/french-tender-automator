from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP

from app.models.db_models import TenderNotice, TenderWorkspace


def workspace_lock_reason(ws: TenderWorkspace, notice: TenderNotice | None = None) -> str | None:
    """Return a lock reason if the workspace is completed, rejected, or expired."""
    flow = ws.response_workflow or {}
    if flow.get("submission") or (notice and notice.status == "completed"):
        return "This workspace is completed and locked for further changes."
    if flow.get("decision") == "reject" or (notice and notice.status == "rejected"):
        return "This workspace is rejected and locked for further changes."
    if notice and notice.deadline_date:
        dl = notice.deadline_date if notice.deadline_date.tzinfo else notice.deadline_date.replace(tzinfo=timezone.utc)
        if dl < datetime.now(timezone.utc):
            return "This workspace is expired and locked for further changes."
    return None


def price_response(labour, overhead, other, margin):
    cost = labour + overhead + other
    price = (cost / (Decimal(1) - margin / 100)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return {"labour": str(labour), "overhead": str(overhead), "other": str(other),
            "margin": str(margin), "cost": str(cost), "price": str(price), "profit": str(price - cost),
            "currency": "EUR"}


def snapshot(ws: TenderWorkspace) -> str:
    workflow = ws.response_workflow or {}
    contents = {key: workflow.get(key) for key in
                ("decision", "eligibility", "documents", "generated_items", "pricing", "admin_draft", "approved_deadline")}
    contents["documents"] = [d for d in contents["documents"] or [] if d.get("kind") == "response"]
    contents.update(checklist=ws.compliance_checklist, technical=ws.memoire_sections, dce=ws.dce_files)
    return hashlib.sha256(json.dumps(contents, sort_keys=True, default=str).encode()).hexdigest()


def response_blockers(ws: TenderWorkspace) -> list[str]:
    flow = ws.response_workflow or {}
    issues = []
    if not ws.dce_files or not flow.get("requirements_reviewed"):
        issues.append("Review the official DCE and confirm its complete requirements.")
    if flow.get("decision") != "approve" or flow.get("eligibility") != "verified":
        issues.append("Approve the GO decision.")
    if not flow.get("approved_deadline"):
        issues.append("Record the official deadline.")
    if not flow.get("pricing") or not flow.get("price_approved"):
        issues.append("Calculate and approve pricing.")
    if not flow.get("drafts_approved"):
        issues.append("Review and approve the response drafts.")
    if not ws.memoire_sections or not all((i.get("draft_markdown") or "").strip() for i in ws.memoire_sections):
        issues.append("Complete the technical proposal.")
    if not (flow.get("admin_draft") or "").strip():
        issues.append("Complete the administrative draft.")
    covered = {d.get("requirement_id") for d in flow.get("documents", [])}
    covered.update(flow.get("generated_items", {}))
    if flow.get("approved_deadline"):
        covered.add("chk-rc-deadline")
    for item in ws.compliance_checklist or []:
        evidence_missing = item.get("kind") != "rule" and item.get("id") not in covered
        if item.get("mandatory") and (not item.get("checked") or evidence_missing):
            issues.append("Missing or unverified: " + str(item.get("item", item.get("id"))))
    return issues
