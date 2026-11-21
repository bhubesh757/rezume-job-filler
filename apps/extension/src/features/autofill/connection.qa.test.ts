// Connection helpers (acceptance area 4): raw Chrome messaging errors and stale-build detection.
import { describe, expect, it } from "vitest";
import { friendlyConnectionError, isStaleBuild, PANEL_BUILD } from "./connection.ts";

const ACTIONABLE = /Reload extension/;

describe("friendlyConnectionError: lost-connection messages become an instruction", () => {
  it.each([
    ["Could not establish connection. Receiving end does not exist."],
    ["RECEIVING END DOES NOT EXIST"],
    ["Extension context invalidated."],
    ["The message port closed before a response was received."],
    ["could not establish connection"],
  ])("%j", (raw) => {
    const text = friendlyConnectionError(new Error(raw));
    expect(text).toMatch(ACTIONABLE);
    expect(text).toMatch(/refresh the job page/);
  });

  it("accepts a bare string as well as an Error", () => {
    expect(friendlyConnectionError("Extension context invalidated.")).toMatch(ACTIONABLE);
  });

  it("never shows the raw Chrome wording to the user", () => {
    expect(friendlyConnectionError(new Error("Receiving end does not exist"))).not.toMatch(/Receiving end/);
  });
});

describe("friendlyConnectionError: other messages are kept as they are", () => {
  it.each([
    ["The page did not respond. Refresh it and scan again."],
    ["Timeout after 8000 ms"],
    ["Network request failed"],
    ["Permission denied for this site"],
  ])("%j is shown unchanged", (raw) => {
    expect(friendlyConnectionError(new Error(raw))).toBe(raw);
  });

  it.each([
    [undefined],
    [null],
    [42],
    [{ message: "not an Error instance" }],
    [new Error("")],
  ])("%j gives the generic message", (value) => {
    expect(friendlyConnectionError(value)).toBe("The page could not be reached.");
  });
});

describe("isStaleBuild: the panel and the background must be the same build", () => {
  it.each([
    ["0.8.0-abc", "0.8.0-abc", false],
    ["0.8.0-abc", "0.8.0-xyz", true],
    ["0.7.0-old", "0.8.0-abc", true],
    [undefined, "0.8.0-abc", true],
    [null, "0.8.0-abc", true],
    [42, "0.8.0-abc", true],
    ["", "0.8.0-abc", true],
  ])("background %j vs panel %j is stale: %s", (background, panel, stale) => {
    expect(isStaleBuild(background, panel)).toBe(stale);
  });

  it.each([
    [undefined],
    ["0.8.0-abc"],
    ["anything"],
  ])("a dev panel (no build id) is never stale, background %j", (background) => {
    expect(isStaleBuild(background, "dev")).toBe(false);
  });

  it("compares against the bundled build id by default", () => {
    expect(isStaleBuild(PANEL_BUILD)).toBe(false);
    expect(isStaleBuild(`${PANEL_BUILD}-older`)).toBe(true);
  });
});
