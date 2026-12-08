from datetime import datetime, timedelta, timezone
from decimal import Decimal
from types import SimpleNamespace

from app.services.response_workflow import price_response, response_blockers, snapshot, workspace_lock_reason


def workspace():
    return SimpleNamespace(
        dce_files=[{"filename": "RC.pdf"}],
        memoire_sections=[{"draft_markdown": "Reviewed text."}],
        compliance_checklist=[{"id":"technical", "mandatory": True, "checked": True, "item": "Technical proposal"}],
        response_workflow={
            "decision": "approve", "eligibility": "verified", "requirements_reviewed": True,
            "approved_deadline": "2027-01-15T12:00:00+00:00", "price_approved": True,
            "drafts_approved": True, "pricing": {"price": "125.00"}, "admin_draft": "Reviewed",
            "generated_items": {"technical": "technical"}, "documents": [],
        },
    )


def test_price_uses_margin_not_markup():
    result = price_response(Decimal("75"), Decimal("15"), Decimal("10"), Decimal("20"))
    assert (result["price"], result["profit"]) == ("125.00", "25.00")


def test_eligibility_and_missing_documents_block_validation():
    ws = workspace()
    assert not response_blockers(ws)
    ws.response_workflow["eligibility"] = "failed"
    ws.response_workflow["generated_items"] = {}
    assert response_blockers(ws) == ["Approve the GO decision.", "Missing or unverified: Technical proposal"]


def test_receipt_does_not_change_package_snapshot_but_draft_edit_does():
    ws = workspace()
    old = snapshot(ws)
    ws.response_workflow["documents"].append({"kind":"receipt", "filename":"receipt.pdf"})
    assert snapshot(ws) == old
    ws.memoire_sections[0]["draft_markdown"] = "Edited."
    assert snapshot(ws) != old


def test_workspace_lock_reason_for_terminal_states():
    active_ws = SimpleNamespace(response_workflow={"decision": "approve"})
    future_notice = SimpleNamespace(status="in_progress", deadline_date=datetime.now(timezone.utc) + timedelta(days=2))
    assert workspace_lock_reason(active_ws, future_notice) is None

    submitted_ws = SimpleNamespace(response_workflow={"submission": {"reference": "REF-1"}})
    assert workspace_lock_reason(submitted_ws, future_notice) is not None

    completed_notice = SimpleNamespace(status="completed", deadline_date=datetime.now(timezone.utc) + timedelta(days=2))
    assert workspace_lock_reason(active_ws, completed_notice) is not None

    rejected_ws = SimpleNamespace(response_workflow={"decision": "reject"})
    assert workspace_lock_reason(rejected_ws, future_notice) is not None

    rejected_notice = SimpleNamespace(status="rejected", deadline_date=datetime.now(timezone.utc) + timedelta(days=2))
    assert workspace_lock_reason(active_ws, rejected_notice) is not None

    expired_notice = SimpleNamespace(status="in_progress", deadline_date=datetime.now(timezone.utc) - timedelta(minutes=1))
    assert workspace_lock_reason(active_ws, expired_notice) is not None
