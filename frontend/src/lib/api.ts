export interface CompanyProfile {
  id?: number;
  name: string;
  president?: string | null;
  siren?: string | null;
  siret?: string | null;
  tva_number?: string | null;
  naf_code?: string | null;
  address?: string | null;
  description: string;
  capabilities: string[];
  certifications: string[];
  target_cpv_codes: string[];
  target_departments: string[];
  target_keywords: string[];
  procedure_types: string[];
  min_days_remaining: number;
  min_target_amount?: number | null;
  max_target_amount?: number | null;
  include_all_france: boolean;
  include_eu: boolean;
  min_suitability_score: number;
  excluded_criteria?: string[];
  last_fr_eu_sync_at?: string | null;
}

export interface TenderTranslation {
  title?: string;
  buyer_name?: string | null;
  procedure_type?: string | null;
  description?: string | null;
  go_no_go_summary?: string[];
}

export interface TenderAiSummary {
  overview: string;
  actual_work?: string;
  suitability_rating?: number;
  suitability_analysis?: string;
  key_points?: string[];
}

export interface TenderNotice {
  id: number;
  boamp_id: string;
  source: string;
  region: string;
  country: string;
  title: string;
  buyer_name?: string | null;
  department?: string | null;
  cpv_codes: string[];
  procedure_type?: string | null;
  publication_date?: string | null;
  deadline_date?: string | null;
  days_remaining?: number | null;
  estimated_amount?: number | null;
  currency: string;
  boamp_url?: string | null;
  description?: string | null;
  attribution: string;
  go_no_go_score?: number | null;
  go_no_go_summary: string[];
  translations?: Record<string, TenderTranslation>;
  ai_summary?: Record<string, TenderAiSummary>;
  status: string;
  has_workspace?: boolean;
  workspace_stage?: string | null;
  portal_code?: string | null;
}

export interface KnowledgeDocument {
  id: number;
  title: string;
  category: string;
  filename: string;
  file_type: string;
  file_size: number;
  chunk_count: number;
  created_at: string;
}

export interface ChecklistItem {
  id: string;
  item: string;
  source: string;
  mandatory: boolean;
  checked: boolean;
  human_review_required: boolean;
  notes?: string;
  kind?: "document" | "rule";
  file_location?: string;
}

export interface MemoireCitation {
  document_title: string;
  category: string;
  similarity: number;
  excerpt: string;
}

export interface MemoireSection {
  id: string;
  title: string;
  cctp_requirement: string;
  weight_hint?: string;
  draft_markdown: string;
  citations: MemoireCitation[];
}

export interface TenderWorkspace {
  id: number;
  tender_notice_id?: number | null;
  title: string;
  buyer_name?: string | null;
  title_en?: string | null;
  buyer_name_en?: string | null;
  boamp_url?: string | null;
  source?: string | null;
  tender_status?: string | null;
  is_expired?: boolean;
  deadline_date?: string | null;
  days_remaining?: number | null;
  portal_code?: string | null;
  buyer_info?: {
    address?: string | null;
    contact_name?: string | null;
    email?: string | null;
    phone?: string | null;
    portal_url?: string | null;
  } | null;
  reference_code?: string | null;
  dce_files: Array<{
    filename: string;
    role: string;
    size: number;
    extracted_chars: number;
    notes?: string;
  }>;
  submission_deadline?: string | null;
  site_visit_required?: boolean | null;
  site_visit_details?: string | null;
  lots: Array<{ number: string; title: string; description: string }>;
  evaluation_criteria: Array<{ name: string; weight: string }>;
  compliance_checklist: ChecklistItem[];
  flagged_financial_legal: Array<{
    file: string;
    clause_or_sheet: string;
    risk_level: string;
    summary: string;
    action: string;
  }>;
  memoire_sections: MemoireSection[];
  response_workflow?: {
    dce_summary?: string;
    go_no_go_brief?: Record<
      string,
      {
        verdict_hint?: string;
        verdict_reason?: string;
        actual_work?: string;
        fit_for_tradister?: string;
        dealbreakers?: string[];
        delivery_plan?: string[];
        bid_priorities?: string[];
        sources?: string[];
      }
    >;
    en_translations?: {
      dce_summary?: string;
      site_visit_details?: string;
      evaluation_criteria?: Array<{ name: string; weight: string }>;
      flagged_financial_legal?: Array<{
        clause_or_sheet: string;
        risk_level: string;
        summary: string;
        action: string;
      }>;
      compliance_checklist?: Record<string, { item?: string; notes?: string }>;
      memoire_sections?: Record<
        string,
        { title?: string; cctp_requirement?: string; weight_hint?: string }
      >;
    };
    decision?: string; decision_notes?: string; eligibility?: string; requirements_reviewed?: boolean;
    evidence?: Array<{file:string; role:string; excerpt:string}>;
    admin_draft?: string; drafts_approved?: boolean; approved_deadline?: string;
    pricing?: {labour:string; overhead:string; other:string; margin:string; cost:string; price:string; profit:string};
    price_approved?: boolean; portal_url?: string;
    generated_items?: Record<string,"technical"|"administrative">;
    documents?: Array<{id:string; filename:string; kind:string; requirement_id:string}>;
    submission?: {reference:string; submitted_at:string}; outcome?: string;
  };
  last_export_path?: string | null;
  created_at: string;
  updated_at: string;
}

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || "/api";

export function getStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("fta_token");
}

export function setStoredToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) {
    localStorage.setItem("fta_token", token);
  } else {
    localStorage.removeItem("fta_token");
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(options.headers || {});
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  if (res.status === 401) {
    setStoredToken(null);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("fta:unauthorized"));
    }
    throw new Error("UNAUTHORIZED");
  }
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export async function apiDownloadBlob(path: string, method: "POST" | "GET" = "POST"): Promise<Blob> {
  const token = getStoredToken();
  const headers = new Headers();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
  });
  if (!res.ok) {
    throw new Error(`Export failed (${res.status})`);
  }
  return res.blob();
}
