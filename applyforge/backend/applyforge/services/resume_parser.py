"""Resume text extraction (txt/pdf/docx) and rule-based parsing into skills, contacts, links, education, years."""

from __future__ import annotations

import io
import re
from datetime import UTC, datetime

from ..schemas import EducationParsed, ParsedResume
from .skills_vocab import extract_skills


class ResumeFormatError(ValueError):
    """Unsupported or unreadable resume file."""


EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")
PHONE = re.compile(r"(?<![\w/])(?:\+\d{1,3}[\s-]?)?(?:\(?\d{2,5}\)?[\s-]?)?\d{3,5}[\s-]?\d{4,5}(?![\w/])")
LINK = re.compile(r"(?:https?://|www\.)[^\s<>()\"']+|\b(?:linkedin\.com|github\.com|gitlab\.com)/[^\s<>()\"']+", re.I)

DEGREE = re.compile(
    r"\b(Ph\.?\s?D|Doctor of [A-Z][a-z]+|M\.?\s?Tech|B\.?\s?Tech|M\.?\s?E\.?(?=\s)|B\.?\s?E\.?(?=\s)|MCA|BCA|MBA|BBA|"
    r"M\.?\s?Sc|B\.?\s?Sc|M\.?\s?Com|B\.?\s?Com|M\.?\s?S\.?(?=\s)|B\.?\s?S\.?(?=\s)|B\.?\s?A\.?(?=\s)|M\.?\s?A\.?(?=\s)|"
    r"Bachelor(?:'s)?(?: of [A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+)?)?|Master(?:'s)?(?: of [A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+)?)?|"
    r"Diploma(?: in [A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+)?)?)",
)
SCHOOL = re.compile(
    r"([A-Z][A-Za-z.&'-]*(?:\s+(?:of|and|for|&|[A-Z][A-Za-z.&'-]*))*\s+"
    r"(?:University|Institute|College|School|Academy|IIT|NIT|IIIT)(?:\s+of\s+[A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+)*)?"
    r"|(?:IIT|NIT|IIIT|BITS|VIT)\s*[A-Z]?[A-Za-z]*)"
)
YEAR = re.compile(r"\b(19[5-9]\d|20\d\d)\b")
EXPLICIT_YEARS = re.compile(r"(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)(?:\s+of)?\s+(?:\w+\s+){0,3}?(?:experience|exp)\b", re.I)
MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec"
RANGE = re.compile(
    rf"(?:(?P<m1>{MONTHS})[a-z]*\.?\s+)?(?P<y1>(?:19|20)\d\d)\s*(?:-|–|—|to)\s*"
    rf"(?:(?:(?P<m2>{MONTHS})[a-z]*\.?\s+)?(?P<y2>(?:19|20)\d\d)|(?P<now>present|current|now|till date|date))",
    re.I,
)
_MONTH_NUM = {
    m: i + 1 for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"])
}


def _month(name: str | None, default: int) -> int:
    return _MONTH_NUM.get((name or "")[:3].lower(), default)


def extract_text(data: bytes, filename: str = "", content_type: str = "") -> str:
    """Plain text from a .txt, .pdf or .docx upload."""
    name = filename.lower()
    ctype = (content_type or "").lower()
    if name.endswith(".pdf") or "pdf" in ctype or data[:5] == b"%PDF-":
        return _pdf_text(data)
    if name.endswith(".docx") or "wordprocessingml" in ctype or (data[:2] == b"PK" and not name.endswith(".txt")):
        return _docx_text(data)
    if name.endswith((".txt", ".md")) or ctype.startswith("text/") or not name:
        try:
            return data.decode("utf-8")
        except UnicodeDecodeError:
            return data.decode("latin-1")
    raise ResumeFormatError("unsupported resume format; use .txt, .pdf or .docx")


def _pdf_text(data: bytes) -> str:
    try:
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(data))
        return "\n".join((page.extract_text() or "") for page in reader.pages[:30])
    except Exception as error:
        raise ResumeFormatError("could not read PDF") from error


