"""Tailoring provenance rules, ported 1:1 from apps/api/src/tailoring/service.ts, packages/analysis (collectSourceFacts,
findUnsupportedClaims), the mock provider and selectRelevantFacts in providers/gemini.ts. Any suggestion that fails a
check is returned with status "blocked" and its validation issues, exactly like the Node service.
"""
from __future__ import annotations

import re

from .guardrails import CLAIM_PATTERNS


def _lower(text: str) -> str:
    return text.lower()


def normalize(value: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^\w+#.]|_", " ", _lower(value))).strip()


def collect_source_facts(profile: dict) -> dict[str, str]:
    facts: dict[str, str] = {}
    summary = profile.get("summary")
    if summary:
        facts[summary["id"]] = summary["text"]
        for sid in summary.get("sourceFactIds", []):
            facts[sid] = summary["text"]
    for skill in profile.get("skills", []):
        facts[skill["id"]] = skill["name"]
    for role in profile.get("experience", []):
        facts[role["id"]] = " ".join(v for v in (role.get("title"), role.get("employer"), role.get("location"), role.get("startDate"), role.get("endDate")) if v)
        for bullet in role.get("bullets", []):
            facts[bullet["id"]] = bullet["text"]
            for sid in bullet.get("sourceFactIds", []):
                facts[sid] = bullet["text"]
    for item in profile.get("education", []):
        facts[item["id"]] = " ".join(v for v in (item.get("degree"), item.get("field"), item.get("institution"), item.get("details")) if v)
    for item in profile.get("certifications", []):
        facts[item["id"]] = " ".join(v for v in (item.get("name"), item.get("issuer"), item.get("date")) if v)
    for item in profile.get("projects", []):
        facts[item["id"]] = " ".join(v for v in (item.get("name"), item.get("details")) if v)
    for section in profile.get("customSections", []):
        facts[section["id"]] = section["title"]
        for item in section.get("items", []):
            facts[item["id"]] = item["text"]
            for sid in item.get("sourceFactIds", []):
                facts[sid] = item["text"]
    return facts


_NUMERIC = re.compile(r"\b\d[\d,.]*(?:%|x|k|m|bn)?\b|\b(?:19|20)\d{2}(?:[-/]\d{1,2})?\b", re.I)
_PROPER = re.compile(r"\b(?:[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3}|[A-Z]{2,}(?:\s+[A-Z]{2,})*)\b")
_NAME_OK = re.compile(r"^(I|Led|Built|Created|Designed|Developed|Implemented|Improved|Managed|Analyzed|Worked|Used|Delivered|Responsible|Experience|Education|Skills|Summary|Project|Projects|Team|With|The|This|That|For|From|And|Or|Using|Across|Within|By|As|In|On|At|To|A|An)$")


def find_unsupported_claims(proposed: str, source_texts: list[str]) -> list[str]:
    issues: list[str] = []
    source = "\n".join(source_texts)
    source_numbers = {t.lower() for t in _NUMERIC.findall(source)}
    unsupported = [t for t in _NUMERIC.findall(proposed) if t.lower() not in source_numbers]
    if unsupported:
        issues.append(f"Proposed text adds number/date token(s) absent from the selected source facts: {', '.join(dict.fromkeys(unsupported))}.")
    names = [n for n in dict.fromkeys(_PROPER.findall(proposed)) if not _NAME_OK.match(n) and n.lower() not in source.lower()]
    if names:
        issues.append(f"Proposed text contains proper-name-like term(s) absent from the source facts: {', '.join(names)}.")
    return issues


COMMON_WORDS = {"the", "and", "for", "with", "from", "into", "that", "this", "using", "across", "within", "while", "through", "their", "they", "them", "our", "your", "you", "are", "was", "were", "has", "have", "had", "will", "can", "able", "such", "including", "experience", "work", "working", "role", "team", "skills", "strong", "ability", "new", "key", "high", "quality"}


def _stem(token: str) -> str:
    return re.sub(r"(ies|es|s)$", "", token)


def _words(text: str) -> list[str]:
    return [_stem(t) for t in normalize(text).split() if len(t) >= 3 and t not in COMMON_WORDS]


def job_terms_not_in_sources(proposed: str, source_texts: list[str], job_description: str) -> list[str]:
    source = {w for t in source_texts for w in _words(t)}
    job = set(_words(job_description))
    return list(dict.fromkeys(w for w in _words(proposed) if w in job and w not in source))


def _verify_original_text(original: str, source_texts: list[str]) -> bool:
    tokens = [t for t in normalize(original).split() if len(t) > 1]
    source_tokens = {t for text in source_texts for t in normalize(text).split()}
    return bool(tokens) and all(t in source_tokens for t in tokens)


def validate_suggestion(s: dict, sources: dict[str, str], job_description: str) -> dict:
    issues: list[str] = []
    source_texts = [sources[i] for i in s["sourceFactIds"] if sources.get(i)]
    if not s["sourceFactIds"]:
        issues.append("The suggestion has no source fact references.")
    if len(source_texts) != len(s["sourceFactIds"]):
        issues.append("The suggestion refers to a source fact that is not in the submitted profile.")
    if not _verify_original_text(s["originalText"], source_texts):
        issues.append("The original text is not traceable to the selected source facts.")
    issues.extend(find_unsupported_claims(s["proposedText"], source_texts))
    for label, pattern in CLAIM_PATTERNS:
        if pattern.search(s["proposedText"]) and not any(pattern.search(t) for t in source_texts):
            issues.append(f"The proposed text claims {label}, which the selected source facts do not state.")
    stuffed = job_terms_not_in_sources(s["proposedText"], source_texts, job_description)
    if stuffed:
        issues.append(f"The proposed text adds job-description term(s) not found in your source facts: {', '.join(stuffed[:6])}.")
    if s["section"] == "skills":
        allowed = {t for text in source_texts for t in normalize(text).split()}
        if [t for t in normalize(s["proposedText"]).split() if len(t) > 1 and t not in allowed]:
            issues.append("The skills suggestion adds term(s) that are not in the selected source facts.")
    if any(_lower(p) not in _lower(job_description) for p in s["matchedRequirements"]):
        issues.append("One or more matched requirements are absent from the supplied job description.")
    if not s["proposedText"].strip():
        issues.append("The proposed text is empty.")
    unique = list(dict.fromkeys(issues))
    return {**s, "status": "blocked" if unique else "needs_review", "validationIssues": unique}


def mock_suggestions(request: dict) -> list[dict]:
    """MockTailoringProvider: only reorders existing skills that occur in the job description."""
    profile = request["profile"]
    skills = profile.get("skills", [])
    job = _lower(request["jobDescription"])
    matches = [s for s in skills if _lower(s["name"]) in job]
    unmatched = [s for s in skills if s not in matches]
    if not matches or len(matches) == len(skills):
        return []
    ordered = matches + unmatched
    original = ", ".join(s["name"] for s in skills)
    proposed = ", ".join(s["name"] for s in ordered)
    if original == proposed:
        return []
    return [{
        "id": f"mock-{profile['id']}-skills", "section": "skills", "originalText": original, "proposedText": proposed,
        "sourceFactIds": [s["id"] for s in ordered], "matchedRequirements": [s["name"] for s in matches],
        "rationale": "Local mock provider only reordered existing skills that occur in the supplied job description. It did not generate new resume facts.",
        "confidence": "medium", "status": "needs_review", "validationIssues": [],
    }]


_STOP = {"the", "and", "for", "with", "you", "your", "our", "are", "will", "can", "who", "what", "from", "this", "that", "have", "has", "into", "about", "their", "years", "year", "work", "role", "team", "must", "required", "preferred"}


def _terms(text: str) -> set[str]:
    return {t for t in re.findall(r"(?:[^\W_]|[+#.]){3,}", _lower(text)) if t not in _STOP}


def select_relevant_facts(request: dict) -> list[dict]:
    """Only facts sharing meaningful terms with the job are sent to the LLM; contact details never are."""
    p = request["profile"]
    facts: list[dict] = []
    if p.get("summary"):
        facts.append({"id": p["summary"]["id"], "text": p["summary"]["text"]})
    facts += [{"id": s["id"], "text": s["name"]} for s in p.get("skills", [])]
    for role in p.get("experience", []):
        facts.append({"id": role["id"], "text": " | ".join(v for v in (role.get("title"), role.get("employer"), role.get("startDate"), role.get("endDate")) if v)})
        facts += [{"id": b["id"], "text": b["text"]} for b in role.get("bullets", [])]
    for e in p.get("education", []):
        facts.append({"id": e["id"], "text": " | ".join(v for v in (e.get("degree"), e.get("field"), e.get("institution"), e.get("details")) if v)})
    for c in p.get("certifications", []):
        facts.append({"id": c["id"], "text": " | ".join(v for v in (c.get("name"), c.get("issuer"), c.get("date")) if v)})
    for pr in p.get("projects", []):
        facts.append({"id": pr["id"], "text": " | ".join(v for v in (pr.get("name"), pr.get("details")) if v)})
    job = _terms(request["jobDescription"])
    return [f for f in facts if _terms(f["text"]) & job]


SECTIONS = {"headline", "summary", "skills", "experience"}
LEVELS = {"high", "medium", "low"}


def coerce_suggestions(raw: object) -> list[dict]:
    """Shapes untrusted LLM output like GeminiTailoringProvider does (unknown sections -> summary, ids ai-N)."""
    items = raw.get("suggestions") if isinstance(raw, dict) else None
    if not isinstance(items, list):
        raise ValueError("The AI provider returned an invalid response shape.")
    out = []
    for i, s in enumerate(items):
        s = s if isinstance(s, dict) else {}
        sug = {
            "id": f"ai-{i + 1}",
            "section": s.get("section") if s.get("section") in SECTIONS else "summary",
            "originalText": str(s.get("originalText") or ""),
            "proposedText": str(s.get("proposedText") or ""),
            "sourceFactIds": [str(x) for x in s["sourceFactIds"]] if isinstance(s.get("sourceFactIds"), list) else [],
            "matchedRequirements": [str(x) for x in s["matchedRequirements"]] if isinstance(s.get("matchedRequirements"), list) else [],
            "rationale": str(s.get("rationale") or ""),
            "confidence": s.get("confidence") if s.get("confidence") in LEVELS else "low",
            "status": "needs_review",
            "validationIssues": [],
        }
        if isinstance(s.get("targetId"), str):
            sug["targetId"] = s["targetId"]
        out.append(sug)
    return out
