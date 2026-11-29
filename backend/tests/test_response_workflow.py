from decimal import Decimal
from types import SimpleNamespace

from app.services.response_workflow import price_response, response_blockers, snapshot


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
