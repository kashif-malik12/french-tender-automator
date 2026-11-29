"""Tradister service CPVs and deterministic qualification guards."""
import re
import unicodedata

SERVICE_CPV_CODES = (
    "72253000", "72253100", "72610000", "72611000",
    "72810000", "72262000", "72263000", "72246000",
)
BROAD_CODES = {"72000000", "72200000", "72300000", "72500000", "72600000", "48000000"}

SERVICE_CONTEXT = (
    "infogerance", "managed it", "managed service", "helpdesk", "help desk", "service desk",
    "support n1", "support n2", "support utilisateur", "assistance utilisateur",
    "assistance informatique", "support informatique", "technical computer support",
    "microsoft 365", "office 365", "m365", "entra id", "intune", "finops",
    "audit informatique", "computer audit", "optimisation des licences", "licence optimisation",
    "intelligence artificielle", "artificial intelligence", "generative ai", "private llm",
    "ia generative", "ia souveraine", "ia privee", "llm", "rag", "chatbot", "knowledge base",
    "cloud support", "cloud souverain", "cloud managed", "smart hands", "remote hands",
    "automatisation des processus", "workflow automation", "assistant documentaire",
    "integration logicielle", "software implementation", "developpement logiciel",
)
SPECIALISED = (
    "tierce maintenance applicative", "maintenance applicative de", "maintenance erp",
    "erp maintenance", "maintenance sap", "sap maintenance", "maintenance applicative des",
)
HARDWARE = (
    "renouvellement locatif", "location de materiel", "location de materiels",
    "fourniture en location", "hardware leasing", "equipment rental",
    "printer procurement", "fourniture de copieurs", "consommables",
    "telephonie mobile", "mobile subscriptions", "travaux de cablage",
)
MIXED_LOT = re.compile(r"\b(?:lot\s*(?:n[°o]\s*)?\d+|lot\s*[\-:])[^\n.;]{0,180}")
GENERIC_KW = {"logiciel", "informatique", "cloud", "software", "support", "maintenance",
              "systeme d information", "systemes d information", "azure", "saas"}


def normalize(value):
    text = unicodedata.normalize("NFKD", str(value or "").lower())
    return "".join(c for c in text if not unicodedata.combining(c)).replace("’", "'")


def phrase_matches(phrase, text):
    return bool(re.search(r"(?<!\w)" + re.escape(normalize(phrase)) + r"(?!\w)", text))


def service_context(text):
    return any(phrase_matches(word, text) for word in SERVICE_CONTEXT)


def notice_scope(tender):
    title = normalize(tender.get("title"))
    description = normalize(tender.get("description"))
    relevant_lot = any(service_context(hit.group()) for hit in MIXED_LOT.finditer(description))
    if not relevant_lot and any(phrase_matches(w, title + " " + description[:350]) for w in HARDWARE):
        return "hardware"
    if not relevant_lot and any(phrase_matches(w, title) for w in SPECIALISED) and not service_context(title):
        return "specialised"
    return None


def normalize_cpv(code):
    return re.sub(r"\D", "", str(code))[:8]


def specific_matches(profile, tender):
    targeting = {normalize_cpv(c) for c in profile.target_cpv_codes if c} - BROAD_CODES
    return list(dict.fromkeys(code for c in tender.get("cpv_codes") or []
                              if (code := normalize_cpv(c)) in targeting))


def useful_keywords(profile, text):
    return list(dict.fromkeys(kw for kw in profile.target_keywords or []
                              if kw.strip() and normalize(kw) not in GENERIC_KW and phrase_matches(kw, text)))
