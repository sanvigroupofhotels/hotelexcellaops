import { createFileRoute } from "@tanstack/react-router";
import {
  fetchPublicFoodMenuServer,
  isWebsiteBridgeAuthorized,
  WEBSITE_BRIDGE_CORS_HEADERS,
} from "@/lib/food-ordering-server";
import { DEFAULT_PROPERTY_ID } from "@/lib/property-domain";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...WEBSITE_BRIDGE_CORS_HEADERS },
  });
}

async function handleMenu(request: Request) {
  if (!isWebsiteBridgeAuthorized(request)) {
    return json({ ok: false, error: "Unauthorized" }, 401);
  }
  try {
    const url = new URL(request.url);
    const propertyId = url.searchParams.get("property")?.trim() || DEFAULT_PROPERTY_ID;
    const data = await fetchPublicFoodMenuServer(propertyId);
    return json({ ok: true, ...data }, 200);
  } catch (err: any) {
    return json({ ok: false, error: err?.message || "Could not load menu" }, 400);
  }
}

export const Route = createFileRoute("/api/public/food-menu")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: WEBSITE_BRIDGE_CORS_HEADERS }),
      GET: async ({ request }) => handleMenu(request),
      POST: async ({ request }) => handleMenu(request),
    },
  },
});
