"""Tiny SVG helper shared by the ApplyForge diagram generators (same look as e2e.py).

Each generator builds an SVG string with Canvas, writes <name>.svg and renders <name>.png with cairosvg.
Canvas.check() warns about text that is wider than its box and about boxes that overlap, so layout mistakes show up
when the script runs instead of only in the picture.
"""

from __future__ import annotations

import html
import pathlib
import sys

import cairosvg

FONT = "Inter, DejaVu Sans, sans-serif"

# Colour per layer (same palette as end-to-end.png).
SITE = ("#eef6ff", "#3b82f6")
EXT = ("#f0fdf4", "#16a34a")
API = ("#fff7ed", "#ea580c")
AI = ("#faf5ff", "#9333ea")
DATA = ("#f1f5f9", "#475569")
USER = ("#fff7d6", "#d97706")
WRITE = ("#fff1f2", "#dc2626")
EXTERNAL = ("#ffffff", "#64748b")
HEALTH = ("#f0fdfa", "#0f766e")

ARROW = {"flow": "#334155", "write": "#dc2626", "res": "#2563eb", "fail": "#b91c1c", "ok": "#15803d", "user": "#d97706"}


def text_width(text: str, size: float, bold: bool = False) -> float:
    """Rough width of DejaVu Sans text (good enough to catch overflow)."""
    return len(text) * size * (0.60 if bold else 0.56)


class Canvas:
    def __init__(self, width: int, height: int, background: str = "#ffffff"):
        self.w, self.h = width, height
        self.out: list[str] = []
        self.boxes: list[tuple[str, float, float, float, float]] = []
        self.warnings: list[str] = []
        self.out.append(f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">')
        self.out.append("<defs>")
        for name, col in ARROW.items():
            self.out.append(
                f'<marker id="m{name}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto">'
                f'<path d="M0,0 L10,5 L0,10 z" fill="{col}"/></marker>'
            )
        self.out.append("</defs>")
        self.rect(0, 0, width, height, background, background, rx=0)

    # ---------- primitives ----------
    def raw(self, s: str) -> None:
        self.out.append(s)

    def text(self, x, y, s, size=15, weight="normal", fill="#1f2937", anchor="start", extra=""):
        self.out.append(
            f'<text xml:space="preserve" x="{x}" y="{y}" font-family="{FONT}" font-size="{size}" font-weight="{weight}" fill="{fill}" '
            f'text-anchor="{anchor}" {extra}>{html.escape(s)}</text>'
        )

    def rect(self, x, y, w, h, fill, stroke, rx=10, dash=None, sw=2):
        d = f' stroke-dasharray="{dash}"' if dash else ""
        self.out.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}/>')

    def line(self, x1, y1, x2, y2, kind="flow", dash=False, width=2.6, head=True):
        col = ARROW[kind]
        d = ' stroke-dasharray="8 6"' if dash else ""
        m = f' marker-end="url(#m{kind})"' if head else ""
        self.out.append(f'<path d="M{x1},{y1} L{x2},{y2}" stroke="{col}" stroke-width="{width}" fill="none"{m}{d}/>')

    def path(self, d, kind="flow", dash=False, width=2.6, head=True):
        col = ARROW[kind]
        ds = ' stroke-dasharray="8 6"' if dash else ""
        m = f' marker-end="url(#m{kind})"' if head else ""
        self.out.append(f'<path d="{d}" stroke="{col}" stroke-width="{width}" fill="none"{m}{ds}/>')

    def label(self, x, y, s, kind="flow", size=14, anchor="start", bg=True):
        """Arrow label on a white pad so it stays readable over lines."""
        col = ARROW[kind]
        if bg:
            w = len(s) * size * 0.54 + 10
            x0 = x - 5 if anchor == "start" else (x - w / 2 if anchor == "middle" else x - w + 5)
            self.out.append(f'<rect x="{x0}" y="{y - size}" width="{w}" height="{size + 7}" rx="4" fill="#ffffff" opacity="0.92"/>')
        self.text(x, y, s, size, "bold", col, anchor)

    # ---------- composite ----------
    def lane(self, name, y, h, palette, x=30, w=None, label_w=42):
        fill, stroke = palette
        w = w or (self.w - 60)
        self.rect(x, y, w, h, fill, stroke, 14)
        self.out.append(f'<rect x="{x}" y="{y}" width="{label_w}" height="{h}" rx="12" fill="{stroke}"/>')
        cx = x + label_w / 2 + 6
        self.text(cx, y + h / 2, name, 17, "bold", "#ffffff", "middle", f'transform="rotate(-90 {cx} {y + h / 2})"')

    def box(self, x, y, w, h, title, lines=(), palette=EXT, n=None, dash=None, title_size=17, line_size=14, name=None, sw=2):
        fill, stroke = palette
        self.rect(x, y, w, h, fill if palette in (WRITE, USER) else "#ffffff", stroke, 10, dash, 3 if palette == WRITE else sw)
        tx = x + 14
        if n is not None:
            self.out.append(f'<circle cx="{x + 22}" cy="{y + 24}" r="16" fill="{stroke}"/>')
            self.text(x + 22, y + 30, str(n), 15, "bold", "#ffffff", "middle")
            tx = x + 46
        self.text(tx, y + 30, title, title_size, "bold", "#991b1b" if palette == WRITE else "#111827")
        self._fit(title, title_size, True, x + w - tx - 8, title)
        for i, ln in enumerate(lines):
            self.text(x + 14, y + 56 + i * (line_size + 7), ln, line_size, fill="#374151")
            self._fit(ln, line_size, False, w - 22, title)
        need = 56 + (len(lines) - 1) * (line_size + 7) + 10 if lines else 40
        if need > h:
            self.warnings.append(f"box '{title}': text needs {need}px height, has {h}")
        self.boxes.append((name or title, x, y, w, h))
        return (x, y, w, h)

    def _fit(self, s, size, bold, avail, owner):
        if text_width(s, size, bold) > avail:
            self.warnings.append(f"'{owner}': text too wide ({text_width(s, size, bold):.0f} > {avail:.0f}): {s[:50]}")

    def check(self) -> None:
        b = self.boxes
        for i in range(len(b)):
            for j in range(i + 1, len(b)):
                n1, x1, y1, w1, h1 = b[i]
                n2, x2, y2, w2, h2 = b[j]
                if x1 < x2 + w2 and x2 < x1 + w1 and y1 < y2 + h2 and y2 < y1 + h1:
                    self.warnings.append(f"overlap: '{n1}' and '{n2}'")
        for w in self.warnings:
            print("WARN", w, file=sys.stderr)

    def save(self, outdir: pathlib.Path, name: str, png_width: int) -> None:
        self.check()
        svg = "\n".join([*self.out, "</svg>"])
        (outdir / f"{name}.svg").write_text(svg)
        cairosvg.svg2png(bytestring=svg.encode(), write_to=str(outdir / f"{name}.png"), output_width=png_width)
        print(f"wrote {outdir / name}.svg/.png ({png_width}px wide), {len(self.warnings)} warning(s)")


def outdir_from_argv() -> pathlib.Path:
    """docs/diagrams by default; pass another folder as the first argument."""
    if len(sys.argv) > 1:
        return pathlib.Path(sys.argv[1])
    return pathlib.Path(__file__).resolve().parent.parent
