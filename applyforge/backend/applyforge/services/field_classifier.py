"""Rule-based field classifier: label / name / placeholder / type -> FieldKey + confidence.

Covers generic forms plus Workday (data-automation-id style names such as legalNameSection_firstName),
Greenhouse (job_application[first_name]), Lever (urls[LinkedIn], org, comments) and Indian portals
(Naukri, Instahire, foundit: CTC, LPA, notice period, current location, key skills, highest qualification).

Fields that ask for secrets (passwords, OTPs, government ids, bank/card numbers, CAPTCHAs), marketing opt-ins and
details without a FieldKey (middle name, street address, date of birth) are classified "unknown" with a
blocked_reason so the mapper never fills them.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

from ..fieldkeys import UNKNOWN
from ..schemas import FieldDescriptor

_I = re.IGNORECASE

SECRET = re.compile(
    r"password|passwd|passcode|\botp\b|one.?time.?(code|password|pin)|verification.?(code|pin)|security.?(code|pin|question"
    r"|answer)|\b2fa\b|\bmfa\b|\bpin\b(?!\s*-?code)|\bssn\b|social.?security|aadhaa?r|\bpan\b.?(card|number|no)?"
    r"|passport|national.?(id|insurance)|government.?(issued.?)?id|driver'?s?.?licen[cs]e|tax.?(id|identification)"
    r"|credit.?card|debit.?card|card.?number|\bcvv\b|\bcvc\b|bank.?(account|details)|account.?number|\bifsc\b"
    r"|routing.?number|\biban\b|captcha|date.?of.?birth|birth.?date|\bdob\b|\buan\b",
    _I,
)
MARKETING = re.compile(
    r"job alerts?|talent (community|network|pool)|newsletter|marketing|(email|text|sms|whatsapp) (me|updates|alerts)"
    r"|(future|other) (job )?(opportunities|openings|roles)|keep me (informed|updated|posted)|subscribe|promotional"
    r"|similar (jobs|roles)",
    _I,
)
NO_KEY = re.compile(
    r"middle.?name|nick.?name|preferred.?(first.?)?name|father'?s|mother'?s|spouse|maiden"
    r"|phone.?(extension|device|type)|device.?type|\bextension\b|address.?line|street|postal|zip|\bpin.?code\b"
    r"|\bstate\b|province|county|landmark|apartment|house.?(no|number)|marital|religion|blood.?group|referr(er|al) (name"
    r"|email|code)|employee (id|referral)",
    _I,
)

# Ordered (key, pattern). First match wins inside one text; order encodes priority.
RULES: list[tuple[str, re.Pattern[str]]] = [
    (k, re.compile(p, _I))
    for k, p in [
        # --- sensitive (explicit answers only) ---
        ("requires_sponsorship", r"sponsor"),
        (
            "work_authorization",
            r"work.?(permit|authori[sz]ation|eligib\w*)|authori[sz]ed to work|legally (authori[sz]ed|eligible"
            r"|entitled|permitted)|right to work|eligib\w* to work|\bvisa\b|citizenship|nationality"
            r"|immigration status",
        ),
        ("criminal_record", r"criminal|convict|felony|misdemeanou?r|pending charges|offen[cs]e"),
        ("veteran_status", r"veteran|military|armed forces"),
        ("disability_status", r"disabilit|handicap|differently.?abled|\bpwd\b|accommodation"),
        ("race_ethnicity", r"\brace\b|racial|ethnic|hispanic|latin[oax]|\bcaste\b"),
        ("gender", r"gender|\bsex\b|pronoun"),
        ("age_over_18", r"over (the age of )?18|at least 18|18 years|\bage\b|how old"),
        ("privacy_consent", r"privacy|gdpr|data protection|personal (data|information)|consent"),
        (
            "legal_declaration",
            r"declar|hereby|i (certify|confirm|attest|affirm|acknowledge)|true,? (accurate|correct)"
            r"|accurate and complete|terms (and|&|of)|agree to|\bagree\b|undertaking",
        ),
        # --- free text ---
        (
            "how_did_you_hear",
            r"how did you (hear|find|learn|come)|hear about|where did you (see|find|hear)"
            r"|source of (application|hire)|referral source|how you found",
        ),
        (
            "why_company",
            r"why (do you want to|would you like to|are you interested in|you want to)? ?(work|join)"
            r"|why (us|this company|our company)|what (attracts|excites|interests|draws) you (to|about) (us|the company"
            r"|our|this company)|interest(ed)? in (working (at|for|with)|joining)",
        ),
        (
            "why_role",
            r"why (this|the) (role|position|job|opportunity)|why are you (a good fit|interested in (this|the) (role"
            r"|position))|(interest|interested) in (this|the) (role|position)|good fit|right fit|motivat",
        ),
        ("cover_letter_text", r"cover.?letter|covering letter|motivation letter"),
        (
            "about_you",
            r"resume headline|profile summary|about (yourself|you)\b|tell (us|me) about|summary|introduce yourself"
            r"|\bbio\b|describe yourself|headline",
        ),
        (
            "additional_info",
            r"additional (info|information|comments|details)|anything else|other information|\bcomments?\b"
            r"|message to (the )?(hiring|recruit)",
        ),
        # --- documents ---
        ("resume_file", r"resume|r[ée]sum[ée]|\bcv\b|curriculum vitae|bio.?data"),
        # --- links ---
        ("linkedin_url", r"linked.?in"),
        ("github_url", r"git.?hub|gitlab|bitbucket"),
        ("portfolio_url", r"portfolio|personal (web)?site|\bwebsite\b|\bblog\b|other (link|url|website)s?|\burls?\b"),
        # --- contact ---
        # "Phone country code" / "ISD code" / name phoneNumber-country, but not "Mobile number (include country code)"
        (
            "phone_country_code",
            r"^(?!.*\b(includ\w*|with|plus)\b\W*(the )?(country|dial|isd)).*(\b(country|dial(l?ing)?|calling|isd|std)\b"
            r"\s*(dial(l?ing)? )?code\b|\bcountry (code|dial)\b|\bphone( number)? country\b|\bdial(l?ing)? prefix\b)",
        ),
        ("email", r"e.?mail"),
        ("phone", r"phone|mobile|contact (number|no)|\bcell\b|whatsapp|\btel\b|telephone"),
        # --- compensation / availability (Indian portals) ---
        (
            "expected_ctc_lpa",
            r"expected.?(ctc|salary|compensation|pay|package|annual)|desired (salary|compensation|pay)"
            r"|salary expectations?|\bectc\b|expected lpa",
        ),
        (
            "current_ctc_lpa",
            r"current.?(ctc|salary|compensation|package|annual|fixed)|present (ctc|salary)|\bcctc\b"
            r"|last drawn|\bctc\b|annual (salary|package)|\blpa\b|\blakhs?\b",
        ),
        ("expected_ctc_lpa", r"\bsalary\b|compensation"),
        (
            "date_available",
            r"date available|available (from|to start)|start date|earliest (start|joining) date"
            r"|when can you (start|join)|availability date|joining date|available to join",
        ),
        ("notice_period_days", r"notice|how soon can you join|joining time|days to join|time to join|serving"),
        ("willing_to_relocate", r"relocat"),
        (
            "total_experience_years",
            r"(total|overall|relevant|work|professional)? ?experience|years of exp|\byoe\b"
            r"|exp(erience)?\s*\(?(in )?(years|yrs)|how many years|\bexp\b",
        ),
        # --- employment ---
        (
            "current_company",
            r"(current|present|latest|last|recent) (company|employer|organi[sz]ation)|company.?name"
            r"|employer|\borg\b|organi[sz]ation|\bcompany\b",
        ),
        (
            "current_title",
            r"(current|present|latest|recent) (job )?(title|designation|role|position)|job.?title|designation"
            r"|\btitle\b|current role",
        ),
        # --- location ---
        (
            "preferred_location",
            r"preferred (job |work )?(location|city|cities)|location preference|desired location"
            r"|where would you like to work|preferred work",
        ),
        (
            "current_location",
            r"current (location|city)|where are you (currently )?(based|located)|present location"
            r"|location|based in|residence|\baddress\b",
        ),
        ("city", r"\bcity\b|\btown\b"),
        ("country", r"\bcountry\b|nation\b"),
        # --- education ---
        (
            "graduation_year",
            r"graduation (year|date)|year of (graduation|passing|completion)|passing year|passed out"
            r"|\bbatch\b|class of|grad(uation)? year|year.?of.?passing",
        ),
        ("education_school", r"school|college|university|institut|alma mater"),
        ("education_degree", r"degree|qualification|education|\bcourse\b|discipline|speciali[sz]ation|\bmajor\b"),
        # --- skills ---
        ("skills", r"skills?|technolog|tech stack|\btools\b|competenc|expertise|proficien"),
        # --- names (last: "company name", "college name" are caught above) ---
        ("first_name", r"first.?name|given.?name|fore.?name|\bfname\b|first$"),
        ("last_name", r"last.?name|sur.?name|family.?name|\blname\b|last$"),
        ("full_name", r"full.?name|your name|candidate name|legal.?name|applicant name|\bname\b"),
    ]
]

EDUCATION_SECTION = re.compile(r"education|academic|qualification|school|college|university", _I)


def normalize(text: str) -> str:
    """'legalNameSection_firstName' -> 'legal name section first name'; strips '*', brackets, accents."""
    text = unicodedata.normalize("NFKC", text or "").replace("’", "'")
    text = re.sub(r"([a-z])([A-Z])", r"\1 \2", text)
    text = re.sub(r"[\[\]_\-./:()*?|]+", " ", text)
    return re.sub(r"\s+", " ", text).strip().lower()


@dataclass(frozen=True)
class ClassifierResult:
    key: str
    confidence: float
    matched_on: str = ""  # label | name | placeholder | type | ""
    blocked_reason: str = ""


def _first_rule(text: str) -> str | None:
    if not text:
        return None
    for key, pattern in RULES:
        if pattern.search(text):
            return key
    return None


class FieldClassifier:
    LABEL, NAME, PLACEHOLDER = 0.95, 0.85, 0.8

    def classify(self, field: FieldDescriptor) -> ClassifierResult:
        label = normalize(field.label)
        name = normalize(field.name)
        placeholder = normalize(field.placeholder)
        texts = [t for t in (label, name, placeholder) if t]

        for text in texts:
            if SECRET.search(text):
                return ClassifierResult(UNKNOWN, 0.0, "", "secret or identity-document field: never filled")
        primary = label or placeholder or name
        if primary and field.html_type in {"checkbox", "radio", "select"} and MARKETING.search(primary):
            return ClassifierResult(UNKNOWN, 0.0, "", "marketing opt-in: left for the user")
        if primary and NO_KEY.search(primary) and not (_first_rule(primary) or "").startswith(("work_", "requires_")):
            return ClassifierResult(UNKNOWN, 0.0, "", "no matching profile field")

        key_l, key_n, key_p = _first_rule(label), _first_rule(name), _first_rule(placeholder)
        if key_l:
            key, conf, on = key_l, self.LABEL, "label"
            if key_n and key_n == key_l:
                conf = 0.98
            elif key_n and key_n not in {key_l, "full_name"}:
                conf = 0.85
        elif key_n:
            key, conf, on = key_n, self.NAME, "name"
            if key_p == key_n:
                conf = 0.9
        elif key_p:
            key, conf, on = key_p, self.PLACEHOLDER, "placeholder"
        else:
            return self._type_hint(field)

        key = self._refine(key, field)
        return ClassifierResult(key, conf, on)

    def _refine(self, key: str, field: FieldDescriptor) -> str:
        if key in {"cover_letter_text", "cover_letter_file"}:
            return "cover_letter_file" if field.html_type == "file" else "cover_letter_text"
        if key == "resume_file" and field.html_type not in {"file", "text", "url"}:
            return "about_you" if field.html_type == "textarea" else key
        if key == "full_name" and field.section and EDUCATION_SECTION.search(field.section):
            return "education_school"
        if field.html_type == "file" and key not in {"resume_file", "cover_letter_file"}:
            return "resume_file" if key in {"about_you", "additional_info"} else key
        return key

    @staticmethod
    def _type_hint(field: FieldDescriptor) -> ClassifierResult:
        hints = {"email": ("email", 0.9), "tel": ("phone", 0.85), "file": ("resume_file", 0.7), "url": ("portfolio_url", 0.6)}
        if field.html_type in hints:
            key, conf = hints[field.html_type]
            return ClassifierResult(key, conf, "type")
        return ClassifierResult(UNKNOWN, 0.0, "")
