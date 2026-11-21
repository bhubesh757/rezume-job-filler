import { describe, expect, it } from "vitest";
import { friendlyConnectionError, isStaleBuild } from "./connection";

describe("connection helpers", () => {
  it("rewrites Chrome's lost-connection errors into an actionable instruction", () => {
    for (const raw of [
      "Could not establish connection. Receiving end does not exist.",
      "Extension context invalidated.",
      "The message port closed before a response was received.",
    ]) {
      const text = friendlyConnectionError(new Error(raw));
      expect(text).toMatch(/Reload extension/);
      expect(text).not.toMatch(/Receiving end/);
    }
  });

  it("keeps the extension's own messages as they are", () => {
    expect(friendlyConnectionError(new Error("The page did not respond. Refresh it and scan again."))).toBe("The page did not respond. Refresh it and scan again.");
    expect(friendlyConnectionError(undefined)).toBe("The page could not be reached.");
  });

  it("flags a background from another build, or one that does not report a build", () => {
    expect(isStaleBuild("0.7.1-abc", "0.7.1-abc")).toBe(false);
    expect(isStaleBuild("0.7.0-old", "0.7.1-abc")).toBe(true);
    expect(isStaleBuild(undefined, "0.7.1-abc")).toBe(true);
    expect(isStaleBuild(undefined, "dev")).toBe(false);
  });
});
