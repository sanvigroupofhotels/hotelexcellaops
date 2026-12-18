import { describe, expect, it, vi } from "vitest";
import { assertCopilotAuditAdmin } from "@/lib/copilot-audit-access";

describe("Copilot audit access", () => {
  it("rejects non-administrators regardless of claimed email", async () => {
    const client = { rpc: vi.fn().mockResolvedValue({ data: false, error: null }), email: "shobhan.india@gmail.com" };
    await expect(assertCopilotAuditAdmin(client as any)).rejects.toThrow("Forbidden");
  });
  it("allows protected administrators and owners", async () => {
    const client = { rpc: vi.fn().mockResolvedValue({ data: true, error: null }) };
    await expect(assertCopilotAuditAdmin(client as any)).resolves.toBeUndefined();
    expect(client.rpc).toHaveBeenCalledWith("is_admin");
  });
  it("fails closed if role verification fails", async () => {
    const client = { rpc: vi.fn().mockResolvedValue({ data: true, error: new Error("Unavailable") }) };
    await expect(assertCopilotAuditAdmin(client as any)).rejects.toThrow("Forbidden");
  });
});