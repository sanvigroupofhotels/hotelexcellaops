import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildCopilotGatewayMessages,
  buildCopilotSystemPrompt,
  sanitizeCopilotTurns,
} from "@/lib/copilot.functions";
import { sanitizeCopilotMessage } from "@/hooks/use-copilot-chat";

describe("Multimodal Copilot & Auto-Sizing Input", () => {
  it("sanitizes turns carrying base64 image data URLs and rejects invalid image schemes", () => {
    const sampleImage = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/";
    const turns = sanitizeCopilotTurns([
      { role: "user", text: "", image: sampleImage },
      { role: "assistant", text: "Extracted guest details.", image: "https://evil.example.com/a.png" },
      { role: "user", text: "x".repeat(5000), image: "   data:image/png;base64,iVBORw0K   " },
    ]);

    expect(turns).toEqual([
      { role: "user", text: "", image: sampleImage },
      { role: "assistant", text: "Extracted guest details.", image: null },
      { role: "user", text: "x".repeat(4000), image: "data:image/png;base64,iVBORw0K" },
    ]);
  });

  it("formats multimodal gateway messages with default extraction instructions when text is empty", () => {
    const sampleImage = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/";
    const messages = buildCopilotGatewayMessages("SYSTEM", [
      { role: "user", text: "", image: sampleImage },
      { role: "assistant", text: "Done." },
      { role: "user", text: "Apply 500 discount", image: sampleImage },
    ]);

    expect(messages[0]).toEqual({ role: "system", content: "SYSTEM" });
    expect(messages[1]).toEqual({
      role: "user",
      content: [
        {
          type: "text",
          text: "Please analyze this image and extract all relevant booking, guest, GST, or payment information to take the appropriate action.",
        },
        {
          type: "image_url",
          image_url: { url: sampleImage },
        },
      ],
    });
    expect(messages[2]).toEqual({ role: "assistant", content: "Done." });
    expect(messages[3]).toEqual({
      role: "user",
      content: [
        { type: "text", text: "Apply 500 discount" },
        { type: "image_url", image_url: { url: sampleImage } },
      ],
    });
  });

  it("includes Vision & OCR instructions in buildCopilotSystemPrompt for inquiries, GST cards, and UPI screenshots", () => {
    const prompt = buildCopilotSystemPrompt({
      today: "2026-12-10",
      draft: null,
      active: null,
      property_id: "hotel-excella",
      property_name: "Hotel Excella",
      booking_prefix: "HEXB-",
      room_categories: ["Oak Room", "Mapple Room"],
    });

    expect(prompt).toContain("Vision & Image Inputs");
    expect(prompt).toContain("15-character GSTIN");
    expect(prompt).toContain("UPI / Bank Payment Screenshots");
    expect(prompt).toContain("UTR");
    expect(prompt).toContain('mode: "UPI"');
  });

  it("preserves safe base64 images when hydrating Copilot chat messages from session storage", () => {
    const hydrated = sanitizeCopilotMessage({
      id: "m1",
      role: "user",
      text: "Attached photo",
      image: "data:image/jpeg;base64,/9j/4AAQ",
      at: 1700000000000,
    });
    expect(hydrated?.image).toBe("data:image/jpeg;base64,/9j/4AAQ");

    const stripped = sanitizeCopilotMessage({
      id: "m2",
      role: "user",
      text: "Test",
      image: "javascript:alert(1)",
      at: 1700000000000,
    });
    expect(stripped?.image).toBeUndefined();
  });

  it("wires auto-sizing textarea, + file upload, clipboard paste, thumbnail preview, and bubble rendering in copilot-drawer.tsx", () => {
    const drawerSrc = readFileSync(
      resolve(process.cwd(), "src/components/copilot/copilot-drawer.tsx"),
      "utf8",
    );
    expect(drawerSrc).toContain('aria-label="Attach photo or document"');
    expect(drawerSrc).toContain('aria-label="Remove photo"');
    expect(drawerSrc).toContain('accept="image/*"');
    expect(drawerSrc).toContain("handlePaste");
    expect(drawerSrc).toContain("min-h-[44px] max-h-[180px]");
    expect(drawerSrc).toContain("(pointer: coarse)");
    expect(drawerSrc).toContain("m.image &&");
  });
});
