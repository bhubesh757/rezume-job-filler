// Minimal Gemini JSON call shared by the autofill AI routes. The key stays server-side, in a header (never the URL).
// Nothing here logs prompts, page text or profile content.
import { DEFAULT_GEMINI_MODEL } from "../tailoring/providers/gemini.js";

export const aiProvider = () => (process.env.AI_PROVIDER ?? "mock").toLowerCase();

export async function callGeminiJson(options: { system: string; user: string; schema: object; timeoutMs: number; temperature: number }): Promise<unknown> {
  const apiKey = process.env.GEMINI_API_KEY ?? "";
  if (!apiKey) throw new Error("Gemini is selected but GEMINI_API_KEY is not configured on the API server.");
  const model = encodeURIComponent((process.env.AI_MODEL?.trim() || DEFAULT_GEMINI_MODEL).replace(/^models\//, ""));
  let response: Response;
  try {
    response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "content-type": "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: options.system }] },
        contents: [{ role: "user", parts: [{ text: options.user }] }],
        generationConfig: { temperature: options.temperature, responseMimeType: "application/json", responseSchema: options.schema },
      }),
    });
  } catch {
    throw new Error("The Gemini request could not be completed (network error or timeout).");
  }
  if (!response.ok) {
    const hint = response.status === 429 ? " Rate limit or quota reached; try again later." : "";
    throw new Error(`Gemini request failed with status ${response.status}.${hint}`);
  }
  const payload = await response.json() as { promptFeedback?: { blockReason?: string }; candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  if (payload.promptFeedback?.blockReason) throw new Error("Gemini declined this request.");
  const text = payload.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  try { return JSON.parse(text); } catch { return undefined; }
}
