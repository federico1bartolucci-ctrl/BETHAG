import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2.117.1";
import { checkWorkspacePlanEntitlement } from "../_shared/workspace-plan-entitlement.js";
import { downloadAiDocumentWithByteLimit, validateAiDocumentRequestFiles } from "../_shared/ai-document-request-limits.js";
import { parseAiRequestBody, readAiRequestBodyWithDeadline } from "../_shared/ai-request-body.mjs";
import { aiProviderFailure } from "../_shared/ai-provider-failure.js";
import { requestAiProviderJson } from "../_shared/ai-provider-json.js";
import { deleteTemporaryOpenAIFile } from "../_shared/openai-file-cleanup.js";
import { createAiProcessingDeadline, AI_PROVIDER_REQUEST_TIMEOUT_MS } from "../_shared/ai-processing-deadline.js";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const schema = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: { type: "string" },
    address: { type: "string" },
    cap: { type: "string" },
    city: { type: "string" },
    province: { type: "string" },
    fiscalCode: { type: "string" },
    confidence: { type: "number" },
    unitRecords: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          unitCode: { type: "string" },
          unitType: { type: "string", enum: ["Abitazione","Garage","Cantina","Posto auto","Altro"] },
          millesimi: { type: "string" },
          civicCode: { type: "string" },
          buildingCode: { type: "string" },
          staircaseCode: { type: "string" },
          owners: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                firstName: { type: "string" },
                lastName: { type: "string" },
                email: { type: "string" },
                taxCode: { type: "string" },
                role: { type: "string" }
              },
              required: ["firstName","lastName","email","taxCode","role"]
            }
          }
        },
        required: ["unitCode","unitType","millesimi","civicCode","buildingCode","staircaseCode","owners"]
      }
    },
    structure: {
      type: "object",
      additionalProperties: false,
      properties: {
        configured: { type: "boolean" },
        civics: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              buildings: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    id: { type: "string" },
                    label: { type: "string" },
                    scales: {
                      type: "array",
                      items: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                          id: { type: "string" },
                          label: { type: "string" },
                          interiors: { type: "integer" }
                        },
                        required: ["id", "label", "interiors"]
                      }
                    }
                  },
                  required: ["id", "label", "scales"]
                }
              }
            },
            required: ["id", "label", "buildings"]
          }
        },
        autonomous: {
          type: "object",
          additionalProperties: false,
          properties: {
            garages: { type: "integer" },
            cantine: { type: "integer" },
            postiAuto: { type: "integer" },
            altre: { type: "integer" }
          },
          required: ["garages","cantine","postiAuto","altre"]
        }
      },
      required: ["configured","civics","autonomous"]
    },
    warnings: { type: "array", items: { type: "string" } }
  },
  required: ["name","address","cap","city","province","fiscalCode","confidence","unitRecords","structure","warnings"]
};

