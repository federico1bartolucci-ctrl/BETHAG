import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2.117.1";
import { checkWorkspacePlanEntitlement } from "../_shared/workspace-plan-entitlement.js";
import { downloadAiDocumentWithByteLimit, validateAiDocumentRequestFiles } from "../_shared/ai-document-request-limits.js";
import { parseAiRequestBody, readAiRequestBodyWithDeadline } from "../_shared/ai-request-body.mjs";
import { aiProviderFailure } from "../_shared/ai-provider-failure.js";
import { requestAiProviderJson } from "../_shared/ai-provider-json.js";
import { deleteTemporaryOpenAIFile } from "../_shared/openai-file-cleanup.js";
import { createAiProcessingDeadline, AI_PROVIDER_REQUEST_TIMEOUT_MS } from "../_shared/ai-processing-deadline.js";
const corsHeaders={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const schema={type:"object",additionalProperties:false,properties:{documentType:{type:"string",enum:["Riparto spese","Fattura","Verbale","Convocazione","Regolamento","Altro"]},summary:{type:"string"},confidence:{type:"number"},expenseAmount:{type:"string"},supplier:{type:"string"},supplierVatNumber:{type:"string"},invoiceNumber:{type:"string"},documentDate:{type:"string"},workReference:{type:"string"},condominiumReferences:{type:"array",items:{type:"string"}},unitRows:{type:"array",items:{type:"object",additionalProperties:false,properties:{unitCode:{type:"string"},description:{type:"string"},amount:{type:"string"},millesimi:{type:"string"},owner:{type:"string"}},required:["unitCode","description","amount","millesimi","owner"]}},warnings:{type:"array",items:{type:"string"}}},required:["documentType","summary","confidence","expenseAmount","supplier","supplierVatNumber","invoiceNumber","documentDate","workReference","condominiumReferences","unitRows","warnings"]};
const json=(body:any,status=200)=>new Response(JSON.stringify(body),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});
Deno.serve(async(req)=>{
if(req.method==="OPTIONS")return new Response("ok",{headers:corsHeaders});
if(req.method!=="POST")return json({error:"Metodo non consentito."},405);
const aiProcessingDeadline=createAiProcessingDeadline(fetch, { signal: req.signal });
const deadlineResponse=()=>{const failure=aiProviderFailure("deadline");return json({error:failure.error,code:failure.code},failure.status);};
try{
const auth=req.headers.get("Authorization");if(!auth)return json({error:"Autenticazione richiesta."},401);
const url=Deno.env.get("SUPABASE_URL")??"";const key=Deno.env.get("SUPABASE_PUBLISHABLE_KEY")??Deno.env.get("SUPABASE_ANON_KEY")??"";const openai=Deno.env.get("OPENAI_API_KEY")??"";if(!url||!key)return json({error:"Configurazione Supabase non disponibile."},503);
const sb=createClient(url,key,{global:{headers:{Authorization:auth},fetch:aiProcessingDeadline.fetch}});aiProcessingDeadline.start();const {data:{user},error:userError}=await sb.auth.getUser();if(userError||!user)return json({error:"Sessione non valida."},401);
const requestBody=await readAiRequestBodyWithDeadline(req,aiProcessingDeadline);if(!requestBody.ok){if(requestBody.code==="AI_PROCESSING_DEADLINE_EXCEEDED")return deadlineResponse();if(requestBody.code==="AI_REQUEST_BODY_TOO_LARGE")return json({error:"Corpo della richiesta troppo grande.",code:requestBody.code},413);return json({error:"Corpo della richiesta non valido.",code:"AI_REQUEST_BODY_INVALID"},400);}const parsedBody=parseAiRequestBody(requestBody.text);if(!parsedBody.ok){const message=parsedBody.code==="AI_REQUEST_BODY_INVALID"?"Corpo JSON non valido.":"Workspace o documenti mancanti o non validi.";return json({error:message,code:parsedBody.code},400);}const {workspaceId,files}=parsedBody.value;
const {data:m,error:membershipError}=await sb.from("workspace_members").select("role,active,permissions").eq("workspace_id",workspaceId).eq("user_id",user.id).eq("active",true).maybeSingle();if(membershipError)throw membershipError;
if(!m)return json({error:"Non disponi dell'autorizzazione per i documenti."},403);const allowed=m.role==="admin"||(m.role==="collaborator"&&Array.isArray(m.permissions)&&m.permissions.includes("documenti"));if(!allowed)return json({error:"Non disponi dell'autorizzazione per i documenti."},403);
if(Deno.env.get("BETHAG_AI_ENABLED")!=="true")return json({error:"Funzioni AI temporaneamente disattivate durante la fase di progettazione.",code:"AI_DISABLED"},503);
const planAccess = await checkWorkspacePlanEntitlement(sb, workspaceId, "plus");
if (!planAccess.allowed) return json({
  error: planAccess.code === "WORKSPACE_PLAN_REQUIRED"
    ? "L'elaborazione AI dei documenti richiede almeno il piano Plus."
    : "Impossibile verificare il piano del workspace. Riprova più tardi.",
  code: planAccess.code,
  requiredPlan: "plus",
}, planAccess.status);
const fileCountLimit = validateAiDocumentRequestFiles(files, workspaceId);
if (!fileCountLimit.allowed) return json({ error: fileCountLimit.message, code: fileCountLimit.code }, fileCountLimit.status);
if(!openai){const failure=aiProviderFailure("unavailable");return json({error:failure.error,code:failure.code},failure.status);}
const content:any[]=[{type:"input_text",text:"Analizza i documenti di amministrazione condominiale allegati per BETHAG. Estrai solo informazioni realmente presenti. Non inventare importi, nominativi, millesimi o riferimenti. Se un dato è incerto lascialo vuoto e inserisci una warning. I millesimi appartengono alle unità, mai alle persone. Per riparti conserva le righe rilevate; per fatture identifica fornitore, partita IVA se presente, numero fattura, importo, data e ogni riferimento a lavori/manutenzioni; per verbali e convocazioni identifica oggetto e riferimenti. L'output sarà sempre sottoposto a verifica dell'amministratore. Documenti: "+files.map((f:any)=>f.filename).join(", ")}];
const openAIFileIds:string[]=[];
let totalDownloadedBytes = 0;
try{
for(const f of files){
const storagePath=String(f.storagePath??"");if(!storagePath)throw new Error("Percorso Storage mancante per "+String(f.filename??"documento")+".");if(!storagePath.startsWith(workspaceId+"/"))throw new Error("Percorso documento non valido.");
const storageBucket=sb.storage.from("bethag-documents");
const downloadResult=await downloadAiDocumentWithByteLimit(storageBucket,aiProcessingDeadline.fetch,storagePath,totalDownloadedBytes,req.signal);
if(aiProcessingDeadline.expired())return deadlineResponse();
if(!downloadResult.allowed)return json({error:downloadResult.message,code:downloadResult.code},downloadResult.status);
const blob=downloadResult.blob;
totalDownloadedBytes=downloadResult.totalBytes;
const mime=String(f.mimeType??blob.type??"application/octet-stream").toLowerCase();const purpose=mime.startsWith("image/")?"vision":"user_data";const form=new FormData();form.append("purpose",purpose);form.append("expires_after[anchor]","created_at");form.append("expires_after[seconds]","3600");form.append("file",new File([blob],String(f.filename??"documento"),{type:mime}));
const uploadTimeoutMs=Math.min(AI_PROVIDER_REQUEST_TIMEOUT_MS,aiProcessingDeadline.remainingMs()??0);if(uploadTimeoutMs<1)return deadlineResponse();const uploadResult=await requestAiProviderJson(aiProcessingDeadline.fetch,"https://api.openai.com/v1/files",{method:"POST",headers:{Authorization:"Bearer "+openai},body:form},"upload",uploadTimeoutMs);if(aiProcessingDeadline.expired()||(uploadTimeoutMs<AI_PROVIDER_REQUEST_TIMEOUT_MS&&uploadResult.kind==="timeout"))return deadlineResponse();const uploaded=uploadResult.data;if(!uploadResult.ok||!uploaded?.id){console.error("OpenAI file upload failed",{kind:uploadResult.ok?"invalid-payload":uploadResult.kind,status:uploadResult.response?.status??null,code:uploaded?.error?.code,type:uploaded?.error?.type,transportErrorName:uploadResult.errorName??null});const failure=aiProviderFailure("upload");return json({error:failure.error,code:failure.code},failure.status);}openAIFileIds.push(String(uploaded.id));
content.push(mime.startsWith("image/")?{type:"input_image",file_id:String(uploaded.id),detail:"high"}:{type:"input_file",file_id:String(uploaded.id),detail:"high"});
}
const analysisTimeoutMs=Math.min(AI_PROVIDER_REQUEST_TIMEOUT_MS,aiProcessingDeadline.remainingMs()??0);if(analysisTimeoutMs<1)return deadlineResponse();const analysisResult=await requestAiProviderJson(aiProcessingDeadline.fetch,"https://api.openai.com/v1/responses",{method:"POST",headers:{Authorization:"Bearer "+openai,"Content-Type":"application/json"},body:JSON.stringify({model:"gpt-6-luna",input:[{role:"user",content}],text:{format:{type:"json_schema",name:"bethag_document_analysis",strict:true,schema}}})},"analysis",analysisTimeoutMs);
if(aiProcessingDeadline.expired()||(analysisTimeoutMs<AI_PROVIDER_REQUEST_TIMEOUT_MS&&analysisResult.kind==="timeout"))return deadlineResponse();
if(!analysisResult.ok){console.error("OpenAI document analysis failed",{kind:analysisResult.kind,status:analysisResult.response?.status??null,code:analysisResult.data?.error?.code,type:analysisResult.data?.error?.type,transportErrorName:analysisResult.errorName??null});const failure=aiProviderFailure("analysis");return json({error:failure.error,code:failure.code},failure.status);}const data=analysisResult.data;const out=data?.output_text??"";if(!out)return json({error:"L'AI non ha restituito dati."},502);return json({draft:JSON.parse(out)});
}finally{await Promise.all(openAIFileIds.map(async id=>{const cleanup=await deleteTemporaryOpenAIFile(fetch,openai,id);if(!cleanup.ok)console.error("BETHAG AI document temporary-file cleanup failed",{status:cleanup.status,attempts:cleanup.attempts,kind:cleanup.kind,errorCode:cleanup.errorCode,errorName:cleanup.errorName??null});}));}
}catch(e){if(aiProcessingDeadline.expired())return deadlineResponse();console.error("BETHAG AI document extraction failed",e);const failure=aiProviderFailure("processing");return json({error:failure.error,code:failure.code},failure.status);}
});