def _docx_text(data: bytes) -> str:
    try:
        import docx

        document = docx.Document(io.BytesIO(data))
        parts = [p.text for p in document.paragraphs]
        for table in document.tables:
            for row in table.rows:
                parts.append(" | ".join(cell.text for cell in row.cells))
        return "\n".join(parts)
    except Exception as error:
        raise ResumeFormatError("could not read DOCX") from error


def _phones(text: str) -> list[str]:
    out: list[str] = []
    for match in PHONE.finditer(text):
        raw = match.group(0).strip()
        digits = re.sub(r"\D", "", raw)
        if not 10 <= len(digits) <= 13:
            continue
        if RANGE.fullmatch(raw) or re.fullmatch(r"(19|20)\d\d\s*-\s*(19|20)\d\d", raw):
            continue
        if raw not in out:
            out.append(raw)
    return out


def _links(text: str) -> list[str]:
    out: list[str] = []
    for match in LINK.finditer(text):
        link = match.group(0).rstrip(".,;:)")
        if not link.lower().startswith("http"):
            link = (
                "https://" + link.removeprefix("www.").removeprefix("WWW.")
                if "linkedin" in link.lower() or "github" in link.lower() or "gitlab" in link.lower()
                else "https://" + link
            )
        if link not in out and "@" not in link:
            out.append(link)
    return out


def _education(text: str) -> list[EducationParsed]:
    results: list[EducationParsed] = []
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    for i, line in enumerate(lines):
        degree = DEGREE.search(line)
        if not degree:
            continue
        window = " ".join(lines[i : i + 3])
        school = SCHOOL.search(line) or SCHOOL.search(window)
        years = [int(y) for y in YEAR.findall(window)]
        entry = EducationParsed(
            degree=re.sub(r"\s+", " ", degree.group(1)).strip(),
            school=school.group(0).strip() if school else "",
            graduation_year=max(years) if years else None,
        )
        if all(e.degree != entry.degree or e.school != entry.school for e in results):
            results.append(entry)
    return results[:10]


def _experience_years(text: str, now: datetime | None = None) -> float | None:
    explicit = [float(m.group(1)) for m in EXPLICIT_YEARS.finditer(text)]
    explicit = [v for v in explicit if 0 <= v <= 50]
    if explicit:
        return max(explicit)
    today = now or datetime.now(UTC)
    months: set[tuple[int, int]] = set()
    edu_lines = {i for i, ln in enumerate(text.splitlines()) if DEGREE.search(ln)}
    for i, line in enumerate(text.splitlines()):
        if i in edu_lines:
            continue
        for m in RANGE.finditer(line):
            y1, m1 = int(m.group("y1")), _month(m.group("m1"), 1)
            if m.group("now"):
                y2, m2 = today.year, today.month
            else:
                y2 = int(m.group("y2"))
                m2 = _month(m.group("m2"), 12)
            start, end = y1 * 12 + (m1 - 1), y2 * 12 + (m2 - 1)
            if end < start or end - start > 50 * 12:
                continue
            for k in range(start, end + 1 if m.group("now") is None else end):
                months.add(divmod(k, 12))
    if not months:
        return None
    return round(len(months) / 12, 1)


def parse_resume_text(text: str, now: datetime | None = None) -> ParsedResume:
    text = text.replace("\r\n", "\n")
    emails = list(dict.fromkeys(m.group(0) for m in EMAIL.finditer(text)))
    return ParsedResume(
        skills=extract_skills(text),
        emails=emails[:5],
        phones=_phones(text)[:5],
        education=_education(text),
        experience_years=_experience_years(text, now),
        links=_links(text)[:20],
    )


class ResumeParser:
    def parse_bytes(self, data: bytes, filename: str = "", content_type: str = "") -> tuple[str, ParsedResume]:
        text = extract_text(data, filename, content_type)
        return text, parse_resume_text(text)

    def parse_text(self, text: str) -> ParsedResume:
        return parse_resume_text(text)
