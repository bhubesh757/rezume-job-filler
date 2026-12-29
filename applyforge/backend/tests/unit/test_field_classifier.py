"""Rule classifier on synthetic labels from generic forms, Workday, Greenhouse, Lever and Indian portals."""

import pytest

from applyforge.schemas import FieldDescriptor
from applyforge.services.field_classifier import FieldClassifier, normalize

C = FieldClassifier()

LABELS = [
    # generic / identity
    ("First Name", "first_name"),
    ("Given Name(s)", "first_name"),
    ("Family Name", "last_name"),
    ("Surname", "last_name"),
    ("Last name *", "last_name"),
    ("Full name", "full_name"),
    ("Name", "full_name"),
    ("Candidate Name", "full_name"),
    ("Email Address", "email"),
    ("E-mail", "email"),
    ("Mobile Number", "phone"),
    ("Phone", "phone"),
    ("Contact Number", "phone"),
    ("City", "city"),
    ("Country", "country"),
    ("Location (City)", "current_location"),
    ("Where are you currently based?", "current_location"),
    # links
    ("LinkedIn Profile", "linkedin_url"),
    ("LinkedIn URL", "linkedin_url"),
    ("GitHub URL", "github_url"),
    ("Website", "portfolio_url"),
    ("Portfolio link", "portfolio_url"),
    # documents
    ("Resume/CV", "resume_file"),
    ("Upload your resume", "resume_file"),
    ("Cover Letter", "cover_letter_text"),
    # Naukri / Indian portals
    ("Current CTC (in Lakhs)", "current_ctc_lpa"),
    ("Expected CTC", "expected_ctc_lpa"),
    ("Expected CTC (LPA)", "expected_ctc_lpa"),
    ("Annual Salary (LPA)", "current_ctc_lpa"),
    ("CTC", "current_ctc_lpa"),
    ("Notice Period", "notice_period_days"),
    ("Notice period (days)", "notice_period_days"),
    ("How soon can you join?", "notice_period_days"),
    ("Total Experience (Years)", "total_experience_years"),
    ("Years of experience", "total_experience_years"),
    ("Current Location", "current_location"),
    ("Preferred Location", "preferred_location"),
    ("Key Skills", "skills"),
    ("Highest Qualification", "education_degree"),
    ("Year of Passing", "graduation_year"),
    ("College / University", "education_school"),
    ("Resume Headline", "about_you"),
    ("Current Designation", "current_title"),
    ("Current Company", "current_company"),
    ("Current Employer", "current_company"),
    ("Desired salary", "expected_ctc_lpa"),
    ("Current salary", "current_ctc_lpa"),
    ("Are you willing to relocate?", "willing_to_relocate"),
    ("Earliest start date", "date_available"),
    # employment / education
    ("Job Title", "current_title"),
    ("Company name", "current_company"),
    ("Degree", "education_degree"),
    ("School", "education_school"),
    ("Graduation year", "graduation_year"),
    ("Skills", "skills"),
    # free text
    ("How did you hear about us?", "how_did_you_hear"),
    ("Why do you want to work at Contoso?", "why_company"),
    ("Why are you interested in this role?", "why_role"),
    ("Tell us about yourself", "about_you"),
    ("Additional Information", "additional_info"),
    ("Anything else you'd like us to know?", "additional_info"),
    # sensitive (Workday / Greenhouse EEO and eligibility)
    ("Are you legally authorized to work in India?", "work_authorization"),
    ("Will you now or in the future require sponsorship for employment visa status?", "requires_sponsorship"),
    ("Gender", "gender"),
    ("Veteran Status", "veteran_status"),
    ("Disability Status", "disability_status"),
    ("Race/Ethnicity", "race_ethnicity"),
    ("Have you ever been convicted of a crime?", "criminal_record"),
    ("Are you at least 18 years of age?", "age_over_18"),
    ("I agree to the privacy policy", "privacy_consent"),
    ("I hereby declare that the information provided is true", "legal_declaration"),
]


