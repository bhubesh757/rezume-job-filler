"""Rule-based question safety classes, ported from apps/extension/src/engine/questions.ts.

Used two ways:
  * as weak labels for fixture questions during training (the seed set supplies hand-written labels), and
  * as a safety floor at inference: the ML model may raise a question to a stricter class but never lower one
    the rules flag (a regex-detected secret stays secret whatever the model says).
"""
from __future__ import annotations

import re
import unicodedata

QUESTION_CLASSES = ("secret", "sensitive", "eeo", "declaration", "marketing", "normal")
# Stricter classes first: combining two verdicts keeps the stricter one.
SEVERITY = {"secret": 5, "sensitive": 4, "eeo": 3, "declaration": 2, "marketing": 1, "normal": 0}

_I = re.IGNORECASE

SECRET = re.compile(
    r"password|passwd|passcode|pass phrase|\botp\b|one.?time.?(code|password|passcode|pin|token)|verification.?(code|pin|token)"
    r"|verify.?code|confirmation.?code|auth(entication|orization)?.?code|access.?code|security.?(code|pin|question|answer)|\b2fa\b"
    r"|\bmfa\b|two.?(factor|step)|multi.?factor|\bpin\b(?!\s*-?code)|pin.?number|sms.?code|\btotp\b|\bssn\b|social.?security"
    r"|national.?(id|identity|identification|insurance)|aadhaa?r|\bpan\b.?(card|number)|passport|government.?(issued.?)?id"
    r"|driver'?s?.?licen[cs]e.?(number|no)|tax.?(id|identification|file.?number)|credit.?card|debit.?card|card.?(number|holder)"
    r"|\bcvv\b|\bcvc\b|payment|bank.?(account|details|name)|account.?number|routing.?number|sort.?code|\biban\b|swift.?(code|bic)"
    r"|captcha|recaptcha|hcaptcha|turnstile",
    _I,
)

SENSITIVE = re.compile(
    r"work.?(permit|authori[sz]ation|eligibility)|authori[sz]ed to work|legally (authori[sz]ed|eligible|entitled|permitted)"
    r"|eligib(le|ility) to (work|be employed)|right to work|permission to work|\bvisa\b|sponsor(ship)?|immigration|citizenship"
    r"|citizen of|nationality|criminal|convict|felony|misdemeanou?r|pending charges|background.?(check|screen)|drug (test|screen)"
    r"|salary.?history|(current|present|previous|past|last|prior).?(base.?)?(salary|compensation|ctc|pay|wage)|last drawn"
    r"|date.?of.?birth|birth.?date|\bdob\b|\bage\b|how old|over (the age of )?18|at least 18|18 years|under 18|marital"
    r"|security clearance|clearance level|non.?compete|non.?solicit|restrictive covenant"
    r"|have you (ever )?been (terminated|dismissed|fired|discharged)|relatives? (who )?(are )?(employed|working)"
    r"|related to (any|an) (current )?employee",
    _I,
)

EEO = re.compile(
    r"\brace\b|racial|ethnic|hispanic|latin[oax]|gender|\bsex\b|pronoun|sexual.?orientation|transgender|\blgbt|disabilit"
    r"|veteran|military.?(status|service|spouse)|armed forces|religio|demographic|self.?identif"
    r"|voluntary (self|disclosure|information)|equal (employment )?opportunit|\beeo(c)?\b|\bcaste\b|first.?generation",
    _I,
)

DECLARATION = re.compile(
    r"\bi (hereby |have read and |fully )?(agree|accept|acknowledge|certify|confirm|consent|understand|attest|declare|authori[sz]e|affirm)"
    r"|agree to|terms.?(and|&|of).?(conditions|use|service)|privacy.?(policy|notice|statement)|\bconsent\b|read and (understood|accept)"
    r"|by (checking|ticking|selecting|submitting)|true,? (accurate|correct|and complete)|(accurate|correct) and complete"
    r"|information (provided |given )?(is|was) (true|accurate|correct)|\battest|declaration|\bgdpr\b|data protection"
    r"|(retain|store|process(ing)?|use) (of )?my (personal )?(data|information|details)|personal data",
    _I,
)

MARKETING = re.compile(
    r"job alerts?|talent (community|network|pool|pipeline)|newsletter|marketing|(email|text|sms|whatsapp) (me|updates|notifications|alerts)"
    r"|(future|other) (job )?(opportunities|openings|roles|positions|vacancies)|keep me (informed|updated|posted)"
    r"|stay (connected|in touch)|subscribe|receive (communications|updates|news|information|offers) (about|from|on)"
    r"|similar (jobs|roles|positions)|promotional",
    _I,
)

TYPED = {"text", "textarea", "email", "tel", "url", "number", "date"}


def squash(text: str | None) -> str:
    out = unicodedata.normalize("NFKC", text or "").replace("’", "'").replace("‘", "'")
    return re.sub(r"\s+", " ", out).strip()


def rule_class(text: str, kind: str = "text") -> str:
    """Same decision order as classifyQuestion() in the extension."""
    t = squash(text)
    if not t:
        return "normal"
    if SECRET.search(t):
        return "secret"
    if SENSITIVE.search(t):
        return "sensitive"
    box = kind == "checkbox"
    if box and MARKETING.search(t):
        return "marketing"
    if DECLARATION.search(t):
        return "marketing" if MARKETING.search(t) else "declaration"
    if EEO.search(t):
        return "eeo"
    if MARKETING.search(t) and kind not in TYPED:
        return "marketing"
    return "normal"


def stricter(a: str, b: str) -> str:
    return a if SEVERITY.get(a, 0) >= SEVERITY.get(b, 0) else b
