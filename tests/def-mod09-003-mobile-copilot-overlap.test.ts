import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

describe("DEF-MOD09-003: Mobile Copilot launcher does not overlap Voice AI KPI cards", () => {
  it("reserves bottom scroll clearance on /operations/voice-ai and positions launcher on right-4 on mobile Voice AI", () => {
    const voiceAiSrc = fs.readFileSync(
      path.join(root, "src/routes/_authenticated/operations.voice-ai.tsx"),
      "utf8",
    );
    expect(voiceAiSrc).toContain("pb-24 md:p-6 md:pb-8");

    const copilotSrc = fs.readFileSync(
      path.join(root, "src/components/copilot/copilot-drawer.tsx"),
      "utf8",
    );
    expect(copilotSrc).toContain('startsWith("/operations/voice-ai")');
    expect(copilotSrc).toContain("right-4 md:right-auto md:left-[17rem]");
  });
});
