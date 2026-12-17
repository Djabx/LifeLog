import type { ConnectorApp } from "@app/lib/connectors/registry";
import { FORGE_ICONS, host, type ForgeKind } from "@app/lib/forges";

const KINDS = new Set<string>(["github", "gitlab", "forgejo"]);

const app: ConnectorApp = {
  eventSource: {
    /** A commit names its account (`forge`); the label is the host (or the kind's name on the usual instances) and the login. */
    read(raw, ctx) {
      let s: Record<string, unknown> | null;
      try {
        s = JSON.parse(raw ?? "");
      } catch {
        return null;
      }
      if (!s || typeof s !== "object" || typeof s.forge !== "string")
        return null;
      const kind =
        typeof s.kind === "string" && KINDS.has(s.kind)
          ? (s.kind as ForgeKind)
          : null;
      const label = (k: ForgeKind) => ctx?.kindLabel(k) ?? k;
      const h = typeof s.host === "string" ? s.host : "";
      const where = kind
        ? h ===
          host(
            kind === "github"
              ? "github.com"
              : kind === "gitlab"
                ? "gitlab.com"
                : "",
          )
          ? label(kind)
          : h || label(kind)
        : "";
      const login = typeof s.login === "string" ? s.login : "";
      return {
        key: `forge:${s.forge}`,
        name: [where, login].filter(Boolean).join(" · "),
        icon: kind ? FORGE_ICONS[kind] : "🧑‍💻",
        perSource: true,
      };
    },
  },
};
export default app;
