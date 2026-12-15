import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const authLayoutPath = resolve(__dirname, "../src/routes/_authenticated.tsx");
const source = readFileSync(authLayoutPath, "utf8");

describe("authenticated layout redirect loop guard", () => {
  it("does not use TanStack <Navigate> inside _authenticated.tsx", () => {
    expect(source).not.toMatch(/\bNavigate\b/);
  });

  it("isolates useLocation inside KitchenRouteGuard, not AuthenticatedLayout", () => {
    const authLayoutBody = source.slice(source.indexOf("function AuthenticatedLayout()"));
    expect(authLayoutBody).not.toContain("useLocation(");
    expect(source).toMatch(/function KitchenRouteGuard[\s\S]*?useLocation\(\)/);
  });

  it("guards redirects with a once-per-target ref inside useEffect", () => {
    expect(source).toMatch(/function RedirectOnce[\s\S]*?useRef<string \| null>\(null\)/);
    expect(source).toMatch(/firedRef\.current === to/);
    expect(source).toContain('return <RedirectOnce to="/login" replace />');
    expect(source).toContain('return <RedirectOnce to="/kitchen" replace />');
  });
});
