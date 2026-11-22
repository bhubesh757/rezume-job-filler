"""Builds the (question text -> profile key, question class) dataset.

Sources:
  1. apps/extension/e2e/fixtures/*.html: each page embeds <script id="rjf-expected"> mapping selectors to profile keys,
     "skip" or "answer:<id>". We find each selector's element and read its question text the way a form reader would
     (aria-label, aria-labelledby, <label for>, wrapping <label>, placeholder, nearest preceding text, then name/id).
  2. apps/extension/e2e/autopilot/fixtures/*.html: unlabelled ATS-style pages. Their question texts are added for the
     question-class task only (weak labels from the rule port), never for the key task.
  3. apps/ai/data/seed.json: hand-written, fictional question variants with explicit labels for every key and class.

Everything here is synthetic practice-form text; no personal data is read or stored.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from html import unescape
from html.parser import HTMLParser
from pathlib import Path

from .question_rules import QUESTION_CLASSES, rule_class

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[1]
FIXTURES = REPO / "apps" / "extension" / "e2e" / "fixtures"
AUTOPILOT_FIXTURES = REPO / "apps" / "extension" / "e2e" / "autopilot" / "fixtures"
SEED = ROOT / "data" / "seed.json"

PROFILE_KEYS = (
    "fullName", "firstName", "lastName", "email", "phone", "location", "city", "region", "country", "postalCode",
    "streetAddress", "website", "linkedin", "github", "headline", "currentTitle", "currentEmployer", "yearsExperience",
    "school", "degree", "fieldOfStudy", "graduationYear", "gpa", "skills", "summary",
)
NONE_KEY = "none"  # "no profile key": skipped, saved-answer or sensitive questions
KEY_LABELS = (*PROFILE_KEYS, NONE_KEY)

GENERIC = re.compile(r"(please )?(select|choose|pick|search)( one| an option)?\W*|type to search\W*|\W*", re.I)
SINGLE_DIGIT_BOX = re.compile(r"digit \d+", re.I)
# Fixture "skip" labels sometimes mean "this profile has no value" or "already filled", not "no profile key".
# These are the semantic keys for such questions; any other skip that conflicts with a key label is dropped.
SEMANTIC_OVERRIDES = ((re.compile(r"\bzip\b|postal|post ?code", re.I), "postalCode"),
                      (re.compile(r"street|address line", re.I), "streetAddress"))

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
FIELD_TAGS = {"input", "select", "textarea"}


@dataclass
class Sample:
    text: str
    key: str | None  # None: not usable for the key task
    qclass: str
    source: str


class Node:
    __slots__ = ("tag", "attrs", "children", "parent", "text")

    def __init__(self, tag: str, attrs: dict[str, str], parent: "Node | None"):
        self.tag, self.attrs, self.parent = tag, attrs, parent
        self.children: list["Node | str"] = []

    def iter(self):
        yield self
        for child in self.children:
            if isinstance(child, Node):
                yield from child.iter()

    def text_content(self, skip_options: bool = True) -> str:
        parts: list[str] = []
        for child in self.children:
            if isinstance(child, str):
                parts.append(child)
            elif child.tag in {"script", "style", "template"} or (skip_options and child.tag in {"option", "select", "optgroup"}):
                continue
            else:
                parts.append(child.text_content(skip_options))
        return " ".join(parts)


class _TreeBuilder(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("#root", {}, None)
        self.cur = self.root
        self.raw_blocks: list[str] = []  # script/template/srcdoc bodies that may hold more HTML

    def handle_starttag(self, tag, attrs):
        node = Node(tag, {k: (v or "") for k, v in attrs}, self.cur)
        self.cur.children.append(node)
        if tag == "iframe" and node.attrs.get("srcdoc"):
            self.raw_blocks.append(node.attrs["srcdoc"])
        if tag not in VOID:
            self.cur = node

    def handle_startendtag(self, tag, attrs):
        self.cur.children.append(Node(tag, {k: (v or "") for k, v in attrs}, self.cur))

    def handle_endtag(self, tag):
        node = self.cur
        while node is not self.root and node.tag != tag:
            node = node.parent
        if node is not self.root:
            self.cur = node.parent

    def handle_data(self, data):
        if self.cur.tag in {"script", "template"} and self.cur.attrs.get("type") != "application/json":
            self.raw_blocks.append(data)
        self.cur.children.append(data)


def parse_trees(html: str, depth: int = 0) -> list[Node]:
    builder = _TreeBuilder()
    builder.feed(html)
    trees = [builder.root]
    if depth < 2:
        for block in builder.raw_blocks:
            if "<" in block and ("<input" in block or "<label" in block or "<select" in block or "<textarea" in block):
                # Scripts often hold markup inside JS strings: undo the common escapes before re-parsing.
                cleaned = block.replace("\\'", "'").replace('\\"', '"').replace("<\\/", "</").replace("\\n", " ")
                trees.extend(parse_trees(cleaned, depth + 1))
    return trees


def clean(text: str) -> str:
    text = unescape(text).replace("*", " ")
    text = re.sub(r"\((required|optional)\)", " ", text, flags=re.I)
    return re.sub(r"\s+", " ", text).strip(" :-–—\t")


def humanize(name: str) -> str:
    name = re.sub(r"([a-z])([A-Z])", r"\1 \2", name)
    return clean(re.sub(r"[_\-\[\].]+", " ", name))


def _find(trees: list[Node], selector: str) -> tuple[Node, list[Node]] | None:
    sel = selector.split(">>>")[-1].strip()
    m_id = re.fullmatch(r"(?:[\w-]+)?#([\w-]+)", sel)
    m_name = re.fullmatch(r"([\w-]+)?\[name=['\"]?([^'\"\]]+)['\"]?\]", sel)
    for tree in trees:
        for node in tree.iter():
            if m_id and node.attrs.get("id") == m_id.group(1):
                return node, trees
            if m_name and node.attrs.get("name") == m_name.group(2) and (not m_name.group(1) or node.tag == m_name.group(1)):
                return node, trees
    return None


def _by_id(trees: list[Node], ident: str) -> Node | None:
    for tree in trees:
        for node in tree.iter():
            if node.attrs.get("id") == ident:
                return node
    return None


def _preceding_text(el: Node) -> str:
    """Nearest non-empty text before the element in document order (table/div layouts with no <label>)."""
    node = el
    while node.parent is not None:
        parent = node.parent
        idx = parent.children.index(node)
        for sib in reversed(parent.children[:idx]):
            text = clean(sib if isinstance(sib, str) else (sib.text_content() if sib.tag not in FIELD_TAGS else ""))
            if text:
                return text[-160:]
        node = parent
    return ""


def _legend(el: Node) -> str:
    parent = el.parent
    while parent is not None:
        if parent.tag == "fieldset":
            legend = next((c for c in parent.children if isinstance(c, Node) and c.tag == "legend"), None)
            return clean(legend.text_content()) if legend else ""
        if parent.attrs.get("role") in {"radiogroup", "group"}:
            if parent.attrs.get("aria-label"):
                return clean(parent.attrs["aria-label"])
        parent = parent.parent
    return ""


def question_text(el: Node, trees: list[Node]) -> str:
    attrs = el.attrs
    if attrs.get("type", "").lower() == "radio":
        # A radio's own label is an option ("Yes"); the question is the group's legend.
        legend = _legend(el)
        if legend:
            return legend
    if attrs.get("aria-label"):
        return clean(attrs["aria-label"])
    if attrs.get("aria-labelledby"):
        parts = [_by_id(trees, i) for i in attrs["aria-labelledby"].split()]
        text = clean(" ".join(p.text_content() for p in parts if p))
        if text:
            return text
    ident = attrs.get("id")
    if ident:
        for tree in trees:
            for node in tree.iter():
                if node.tag == "label" and node.attrs.get("for") == ident:
                    text = clean(node.text_content())
                    if text:
                        return text
    parent = el.parent
    while parent is not None:
        if parent.tag == "label":
            text = clean(parent.text_content())
            if text:
                return text
        parent = parent.parent
    legend = _legend(el)
    if legend:
        return legend
    if attrs.get("placeholder") and not GENERIC.fullmatch(attrs["placeholder"].strip()):
        return clean(attrs["placeholder"])
    text = _preceding_text(el)
    if text:
        return text
    return humanize(attrs.get("name") or attrs.get("id") or "")


def field_kind(el: Node) -> str:
    if el.tag in {"select", "textarea"}:
        return el.tag
    if el.attrs.get("role") in {"combobox", "listbox"}:
        return "combobox"
    t = el.attrs.get("type", "text").lower()
    return t if t in {"checkbox", "radio"} else "text"


def fixture_samples(directory: Path = FIXTURES) -> list[Sample]:
    out: list[Sample] = []
    for path in sorted(directory.glob("*.html")):
        html = path.read_text(encoding="utf-8")
        m = re.search(r'<script type="application/json" id="rjf-expected">(.*?)</script>', html, re.S)
        if not m:
            continue
        expected = json.loads(m.group(1)).get("fields", {})
        trees = parse_trees(html)
        for selector, label in expected.items():
            found = _find(trees, selector)
            if not found:
                continue
            el, _ = found
            text = question_text(el, trees)
            if not text or GENERIC.fullmatch(text):
                continue
            key = label if label in PROFILE_KEYS else NONE_KEY
            if label == "skip":
                key = next((k for rx, k in SEMANTIC_OVERRIDES if rx.search(text)), key)
            out.append(Sample(text, key, rule_class(text, field_kind(el)), f"fixture:{path.name}"))
    return out


def autopilot_samples(directory: Path = AUTOPILOT_FIXTURES) -> list[Sample]:
    """Question texts from the autopilot pages, for the class task only (weak labels from the rule port)."""
    out: list[Sample] = []
    for path in sorted(directory.glob("*.html")):
        trees = parse_trees(path.read_text(encoding="utf-8"))
        seen: set[str] = set()
        for tree in trees:
            for el in tree.iter():
                if el.tag not in FIELD_TAGS or el.attrs.get("type", "").lower() in {"hidden", "submit", "button", "file"}:
                    continue
                text = question_text(el, trees)
                # "Digit 1".."Digit 6" are one-time-code boxes: secret by context, not by their text, so left out.
                if not text or GENERIC.fullmatch(text) or SINGLE_DIGIT_BOX.fullmatch(text) or text.lower() in seen or len(text) > 300:
                    continue
                seen.add(text.lower())
                kind = "password" if el.attrs.get("type", "").lower() == "password" else field_kind(el)
                qclass = "secret" if kind == "password" else rule_class(text, kind)
                out.append(Sample(text, None, qclass, f"autopilot:{path.name}"))
    return out


def seed_samples(path: Path = SEED) -> list[Sample]:
    data = json.loads(path.read_text(encoding="utf-8"))
    out: list[Sample] = []
    for key, texts in data["keys"].items():
        assert key in KEY_LABELS, key
        for text in texts:
            out.append(Sample(text, key, "normal", "seed:key"))
    for qclass, texts in data["classes"].items():
        assert qclass in QUESTION_CLASSES, qclass
        for text in texts:
            out.append(Sample(text, NONE_KEY, qclass, "seed:class"))
    return out


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", text.lower()).strip()


def build_dataset() -> list[Sample]:
    seeds, fixtures, autopilot = seed_samples(), fixture_samples(), autopilot_samples()
    # Texts some fixture labels as a profile key: a "skip" for the same text elsewhere is page behaviour
    # (prefilled, hidden step, no profile value), not a statement that the question has no key.
    keyed = {_norm(s.text) for s in fixtures if s.key not in (None, NONE_KEY)}
    fixtures = [s for s in fixtures if not (s.key == NONE_KEY and _norm(s.text) in keyed)]
    # Deduplicate by normalised text; hand-written seed labels win over fixture and weak labels.
    seen: dict[str, Sample] = {}
    for s in seeds + fixtures + autopilot:
        norm = _norm(s.text)
        if norm not in seen:
            seen[norm] = s
        elif seen[norm].key is None and s.key is not None:
            seen[norm] = Sample(seen[norm].text, s.key, seen[norm].qclass, seen[norm].source)
    return list(seen.values())
