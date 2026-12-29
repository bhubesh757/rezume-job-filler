"""ValidationEngine: required, formats, maxlength, option membership."""

from __future__ import annotations

import re
from typing import Any

from ..schemas import FieldDescriptor, Issue
from .options import real_options

EMAIL = re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$")
PHONE = re.compile(r"^\+?[0-9 ()-]{7,20}$")
URL = re.compile(r"^https?://[^\s/$.?#][^\s]*\.[^\s]{2,}$", re.I)
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _empty(value: Any) -> bool:
    return value is None or value is False or (isinstance(value, str) and not value.strip()) or value == []


class ValidationEngine:
    def validate(self, fields: list[FieldDescriptor], values: dict[str, Any]) -> list[Issue]:
        issues: list[Issue] = []
        known = {f.field_id for f in fields}
        for field in fields:
            value = values.get(field.field_id)
            issues.extend(self._check(field, value))
        for field_id in values:
            if field_id not in known:
                issues.append(
                    Issue(
                        field_id=field_id, code="unknown_field", message="value for a field not in the form", severity="warning"
                    )
                )
        return issues

    def _check(self, field: FieldDescriptor, value: Any) -> list[Issue]:
        fid = field.field_id

        def err(code: str, message: str, severity: str = "error") -> Issue:
            return Issue(field_id=fid, code=code, message=message, severity=severity)  # type: ignore[arg-type]

        if _empty(value):
            if field.required and field.html_type != "file":
                return [err("required", f"'{field.label or field.name or fid}' is required")]
            if field.required and field.html_type == "file":
                return [err("required_file", "a file must be attached", "warning")]
            return []
        out: list[Issue] = []
        text = value if isinstance(value, str) else None
        if field.html_type == "email" and text is not None and not EMAIL.match(text.strip()):
            out.append(err("invalid_email", "not a valid email address"))
        if (
            field.html_type == "tel"
            and text is not None
            and (not PHONE.match(text.strip()) or not 7 <= sum(c.isdigit() for c in text) <= 15)
        ):
            out.append(err("invalid_phone", "not a valid phone number"))
        if field.html_type == "url" and text is not None and not URL.match(text.strip()):
            out.append(err("invalid_url", "not a valid http(s) URL"))
        if field.html_type == "number":
            try:
                float(str(value))
            except ValueError:
                out.append(err("invalid_number", "not a number"))
        if field.html_type == "date" and text is not None and not DATE.match(text.strip()):
            out.append(err("invalid_date", "use YYYY-MM-DD"))
        if field.maxlength and isinstance(value, str) and len(value) > field.maxlength:
            out.append(err("maxlength", f"longer than {field.maxlength} characters"))
        options = real_options(field.options)
        if field.html_type in {"select", "radio"} and options:
            if not isinstance(value, str) or value not in options:
                out.append(err("invalid_option", "value is not one of the field's options"))
        if field.html_type == "checkbox" and options and isinstance(value, list):
            bad = [v for v in value if v not in options]
            if bad:
                out.append(err("invalid_option", "some values are not options of the field"))
        if field.html_type == "checkbox" and not options and not isinstance(value, bool):
            out.append(err("invalid_checkbox", "checkbox value must be true or false"))
        return out