function responseJson(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return responseJson({ error: "Metodo non consentito." }, 405);

  const aiProcessingDeadline = createAiProcessingDeadline(fetch, { signal: req.signal });
  const deadlineResponse = () => {
    const failure = aiProviderFailure("deadline");
    return responseJson({ error: failure.error, code: failure.code }, failure.status);
  };

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return responseJson({ error: "Autenticazione richiesta." }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const openaiKey = Deno.env.get("OPENAI_API_KEY") ?? "";
    if (!supabaseUrl || !supabaseKey) return responseJson({ error: "Configurazione Supabase non disponibile." }, 503);

    const supabase = createClient(supabaseUrl, supabaseKey, { global: { headers: { Authorization: authHeader }, fetch: aiProcessingDeadline.fetch } });
    aiProcessingDeadline.start();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return responseJson({ error: "Sessione non valida." }, 401);

    const requestBody = await readAiRequestBodyWithDeadline(req, aiProcessingDeadline);
    if (!requestBody.ok) {
      if (requestBody.code === "AI_PROCESSING_DEADLINE_EXCEEDED") return deadlineResponse();
      if (requestBody.code === "AI_REQUEST_BODY_TOO_LARGE") {
        return responseJson({
          error: "Corpo della richiesta troppo grande.",
          code: requestBody.code,
        }, 413);
      }
      return responseJson({
        error: "Corpo della richiesta non valido.",
        code: "AI_REQUEST_BODY_INVALID",
      }, 400);
    }
    const parsedBody = parseAiRequestBody(requestBody.text);
    if (!parsedBody.ok) {
      const message = parsedBody.code === "AI_REQUEST_BODY_INVALID"
        ? "Corpo JSON non valido."
        : "Workspace o documenti mancanti o non validi.";
      return responseJson({ error: message, code: parsedBody.code }, 400);
    }
    const { workspaceId, files } = parsedBody.value;

    const { data: membership, error: membershipError } = await supabase
      .from("workspace_members")
      .select("role, active, permissions")
      .eq("workspace_id", workspaceId)
      .eq("user_id", user.id)
      .eq("active", true)
      .maybeSingle();
    if (membershipError) throw membershipError;
    if (!membership) return responseJson({ error: "Non disponi dell'autorizzazione per la creazione dei condomini." }, 403);
    const allowed = membership.role === "admin" ||
      (membership.role === "collaborator" && Array.isArray(membership.permissions) && membership.permissions.includes("condomini"));
    if (!allowed) return responseJson({ error: "Non disponi dell'autorizzazione per la creazione dei condomini." }, 403);
    if (Deno.env.get("BETHAG_AI_ENABLED") !== "true") return responseJson({ error: "Funzioni AI temporaneamente disattivate durante la fase di progettazione.", code: "AI_DISABLED" }, 503);
    const planAccess = await checkWorkspacePlanEntitlement(supabase, workspaceId, "professional");
    if (!planAccess.allowed) return responseJson({
      error: planAccess.code === "WORKSPACE_PLAN_REQUIRED"
        ? "La creazione automatica del condominio con AI richiede il piano Professional."
        : "Impossibile verificare il piano del workspace. Riprova più tardi.",
      code: planAccess.code,
      requiredPlan: "professional",
    }, planAccess.status);
    const fileCountLimit = validateAiDocumentRequestFiles(files, workspaceId);
    if (!fileCountLimit.allowed) return responseJson({ error: fileCountLimit.message, code: fileCountLimit.code }, fileCountLimit.status);
    if (!openaiKey) { const failure = aiProviderFailure("unavailable"); return responseJson({ error: failure.error, code: failure.code }, failure.status); }

    const content = [{
      type: "input_text",
      text: `Analizza i documenti condominiali allegati e ricostruisci una proposta strutturata per creare un nuovo condominio in BETHAG.

Regole:
- Estrai esclusivamente dati presenti o ragionevolmente leggibili nei documenti.
- Non inventare nominativi, codici fiscali, indirizzi, millesimi o numeri di unità.
- Se un dato è incerto, lascialo vuoto e aggiungi una warning.
- Associa sempre i millesimi all'unità immobiliare, mai alla persona.
- Identifica proprietari/condòmini per ciascuna unità quando il documento li collega esplicitamente.
- Riconosci abitazioni e pertinenze (garage, cantine, posti auto).
- Se sono presenti più tabelle millesimali, conserva i valori rilevati nell'unità e segnala la presenza di tabelle diverse.
- La struttura deve essere configurata solo se i documenti permettono di ricostruire con sufficiente certezza civici/edifici/scale/interni.
- Produci una proposta da sottoporre obbligatoriamente alla verifica dell'amministratore.

Documenti: ${files.map((f: any) => f.filename).join(", ")}`
    }];

    const openAIFileIds: string[] = [];
    let totalDownloadedBytes = 0;
    try {
    for (const file of files) {
      const filename = String(file.filename ?? "documento");
      const storagePath = String(file.storagePath ?? "");
      if (!storagePath) throw new Error("Percorso Storage mancante per " + filename + ".");
      if (!storagePath.startsWith(workspaceId + "/")) throw new Error("Percorso documento non valido.");
      const storageBucket = supabase.storage.from("bethag-documents");
      const downloadResult = await downloadAiDocumentWithByteLimit(
        storageBucket,
        aiProcessingDeadline.fetch,
        storagePath,
        totalDownloadedBytes,
        req.signal,
      );
      if (aiProcessingDeadline.expired()) return deadlineResponse();
      if (!downloadResult.allowed) return responseJson({
        error: downloadResult.message,
        code: downloadResult.code,
      }, downloadResult.status);
      const blob = downloadResult.blob;
      totalDownloadedBytes = downloadResult.totalBytes;
      const mime = String(file.mimeType ?? blob.type ?? "application/octet-stream").toLowerCase();
      const purpose = mime.startsWith("image/") ? "vision" : "user_data";
      const form = new FormData();
      form.append("purpose", purpose);
      form.append("expires_after[anchor]", "created_at");
      form.append("expires_after[seconds]", "3600");
      form.append("file", new File([blob], filename, { type: mime }));
      const uploadTimeoutMs = Math.min(AI_PROVIDER_REQUEST_TIMEOUT_MS, aiProcessingDeadline.remainingMs() ?? 0);
      if (uploadTimeoutMs < 1) return deadlineResponse();
      const uploadResult = await requestAiProviderJson(aiProcessingDeadline.fetch, "https://api.openai.com/v1/files", {
        method: "POST",
        headers: { Authorization: "Bearer " + openaiKey },
        body: form,
      }, "upload", uploadTimeoutMs);
      if (aiProcessingDeadline.expired() || (uploadTimeoutMs < AI_PROVIDER_REQUEST_TIMEOUT_MS && uploadResult.kind === "timeout")) return deadlineResponse();
      const uploaded = uploadResult.data;
      if (!uploadResult.ok || !uploaded?.id) {
        console.error("OpenAI file upload failed", {
          kind: uploadResult.ok ? "invalid-payload" : uploadResult.kind,
          status: uploadResult.response?.status ?? null,
          code: uploaded?.error?.code,
          type: uploaded?.error?.type,
          transportErrorName: uploadResult.errorName ?? null,
        });
        const failure = aiProviderFailure("upload");
        return responseJson({ error: failure.error, code: failure.code }, failure.status);
      }
      const fileId = String(uploaded.id);
      openAIFileIds.push(fileId);
      content.push(
        mime.startsWith("image/")
          ? { type: "input_image", file_id: fileId, detail: "high" } as any
          : { type: "input_file", file_id: fileId, detail: "high" } as any
      );
    }

    const analysisTimeoutMs = Math.min(AI_PROVIDER_REQUEST_TIMEOUT_MS, aiProcessingDeadline.remainingMs() ?? 0);
    if (analysisTimeoutMs < 1) return deadlineResponse();
    const analysisResult = await requestAiProviderJson(aiProcessingDeadline.fetch, "https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: "Bearer " + openaiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-6-luna",
        input: [{ role: "user", content }],
        text: {
          format: {
            type: "json_schema",
            name: "bethag_condominium_creation",
            strict: true,
            schema
          }
        }
      })
    }, "analysis", analysisTimeoutMs);
    if (aiProcessingDeadline.expired() || (analysisTimeoutMs < AI_PROVIDER_REQUEST_TIMEOUT_MS && analysisResult.kind === "timeout")) return deadlineResponse();

    if (!analysisResult.ok) {
      console.error("OpenAI condominium analysis failed", {
        kind: analysisResult.kind,
        status: analysisResult.response?.status ?? null,
        code: analysisResult.data?.error?.code,
        type: analysisResult.data?.error?.type,
        transportErrorName: analysisResult.errorName ?? null,
      });
      const failure = aiProviderFailure("analysis");
      return responseJson({ error: failure.error, code: failure.code }, failure.status);
    }
    const openaiData = analysisResult.data;

    const outputText = openaiData?.output_text ?? "";
    if (!outputText) return responseJson({ error: "L'AI non ha restituito dati strutturati." }, 502);

    let draft;
    try {
      draft = JSON.parse(outputText);
    } catch {
      return responseJson({ error: "Risposta AI non valida." }, 502);
    }

    draft.sourceDocuments = files.map((f: any) => f.filename);
    draft.units = Array.isArray(draft.unitRecords) ? draft.unitRecords.length : 0;
    draft.warnings = Array.from(new Set([
      ...(Array.isArray(draft.warnings) ? draft.warnings : []),
      "Dati estratti automaticamente dai documenti: verifica obbligatoria dell'amministratore prima della creazione definitiva."
    ]));

    return responseJson({ draft });
    } finally {
      await Promise.all(openAIFileIds.map(async (id) => {
        const cleanup = await deleteTemporaryOpenAIFile(fetch, openaiKey, id);
        if (!cleanup.ok) {
          console.error("BETHAG AI condominium temporary-file cleanup failed", {
            status: cleanup.status,
            attempts: cleanup.attempts,
            kind: cleanup.kind,
            errorCode: cleanup.errorCode,
            errorName: cleanup.errorName ?? null,
          });
        }
      }));
    }
  } catch (error) {
    if (aiProcessingDeadline.expired()) return deadlineResponse();
    console.error("BETHAG AI condominium extraction failed", error);
    const failure = aiProviderFailure("processing");
    return responseJson({ error: failure.error, code: failure.code }, failure.status);
  }
});