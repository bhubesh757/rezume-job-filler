// Résumé file encoding (acceptance area 1): bytes round-trip exactly, MIME inference, and safe file names.
import { describe, expect, it } from "vitest";
import { decodeFile, encodeBlob, encodeFile, safeFileName } from "./files.ts";

const SAFE = /^[A-Za-z0-9._-]+$/;

describe("safeFileName: output is always safe to upload", () => {
  it.each([
    ["Riley Quinn – Résumé (final).pdf", "pdf", "Riley_Quinn_Resume_final.pdf"],
    ["Zoë Ångström CV.docx", "docx", "Zoe_Angstrom_CV.docx"],
    ["a   b    c.pdf", "pdf", "a_b_c.pdf"],
    ["Report.PDF", "pdf", "Report.pdf"],
    ["CV.docx", ".DOCX", "CV.docx"],
    ["a:b*c?.pdf", "pdf", "a_b_c.pdf"],
    ["notes", "", "notes"],
    ["", "pdf", "resume.pdf"],
    ["!!!", "pdf", "resume.pdf"],
    ["...", "pdf", "resume.pdf"],
  ])("%j with extension %j becomes %j", (name, ext, expected) => {
    expect(safeFileName(name, ext)).toBe(expected);
  });

  it.each([
    ["../../etc/passwd", "txt"],
    ["C:\\Users\\riley\\resume.pdf", "pdf"],
    ["name with\nnewline\tand tab.pdf", "pdf"],
    ["emoji 🙂 resume.pdf", "pdf"],
    ["con.pdf", "pdf"],
    ["-leading-dashes.pdf", "pdf"],
    ["trailing dots....pdf", "pdf"],
    ["quotes\"and'apostrophes.docx", "docx"],
  ])("%j is cleaned to a name with only letters, digits, dot, dash and underscore", (name, ext) => {
    const out = safeFileName(name, ext);
    expect(out).toMatch(SAFE);
    expect(out).not.toMatch(/\.\./);
    expect(out.startsWith(".") || out.startsWith("-") || out.startsWith("_")).toBe(false);
    expect(out.endsWith(`.${ext}`)).toBe(true);
  });

  it("does not add a second extension when the name already carries it", () => {
    expect(safeFileName("resume.pdf", "pdf")).toBe("resume.pdf");
    expect(safeFileName("RESUME.pdf", "PDF")).toBe("RESUME.pdf");
  });

  it("truncates a very long base name to 80 characters before the extension", () => {
    const out = safeFileName(`${"Riley_Quinn_Platform_Engineer_".repeat(10)}.pdf`, "pdf");
    expect(out.endsWith(".pdf")).toBe(true);
    expect(out.slice(0, -4).length).toBeLessThanOrEqual(80);
  });

  it("the same input always gives the same output", () => {
    expect(safeFileName("Riley Quinn – CV.pdf", "pdf")).toBe(safeFileName("Riley Quinn – CV.pdf", "pdf"));
  });
});

describe("encodeBlob / encodeFile / decodeFile: bytes are kept exactly", () => {
  it("a PDF blob keeps its name, mime type, size and bytes", async () => {
    const bytes = new TextEncoder().encode("%PDF-1.4 synthetic Riley Quinn resume\n%%EOF\n");
    const stored = await encodeBlob(new Blob([bytes]), "Riley_Quinn.pdf");
    expect(stored).toMatchObject({ fileName: "Riley_Quinn.pdf", mimeType: "application/pdf", size: bytes.length });
    expect(Buffer.from(stored.dataBase64, "base64")).toEqual(Buffer.from(bytes));
  });

  it("no data: prefix is stored, only raw base64", async () => {
    const stored = await encodeBlob(new Blob(["hello"], { type: "text/plain" }), "hello.txt");
    expect(stored.dataBase64.startsWith("data:")).toBe(false);
    expect(stored.dataBase64).toBe(btoa("hello"));
  });

  it.each([
    ["notes.txt", undefined, "text/plain"],
    ["cv.docx", undefined, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["cv.PDF", undefined, "application/pdf"],
    ["data.bin", undefined, "application/octet-stream"],
    ["plain", undefined, "application/octet-stream"],
    ["cv.pdf", "text/markdown", "text/markdown"],
  ])("%j with declared type %j is stored as %j", async (fileName, declared, expected) => {
    const stored = await encodeBlob(new Blob(["x"], declared ? { type: declared } : {}), fileName, declared);
    expect(stored.mimeType).toBe(expected);
  });

  it("a blob with its own type and no declared type keeps that type", async () => {
    const stored = await encodeBlob(new Blob(["x"], { type: "text/plain" }), "unknown-name");
    expect(stored.mimeType).toBe("text/plain");
  });

  it("encodeFile uses the file's own name and type", async () => {
    const file = new File(["%PDF synthetic"], "Riley_Quinn.pdf", { type: "application/pdf" });
    expect(await encodeFile(file)).toMatchObject({ fileName: "Riley_Quinn.pdf", mimeType: "application/pdf", size: file.size });
  });

  it("a file larger than one encoding chunk round-trips byte-for-byte", async () => {
    const bytes = new Uint8Array(70000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) % 256;
    const stored = await encodeBlob(new Blob([bytes]), "big.pdf", "application/pdf");
    const back = new Uint8Array(await decodeFile(stored).arrayBuffer());
    expect(back.length).toBe(bytes.length);
    expect(back.every((b, i) => b === bytes[i])).toBe(true);
  });

  it("an empty file round-trips to an empty file", async () => {
    const stored = await encodeBlob(new Blob([]), "empty.txt", "text/plain");
    expect(stored).toMatchObject({ size: 0, dataBase64: "" });
    expect(decodeFile(stored).size).toBe(0);
  });

  it("decodeFile gives a File with the stored name and type", async () => {
    const stored = { fileName: "Riley_Quinn.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 3, dataBase64: btoa("abc") };
    const f = decodeFile(stored);
    expect(f).toBeInstanceOf(File);
    expect(f.name).toBe("Riley_Quinn.docx");
    expect(f.type).toBe(stored.mimeType);
    expect(await f.text()).toBe("abc");
  });

  it("decoding does not change the stored record", async () => {
    const stored = { fileName: "a.txt", mimeType: "text/plain", size: 1, dataBase64: btoa("a") };
    decodeFile(stored);
    expect(stored).toEqual({ fileName: "a.txt", mimeType: "text/plain", size: 1, dataBase64: btoa("a") });
  });
});
