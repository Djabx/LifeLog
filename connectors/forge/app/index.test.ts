import { describe, expect, it } from "vitest";
import app from "./index";

const read = (raw: string | null) =>
  app.eventSource!.read(raw, { kindLabel: (k) => k.toUpperCase() });

describe("forge eventSource", () => {
  it("names the account by its host and login", () => {
    expect(
      read(
        JSON.stringify({
          forge: "a",
          kind: "forgejo",
          host: "git.example",
          login: "me",
        }),
      ),
    ).toEqual({
      key: "forge:a",
      name: "git.example · me",
      icon: "🍵",
      perSource: true,
    });
  });
  it("is not for entries of other connectors or unreadable sources", () => {
    expect(read(null)).toBeNull();
    expect(read("nope")).toBeNull();
    expect(read(JSON.stringify({ cal: "x" }))).toBeNull();
  });
});
