import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const supabaseForUserMock = vi.fn();

vi.mock("@/lib/mcp/supabase", () => ({
  supabaseForUser: (...args: any[]) => supabaseForUserMock(...args),
}));

import mcpDef from "@/lib/mcp/index";
import mulesoftDef from "@/lib/mcp/mulesoft";
import { Route as McpRoute } from "@/routes/mcp";
import { Route as MulesoftRoute } from "@/routes/mcp_.mulesoft";

const projectRef = import.meta.env.VITE_SUPABASE_PROJECT_ID ?? "project-ref-unset";
const issuer = `https://${projectRef}.supabase.co/auth/v1`;
const jwksUrl = `${issuer}/.well-known/jwks.json`;
const oidcUrl = `${issuer}/.well-known/openid-configuration`;

let privateKey: CryptoKey;
let publicJwk: Record<string, unknown>;
const originalFetch = globalThis.fetch;

async function mintJwt(claims: Record<string, unknown> = {}) {
  return new SignJWT({
    sub: "qa-mcp-user-1",
    aud: "authenticated",
    client_id: "qa-mcp-client",
    ...claims,
  })
    .setProtectedHeader({ alg: "ES256", kid: "qa-kid-1", typ: "JWT" })
    .setIssuer(issuer)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
}

function mcpCallRequest(url: string, token?: string) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_bookings", arguments: { limit: 5 } },
    }),
  });
}

async function parseMcpResponseBody(res: Response) {
  const text = await res.text();
  if (res.headers.get("content-type")?.includes("text/event-stream")) {
    const dataLine = text
      .split(/\r?\n/)
      .find((l) => l.startsWith("data: "));
    return dataLine ? JSON.parse(dataLine.slice(6)) : null;
  }
  return text ? JSON.parse(text) : null;
}

describe("MCP HTTP endpoint authorization (/mcp and /mcp/mulesoft)", () => {
  beforeAll(async () => {
    const kp = await generateKeyPair("ES256");
    privateKey = kp.privateKey;
    const jwk = await exportJWK(kp.publicKey);
    publicJwk = { ...jwk, kid: "qa-kid-1", use: "sig", alg: "ES256" };
  });

  afterEach(() => {
    vi.clearAllMocks();
    globalThis.fetch = originalFetch;
  });

  function installJwksFetchMock() {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === oidcUrl) {
        return new Response(
          JSON.stringify({ issuer, jwks_uri: jwksUrl }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === jwksUrl) {
        return new Response(
          JSON.stringify({ keys: [publicJwk] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch in MCP auth test: ${url}`);
    }) as typeof fetch;
  }

  for (const [label, routeObj, pathUrl] of [
    ["/mcp", McpRoute, "https://example.test/mcp"],
    ["/mcp/mulesoft", MulesoftRoute, "https://example.test/mcp/mulesoft"],
  ] as const) {
    it(`${label}: rejects unauthenticated and invalid-token HTTP requests with 401`, async () => {
      installJwksFetchMock();
      const handler = (routeObj.options as any).server.handlers.ANY;

      const unauthRes = await handler({ request: mcpCallRequest(pathUrl) });
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get("www-authenticate")).toContain("Bearer");

      const badTokenRes = await handler({ request: mcpCallRequest(pathUrl, "invalid.jwt.token") });
      expect(badTokenRes.status).toBe(401);
    });

    it(`${label}: allows authorized caller (bookings.view) and denies unauthorized caller via my_permissions()`, async () => {
      expect(mcpDef.tools.length).toBeGreaterThan(0);
      expect(mulesoftDef.tools.length).toBeGreaterThan(0);

      installJwksFetchMock();
      const handler = (routeObj.options as any).server.handlers.ANY;
      const token = await mintJwt();

      // 1. Authorized caller
      const chain = {
        select: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue({
          data: [{ id: "b-1", booking_reference: "HEXB-1", guest_name: "QA Guest", status: "Confirmed" }],
          error: null,
        }),
      };
      supabaseForUserMock.mockReturnValueOnce({
        rpc: vi.fn().mockResolvedValue({ data: ["bookings.view"], error: null }),
        from: vi.fn().mockReturnValue(chain),
      });

      const okRes = await handler({ request: mcpCallRequest(pathUrl, token) });
      expect(okRes.status).toBe(200);
      const okBody = await parseMcpResponseBody(okRes);
      expect(okBody?.result?.isError).not.toBe(true);
      expect(okBody?.result?.structuredContent?.count).toBe(1);
      expect(okBody?.result?.structuredContent?.rows?.[0]?.booking_reference).toBe("HEXB-1");

      // 2. Permission-denied caller (valid JWT, lacks bookings permissions)
      supabaseForUserMock.mockReturnValueOnce({
        rpc: vi.fn().mockResolvedValue({ data: ["housekeeping.view"], error: null }),
        from: vi.fn(),
      });

      const deniedRes = await handler({ request: mcpCallRequest(pathUrl, token) });
      expect(deniedRes.status).toBe(200);
      const deniedBody = await parseMcpResponseBody(deniedRes);
      expect(deniedBody?.result?.isError).toBe(true);
      expect(deniedBody?.result?.content?.[0]?.text).toContain("Your HEOS role does not allow this");
    });
  }
});
