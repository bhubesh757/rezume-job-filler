// Engine fixture harness: loads the real page engine and exposes `call(message)` to the fixture's own test.
import "../../content.ts";

type Listener = (message: Record<string, unknown>, sender: unknown, respond: (value: unknown) => void) => unknown;
const listeners: Listener[] = (globalThis as any).__rjfListeners;
const call = (message: Record<string, unknown>, ms = 30000) => Promise.race([
  new Promise<any>((resolve) => { for (const l of listeners) l(message, {}, resolve); }),
  new Promise<any>((resolve) => setTimeout(() => resolve({ timeout: true }), ms)),
]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

(window as any).__engineRun = async () => {
  const test = (window as any).__engineTest as (api: { call: typeof call; sleep: typeof sleep }) => Promise<Array<{ name: string; pass: boolean; got?: unknown }>>;
  if (typeof test !== "function") return [{ name: "fixture defines __engineTest", pass: false }];
  try { return await test({ call, sleep }); }
  catch (error) { return [{ name: "test threw", pass: false, got: String(error instanceof Error ? error.stack : error) }]; }
};
