import { isAutomatedOutreachAllowed } from "@/lib/marketing-consent";
import { phoneToWaDigits } from "@/lib/phone";
import { normalizePropertyId } from "@/lib/property-domain";

export type WabaProviderId = "meta_cloud" | "aisensy" | "interakt" | "wati";

export type WabaStageId =
  | "abandoned_enquiry"
  | "pre_arrival"
  | "post_stay_review"
  | "win_back_90d";

export interface WabaSettings {
  enabled: boolean;
  provider: WabaProviderId;
  senderPhoneNumberId?: string;
  apiBaseUrl?: string;
  templates: Record<WabaStageId, string>;
}

export const WABA_SETTINGS_KEY = "waba_settings";

export const DEFAULT_WABA_SETTINGS: WabaSettings = {
  enabled: false,
  provider: "aisensy",
  senderPhoneNumberId: "",
  apiBaseUrl: "",
  templates: {
    abandoned_enquiry: "",
    pre_arrival: "",
    post_stay_review: "",
    win_back_90d: "",
  },
};

export function sanitizeWabaSettings(raw: unknown): WabaSettings {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
  const provider: WabaProviderId = ["meta_cloud", "aisensy", "interakt", "wati"].includes(obj.provider)
    ? obj.provider
    : "aisensy";
  const tpl = (obj.templates && typeof obj.templates === "object" ? obj.templates : {}) as Record<string, any>;
  return {
    enabled: Boolean(obj.enabled),
    provider,
    senderPhoneNumberId: String(obj.senderPhoneNumberId ?? "").trim().slice(0, 80),
    apiBaseUrl: String(obj.apiBaseUrl ?? "").trim().slice(0, 200),
    templates: {
      abandoned_enquiry: String(tpl.abandoned_enquiry ?? "").trim().slice(0, 120),
      pre_arrival: String(tpl.pre_arrival ?? "").trim().slice(0, 120),
      post_stay_review: String(tpl.post_stay_review ?? "").trim().slice(0, 120),
      win_back_90d: String(tpl.win_back_90d ?? "").trim().slice(0, 120),
    },
  };
}

export interface WabaSendInput {
  propertyId: string;
  stage: WabaStageId;
  recipientPhone: string;
  whatsappMarketingOptIn: boolean | null | undefined;
  templateParams: string[];
  settings: WabaSettings;
  apiKey?: string | null;
  fetchImpl?: typeof fetch;
}

export interface WabaSendResult {
  sent: boolean;
  skipped?: boolean;
  reason?: string;
  provider: WabaProviderId;
  messageId?: string;
}

export function buildWabaRequestPayload(input: {
  provider: WabaProviderId;
  recipientDigits: string;
  templateName: string;
  params: string[];
}): Record<string, unknown> {
  if (input.provider === "meta_cloud") {
    return {
      messaging_product: "whatsapp",
      to: input.recipientDigits,
      type: "template",
      template: {
        name: input.templateName,
        language: { code: "en" },
        components: input.params.length
          ? [{ type: "body", parameters: input.params.map((text) => ({ type: "text", text })) }]
          : [],
      },
    };
  }
  if (input.provider === "interakt") {
    return {
      countryCode: "+91",
      phoneNumber: input.recipientDigits.slice(-10),
      type: "Template",
      template: {
        name: input.templateName,
        languageCode: "en",
        bodyValues: input.params,
      },
    };
  }
  if (input.provider === "wati") {
    return {
      template_name: input.templateName,
      broadcast_name: "heos_lifecycle",
      parameters: input.params.map((value, idx) => ({ name: `${idx + 1}`, value })),
    };
  }
  // AiSensy default
  return {
    campaignName: input.templateName,
    destination: input.recipientDigits,
    userName: input.params[0] ?? "Guest",
    templateParams: input.params,
  };
}

export async function sendWabaTemplateMessage(input: WabaSendInput): Promise<WabaSendResult> {
  const pid = normalizePropertyId(input.propertyId);
  if (!input.settings.enabled) {
    return { sent: false, skipped: true, reason: "waba_disabled", provider: input.settings.provider };
  }
  // Phase 3 strict DPDP / Meta compliance: automated sends require explicit opt-in === true
  if (!isAutomatedOutreachAllowed(input.whatsappMarketingOptIn)) {
    return { sent: false, skipped: true, reason: "missing_explicit_whatsapp_opt_in", provider: input.settings.provider };
  }
  const templateName = input.settings.templates[input.stage]?.trim();
  if (!templateName) {
    return { sent: false, skipped: true, reason: `missing_template_${input.stage}`, provider: input.settings.provider };
  }
  const apiKey = (input.apiKey ?? "").trim();
  if (!apiKey) {
    return { sent: false, skipped: true, reason: "missing_waba_api_key", provider: input.settings.provider };
  }
  const digits = phoneToWaDigits(input.recipientPhone);
  if (!digits) {
    return { sent: false, skipped: true, reason: "invalid_phone", provider: input.settings.provider };
  }

  const payload = buildWabaRequestPayload({
    provider: input.settings.provider,
    recipientDigits: digits,
    templateName,
    params: input.templateParams,
  });

  const endpoint = resolveWabaEndpoint(input.settings, digits, pid);
  const fetchFn = input.fetchImpl ?? fetch;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (input.settings.provider === "meta_cloud" || input.settings.provider === "wati") {
    headers.Authorization = `Bearer ${apiKey}`;
  } else if (input.settings.provider === "interakt") {
    headers.Authorization = `Basic ${apiKey}`;
  } else {
    (payload as Record<string, unknown>).apiKey = apiKey;
  }

  const res = await fetchFn(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.message || json?.error?.message || `WABA provider failed (${res.status})`);
  }

  const messageId = String(
    json?.messages?.[0]?.id ?? json?.id ?? json?.submitted_message_id ?? `waba_${Date.now()}`,
  );
  return {
    sent: true,
    provider: input.settings.provider,
    messageId,
  };
}

function resolveWabaEndpoint(settings: WabaSettings, recipientDigits: string, _propertyId: string): string {
  const custom = (settings.apiBaseUrl ?? "").trim();
  if (custom) return custom;
  if (settings.provider === "meta_cloud") {
    const phoneId = settings.senderPhoneNumberId || "PHONE_NUMBER_ID";
    return `https://graph.facebook.com/v21.0/${phoneId}/messages`;
  }
  if (settings.provider === "interakt") {
    return "https://api.interakt.ai/v1/public/message/";
  }
  if (settings.provider === "wati") {
    return `https://live-server.wati.io/api/v1/sendTemplateMessage?whatsappNumber=${recipientDigits}`;
  }
  return "https://backend.aisensy.com/campaign/t1/api/v2";
}
