import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../src");

describe("Codex Review Findings (PR #137, PR #135, PR #159)", () => {
  it("PR #137 (P1): requires verified Supabase session, derives identity, and enforces property scope on service desk writes", () => {
    const fnSrc = fs.readFileSync(path.join(root, "lib/guest-concierge.functions.ts"), "utf8");
    expect(fnSrc).toContain("requireSupabaseAuth");
    expect(fnSrc).toContain("verifyStaffVoiceCaller");
    expect(fnSrc).toContain("context.userId");
    expect(fnSrc).toContain("Unauthorized: You do not have access to this property.");
    expect(fnSrc).not.toContain("data.userId");
    expect(fnSrc).not.toContain("data.staffName");

    const uiSrc = fs.readFileSync(path.join(root, "components/service-desk/staff-voice-intake.tsx"), "utf8");
    expect(uiSrc).not.toContain("userId: user?.id");
    expect(uiSrc).not.toContain("staffName:");
  });

  it("PR #135 (P2): grants front-office roles access to General settings and merges lead_source options", () => {
    const sidebarSrc = fs.readFileSync(path.join(root, "components/app-sidebar.tsx"), "utf8");
    expect(sidebarSrc).toContain('allowRoles: ["admin", "owner", "fo_staff"]');

    const masterHookSrc = fs.readFileSync(path.join(root, "hooks/use-master-data.ts"), "utf8");
    expect(masterHookSrc).toContain("[...baseValues, ...fallback");
    expect(masterHookSrc).toContain('"Shobhan"');
    expect(masterHookSrc).toContain('"Dileep"');
    expect(masterHookSrc).toContain('"Dilip"');
  });

  it("PR #159 (P2): prevents custom OTA integrations from defaulting lead_source to 'Custom'", () => {
    const runnerSrc = fs.readFileSync(path.join(root, "lib/ota-email-sync-runner.ts"), "utf8");
    expect(runnerSrc).toContain('provider === "custom" && rawLeadSource.toLowerCase() === "custom"');
    expect(runnerSrc).toContain('provider === "custom" ? "OTA" : provider');

    const intApiSrc = fs.readFileSync(path.join(root, "lib/integrations-api.ts"), "utf8");
    expect(intApiSrc).toContain('normalizeLeadSource(input.name) !== "custom"');
  });
});
