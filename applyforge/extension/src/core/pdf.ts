// A small text-only PDF writer (A4, Helvetica), so a tailored resume can be attached where sites want a PDF.
// Characters outside Latin-1 cannot be drawn by the built-in font and become "?".
const WIDTH = 92;
const PER_PAGE = 52;

const PLAIN: Record<string, string> = { "\u2013": "-", "\u2014": "-", "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2022": "-", "\u2026": "...", "\u20b9": "Rs " };

function latin1(text: string): string {
  return text.replace(/\t/g, "  ").replace(/[\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u20b9]/g, (c) => PLAIN[c]!).replace(/[^\n\x20-\x7e\xa0-\xff]/g, "?");
}

export function wrapLines(text: string, width = WIDTH): string[] {
  return latin1(text.replace(/\r\n?/g, "\n")).split("\n").flatMap((line) => {
    const out: string[] = [];
    let rest = line;
    while (rest.length > width) {
      const cut = rest.lastIndexOf(" ", width);
      const at = cut > 0 ? cut : width;
      out.push(rest.slice(0, at));
      rest = rest.slice(at).replace(/^ /, "");
    }
    out.push(rest);
    return out;
  });
}

/** The PDF as a string of bytes (one char per byte). */
export function textToPdf(text: string): string {
  const lines = wrapLines(text);
  const pages = Array.from({ length: Math.max(1, Math.ceil(lines.length / PER_PAGE)) }, (_, i) => lines.slice(i * PER_PAGE, (i + 1) * PER_PAGE));
  const escape = (s: string) => s.replace(/[\\()]/g, "\\$&");
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"];
  const kids: string[] = [];
  for (const page of pages) {
    const stream = `BT /F1 10.5 Tf 14 TL 50 800 Td\n${page.map((l) => `(${escape(l)}) Tj T*`).join("\n")}\nET`;
    const id = objects.length + 1;
    kids.push(`${id} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${id + 1} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  return `${out}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
}
