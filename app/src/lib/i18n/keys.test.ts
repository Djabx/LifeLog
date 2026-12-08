import { describe, expect, it } from "vitest";
import { fmtKey, i18n, tOr } from "./index.svelte";

describe("fmtKey", () => {
  it("formats a day key and a month key without shifting with the time zone", () => {
    i18n.lang = "en";
    expect(fmtKey("2026-11-30", { day: "numeric", month: "short" })).toBe(
      "30 Nov",
    );
    expect(fmtKey("2026-11", { month: "long", year: "numeric" })).toBe(
      "November 2026",
    );
  });
});

describe("tOr", () => {
  it("falls back when the key does not exist", () => {
    i18n.lang = "en";
    expect(tOr("no.such.key", "fallback")).toBe("fallback");
    expect(tOr("stats.cal.planned", "x")).not.toBe("x");
  });
});