@pytest.mark.parametrize(("label", "expected"), LABELS)
def test_label_classification(label, expected):
    result = C.classify(FieldDescriptor(field_id="f", label=label))
    assert result.key == expected
    assert result.confidence >= 0.75
    assert result.matched_on == "label"


def test_at_least_60_labelled_examples():
    assert len(LABELS) >= 60


NAMES = [
    ("legalNameSection_firstName", "first_name"),  # Workday
    ("legalNameSection_lastName", "last_name"),
    ("job_application[first_name]", "first_name"),  # Greenhouse
    ("job_application[email]", "email"),
    ("urls[LinkedIn]", "linkedin_url"),  # Lever
    ("urls[GitHub]", "github_url"),
    ("urls[Portfolio]", "portfolio_url"),
    ("org", "current_company"),
    ("comments", "additional_info"),
    ("noticePeriod", "notice_period_days"),
    ("expectedCtc", "expected_ctc_lpa"),
]


@pytest.mark.parametrize(("name", "expected"), NAMES)
def test_name_attribute_conventions(name, expected):
    result = C.classify(FieldDescriptor(field_id="f", name=name))
    assert result.key == expected
    assert result.matched_on == "name"
    assert result.confidence == pytest.approx(0.85)


BLOCKED = [
    "Password",
    "Confirm password",
    "PAN Number",
    "Aadhaar Number",
    "Passport number",
    "Date of Birth",
    "Enter OTP",
    "Bank account number",
    "Middle Name",
    "Phone Device Type",
    "Address Line 1",
    "Postal Code",
    "State",
    "Credit card number",
    "UAN",
]


@pytest.mark.parametrize("label", BLOCKED)
def test_secret_and_keyless_fields_are_unknown_and_blocked(label):
    result = C.classify(FieldDescriptor(field_id="f", label=label))
    assert result.key == "unknown"
    assert result.blocked_reason


def test_marketing_checkbox_is_blocked():
    r = C.classify(FieldDescriptor(field_id="f", label="Email me job alerts and similar jobs", html_type="checkbox"))
    assert r.key == "unknown" and "marketing" in r.blocked_reason


def test_label_and_name_agreement_raises_confidence():
    r = C.classify(FieldDescriptor(field_id="f", label="First name", name="job_application[first_name]"))
    assert r.confidence == pytest.approx(0.98)


def test_label_name_conflict_lowers_confidence():
    r = C.classify(FieldDescriptor(field_id="f", label="Email", name="phone"))
    assert r.key == "email" and r.confidence == pytest.approx(0.85)


def test_placeholder_only():
    r = C.classify(FieldDescriptor(field_id="f", placeholder="e.g. 60 days notice"))
    assert r.key == "notice_period_days" and r.matched_on == "placeholder"


@pytest.mark.parametrize(
    ("html_type", "key"),
    [("email", "email"), ("tel", "phone"), ("file", "resume_file"), ("url", "portfolio_url"), ("text", "unknown")],
)
def test_type_hints_when_no_text(html_type, key):
    assert C.classify(FieldDescriptor(field_id="f", html_type=html_type)).key == key


def test_cover_letter_file_vs_text():
    assert C.classify(FieldDescriptor(field_id="f", label="Cover letter", html_type="file")).key == "cover_letter_file"
    assert C.classify(FieldDescriptor(field_id="f", label="Cover letter", html_type="textarea")).key == "cover_letter_text"


def test_education_section_name_means_school():
    r = C.classify(FieldDescriptor(field_id="f", label="Name", section="Education"))
    assert r.key == "education_school"


def test_greenhouse_custom_question_name_is_unknown_without_label():
    r = C.classify(FieldDescriptor(field_id="f", name="job_application[answers_attributes][0][text_value]"))
    assert r.key == "unknown" and not r.blocked_reason


def test_normalize_splits_camel_and_brackets():
    assert normalize("legalNameSection_firstName*") == "legal name section first name"
    assert normalize("urls[LinkedIn]") == "urls linked in"
