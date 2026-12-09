import { describe, expect, it } from "vitest";
import { parseChartSpec, parseDiff, parsePr } from "@/components/MessagePreviews";
import { cleanShortRole, defaultPlushShape, roleBadge } from "@/lib/perso-look";

describe("perso look", () => {
  it("picks the badge: short role, short title, chief, cut title", () => {
    expect(roleBadge("Builder", "A long description of the bot", null)).toBe("Builder");
    expect(roleBadge("", "Signals", "Chief of Staff")).toBe("Signals");
    expect(roleBadge("", "General assistant for everything", "Chief of Staff")).toBe("Chief of Staff");
    expect(roleBadge("", "General assistant for everything", null)).toMatch(/…$/);
    expect(roleBadge("", undefined, null)).toBe("");
  });
  it("cleans roles and gives a stable shape", () => {
    expect(cleanShortRole("  Team   lead  ")).toBe("Team lead");
    expect(cleanShortRole("x".repeat(40))).toHaveLength(18);
    expect(defaultPlushShape("abc")).toBe(defaultPlushShape("abc"));
  });
});

describe("message previews", () => {
  it("reads a chart spec and refuses a broken one", () => {
    const spec = parseChartSpec('{"type":"line","labels":["a","b"],"series":[{"name":"x","data":[1,"2"]}]}');
    expect(spec?.type).toBe("line");
    expect(spec?.series[0]?.data).toEqual([1, 2]);
    expect(parseChartSpec('{"type":"bar","labels":["a"')).toBeNull();
    expect(parseChartSpec('{"type":"bar"}')).toBeNull();
    expect(parseChartSpec('{"data":[3,4]}')?.labels).toEqual(["1", "2"]);
  });
  it("counts a diff", () => {
    const diff = parseDiff("--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n");
    expect(diff.files).toEqual(["x.ts"]);
    expect([diff.added, diff.removed]).toEqual([1, 1]);
    expect(diff.lines.find((line) => line.kind === "add")?.newNo).toBe(2);
  });
  it("reads a PR and drops an unsafe link", () => {
    expect(parsePr('{"title":"Fix","number":"12","state":"MERGED","url":"https://github.com/a/b/pull/12"}')).toMatchObject({ number: 12, state: "merged" });
    expect(parsePr('{"title":"Fix","url":"javascript:alert(1)"}')?.url).toBeUndefined();
    expect(parsePr('{"number":1}')).toBeNull();
  });
});

describe("perso quota card", () => {
  it("keeps only signed-in paid plans that gave a reading", async () => {
    const { shownPlans } = await import("@/components/SidebarQuotaCard");
    const w = (used: number | null) => ({ available: used !== null, usedPercent: used, resetsAt: null });
    const row = (id: string, plan: string | null, ok: boolean, five: number | null, week: number | null) =>
      ({ id, name: id, driver: id, plan, ok, error: ok ? null : "Sign in again", fiveHour: w(five), weekly: w(week) });
    const kept = shownPlans([
      row("claude", "Max 5x", true, null, 54),
      row("codex", "free", true, null, null),
      row("grok", null, false, null, null),
      row("gemini", "Pro", true, 18, 41),
      row("cursor", "Pro", true, null, null),
    ]).map((p) => p.id);
    expect(kept).toEqual(["claude", "gemini"]);
  });
});

describe("perso model-only limit label", () => {
  it("names the model family instead of the whole provider when only one model hit its weekly limit", async () => {
    const { limitedAiLabel } = await import("@/lib/failed-reply");
    expect(limitedAiLabel("This Claude account has reached its weekly Fable limit, which resets Sun 1:00 AM. Until then, choose another model for this bot.", "Claude"))
      .toEqual({ label: "Claude Fable", modelOnly: true });
    expect(limitedAiLabel("This Claude account has reached its weekly limit, which resets Sun 1:00 AM. Until then, switch this bot to another AI or Claude account.", "Claude"))
      .toEqual({ label: "Claude", modelOnly: false });
    expect(limitedAiLabel("This Claude account has reached its usage limit. Until then, choose another model for this bot.", "Claude", "Claude Fable 5.2"))
      .toEqual({ label: "Claude Fable 5.2", modelOnly: true });
  });
});
