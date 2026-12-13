import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { Webhook } from "npm:svix";
import { createClient } from "jsr:@supabase/supabase-js@2.117.1";
import { resendWebhookErrorResponse, resendWebhookEventResponse } from "../_shared/resend-webhook-error-status.js";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, svix-id, svix-timestamp, svix-signature",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers });
  try {
    const secret = Deno.env.get("RESEND_WEBHOOK_SIGNING_SECRET") ?? "";
    if (!secret) return new Response(JSON.stringify({error:"Webhook non configurato."}), {status:503,headers});
    const raw = await req.text();
    const id = req.headers.get("svix-id");
    const timestamp = req.headers.get("svix-timestamp");
    const signature = req.headers.get("svix-signature");
    if (!id || !timestamp || !signature) return new Response(JSON.stringify({error:"Firma webhook mancante."}), {status:401,headers});

    // Verify the exact raw bytes first, then parse those same bytes as JSON.
    try {
      new Webhook(secret).verify(raw, {"svix-id":id,"svix-timestamp":timestamp,"svix-signature":signature});
    } catch (error) {
      console.error("Resend webhook signature verification failed", error);
      return resendWebhookErrorResponse("signature", error, headers);
    }
    let parsed: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(raw);
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        return resendWebhookErrorResponse("payload", new Error("Invalid webhook payload shape"), headers);
      }
      parsed = value as Record<string, unknown>;
    } catch (error) {
      console.error("Resend webhook payload JSON invalid", error);
      return resendWebhookErrorResponse("payload", error, headers);
    }
    const data = parsed.data && typeof parsed.data === "object"
      ? parsed.data as Record<string, unknown>
      : {};
    const type = typeof parsed.type === "string" ? parsed.type : "";
    const messageId = String(data.email_id ?? data.id ?? data.message_id ?? "");
    const rawTo = data.to;
    const recipient = Array.isArray(rawTo) ? String(rawTo[0] ?? "") : String(rawTo ?? "");
    const eventAt = String(data.created_at ?? parsed.created_at ?? new Date().toISOString());

    if (!type || !messageId) {
      console.error("Resend event missing required fields", {
        topLevelKeys:Object.keys(parsed), dataKeys:Object.keys(data),
        typePresent:Boolean(type), messageIdPresent:Boolean(messageId),
      });
      return new Response(JSON.stringify({error:"Evento Resend incompleto."}), {status:400,headers});
    }

    const url = Deno.env.get("SUPABASE_URL") ?? "";
    const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
    const key = keys ? JSON.parse(keys).default : (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
    if (!key) throw new Error("Chiave Supabase server non configurata.");
    // Supabase secret API keys are API keys, not JWTs. supabase-js also
    // places its apiKey in Authorization by default; the gateway then tries
    // to parse sb_secret_* as a JWT and PostgREST rejects the request
    // (PGRST303). Keep the key in apikey and strip only the invalid Bearer
    // header for modern secret keys. Preserve legacy service_role behavior.
    const clientOptions = key.startsWith("sb_secret_")
      ? {
          global: {
            fetch: (input: RequestInfo | URL, init?: RequestInit) => {
              const request = new Request(input, init);
              const requestHeaders = new Headers(request.headers);
              requestHeaders.delete("Authorization");
              return fetch(new Request(request, { headers: requestHeaders }));
            },
          },
        }
      : undefined;
    const supabase = createClient(url,key,clientOptions);
    const {data:result,error} = await supabase.rpc("apply_resend_communication_event",{
      p_provider_message_id:messageId,
      p_event_id:id,
      p_event_type:type,
      p_email:recipient,
      p_event_at:eventAt,
    });
    if (error) throw error;
    return resendWebhookEventResponse(result, headers);
  } catch (error) {
    console.error("BETHAG resend-webhook processing error", error);
    // HTTP 5xx makes transient RPC/database failures retryable by the provider.
    return resendWebhookErrorResponse("processing", error, headers);
  }
});