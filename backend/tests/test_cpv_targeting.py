from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from app.services.cpv_targeting import SERVICE_CPV_CODES
from app.services.llm_analyzer import LlmAnalyzer


PROFILE = SimpleNamespace(target_cpv_codes=["72000000", *SERVICE_CPV_CODES],
                          target_keywords=["informatique", "cloud", "infogérance"],
                          target_departments=["91", "75"], min_target_amount=5000, max_target_amount=90000)


def score(title, description="", cpv="72000000", amount=None):
    return LlmAnalyzer().score_tender_go_no_go(PROFILE, {
        "title": title, "description": description, "cpv_codes": [cpv],
        "department": "91", "region": "FR", "estimated_amount": amount, "currency": "EUR",
        "deadline_date": datetime.now(timezone.utc) + timedelta(days=20),
    })


def test_cpvs_qualify_specific_service_without_rewarding_broad_code():
    assert score("Mission informatique", cpv="72000000")[0] < 60
    assert score("Support utilisateurs", cpv="72253100-4", amount=25000)[0] >= 75
    assert score("Private LLM with RAG", amount=25000)[0] >= 75


def test_hardware_maintenance_and_large_framework_are_removed_from_direct_feed():
    assert score("Renouvellement locatif du parc informatique et maintenance associée", cpv="50312000")[0] < 60
    assert score("Tierce maintenance applicative des applications GDE et HYPERSFIN")[0] < 60
    large, reasons = score("Helpdesk et support poste de travail", cpv="72611000", amount=500_000_000)
    assert large < 60 and "sous-traitance" in reasons[0]


def test_mixed_contract_with_independent_service_scope_can_be_reviewed():
    result, _ = score("Renouvellement locatif et services",
                      "Lot 2 : service desk et support n1", "72253000", 25000)
    assert result >= 75
