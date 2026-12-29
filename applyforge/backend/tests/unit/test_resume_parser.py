import io
from datetime import UTC, datetime

import docx
import pytest

from applyforge.services.resume_parser import ResumeFormatError, ResumeParser, extract_text, parse_resume_text

NOW = datetime(2026, 12, 1, tzinfo=UTC)
RESUME = """Asha Verma
asha.verma@example.com | +91 90000 12345 | linkedin.com/in/asha-verma-example | https://github.com/asha-example
Summary: Backend engineer.
Experience
Backend Engineer, Northwind Labs   Jan 2022 - Present
Intern, Contoso   Jun 2021 - Dec 2021
Skills: Python, FastAPI, PostgreSQL, Docker, k8s, REST APIs
Education
MCA, Lakeside Institute of Technology, 2021
BCA - Riverbend College 2019
"""


def make_pdf(text: str) -> bytes:
    """Minimal single-page PDF with one text line (Helvetica)."""
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode()
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out, offsets = io.BytesIO(), []
    out.write(b"%PDF-1.4\n")
    for i, body in enumerate(objs, 1):
        offsets.append(out.tell())
        out.write(f"{i} 0 obj\n".encode() + body + b"\nendobj\n")
    xref = out.tell()
    out.write(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode())
    for off in offsets:
        out.write(f"{off:010d} 00000 n \n".encode())
    out.write(f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode())
    return out.getvalue()


def make_docx(lines: list[str]) -> bytes:
    document = docx.Document()
    for line in lines:
        document.add_paragraph(line)
    table = document.add_table(rows=1, cols=2)
    table.rows[0].cells[0].text = "Skills"
    table.rows[0].cells[1].text = "Kafka, Redis"
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


def test_parse_full_text_resume():
    parsed = parse_resume_text(RESUME, now=NOW)
    assert parsed.skills == ["Python", "FastAPI", "PostgreSQL", "Docker", "Kubernetes", "REST APIs"]
    assert parsed.emails == ["asha.verma@example.com"]
    assert parsed.phones == ["+91 90000 12345"]
    assert "https://github.com/asha-example" in parsed.links
    assert "https://linkedin.com/in/asha-verma-example" in parsed.links
    assert [(e.degree, e.school, e.graduation_year) for e in parsed.education] == [
        ("MCA", "Lakeside Institute of Technology", 2021),
        ("BCA", "Riverbend College", 2019),
    ]
    assert parsed.experience_years == pytest.approx(5.5)


def test_explicit_years_wins():
    assert parse_resume_text("Engineer with 4+ years of experience in Python").experience_years == 4.0
    assert parse_resume_text("3.5 yrs experience").experience_years == 3.5


def test_no_experience_and_year_ranges_not_phones():
    parsed = parse_resume_text("Projects 2019 - 2022 and 2020-2021")
    assert parsed.phones == []
    assert parse_resume_text("nothing here").experience_years is None


def test_overlapping_ranges_counted_once():
    text = "A  Jan 2020 - Dec 2020\nB  Jun 2020 - Dec 2020"
    assert parse_resume_text(text).experience_years == 1.0


def test_extract_txt_pdf_docx():
    assert "Python" in extract_text(b"Skills: Python", "cv.txt", "text/plain")
    assert "FastAPI" in extract_text(make_pdf("Skills Python FastAPI"), "cv.pdf", "application/pdf")
    text = extract_text(make_docx(["Asha Verma", "Skills: Python"]), "cv.docx", "")
    assert "Python" in text and "Kafka" in text
    assert extract_text("Café".encode("latin-1"), "cv.txt") == "Café"


def test_parser_bytes_api():
    text, parsed = ResumeParser().parse_bytes(make_docx(["Skills: Docker, AWS"]), "x.docx")
    assert "Docker" in parsed.skills and "Redis" in parsed.skills
    assert ResumeParser().parse_text("Go and Rust developer").skills == ["Go", "Rust"]


@pytest.mark.parametrize(("data", "name"), [(b"%PDF-broken", "x.pdf"), (b"PK\x03\x04junk", "x.docx"), (b"\x00\x01", "x.exe")])
def test_bad_files_raise_format_error(data, name):
    with pytest.raises(ResumeFormatError):
        extract_text(data, name, "application/octet-stream")
