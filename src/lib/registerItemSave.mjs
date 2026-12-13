const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PREFIX="bethag:register-item-pending:v1:";
function fail(code,message,cause){const error=new Error(message);error.code=code;if(cause!==undefined)error.cause=cause;return error;}
function canonical(value){if(Array.isArray(value))return value.map(canonical);if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));return value;}
const serialize=value=>JSON.stringify(canonical(value));
async function fingerprint(payload){
  if(!globalThis.crypto?.subtle?.digest||typeof TextEncoder!=="function")throw fail("REGISTER_ITEM_FINGERPRINT_UNAVAILABLE","Impossibile verificare i dati della voce del registro.");
  const digest=await globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode(serialize(payload)));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
}
export function getRegisterItemRequestStorage(){
  try{return typeof window!=="undefined"?window.sessionStorage:null;}catch{return null;}
}
function storageOrThrow(storage){
  if(!storage||!["getItem","setItem","removeItem"].every(method=>typeof storage[method]==="function"))throw fail("REGISTER_ITEM_STORAGE_UNAVAILABLE","Memoria di sessione non disponibile: inserimento interrotto per evitare duplicazioni.");
  return storage;
}
const keyFor=scope=>PREFIX+encodeURIComponent([scope.userId,scope.workspaceId,scope.condominiumId].join(":"));
function parsePending(raw){
  let pending;try{pending=JSON.parse(raw);}catch(error){throw fail("REGISTER_ITEM_PENDING_INVALID","Esiste un inserimento precedente non verificabile. Controllare il registro prima di procedere.",error);}
  if(!pending||pending.version!==1||typeof pending.id!=="string"||!UUID.test(pending.id)||typeof pending.fingerprint!=="string"||!/^[a-f0-9]{64}$/i.test(pending.fingerprint))throw fail("REGISTER_ITEM_PENDING_INVALID","Esiste un inserimento precedente non verificabile. Controllare il registro prima di procedere.");
  return pending;
}
function matches(row,payload,id){
  return !!row&&row.id===id&&Object.keys(payload).every(field=>serialize(row[field]??null)===serialize(payload[field]??null));
}
function clearPending(storage,key,id){
  try{const raw=storage.getItem(key);if(raw!==null&&parsePending(raw).id!==id)return false;storage.removeItem(key);return true;}catch{return false;}
}
function definitive(error){
  const code=error?.code;
  return typeof code==="string"&&/^[0-9A-Z]{5}$/.test(code)&&code!=="40003"&&code!=="08007"&&code!=="23505"&&!["08","40","53","57","58"].includes(code.slice(0,2));
}
export async function saveRegisterItem({client,workspaceId,condominiumId,payload,storage,createId}){
  if(!client?.auth?.getSession||!client?.from||typeof workspaceId!=="string"||!workspaceId||typeof condominiumId!=="string"||!condominiumId||payload?.workspace_id!==workspaceId||payload?.condominium_id!==condominiumId||typeof payload?.title!=="string"||!payload.title.trim())throw fail("REGISTER_ITEM_ARGUMENTS_INVALID","Dati o contesto della voce del registro non validi.");
  const session=await client.auth.getSession();
  if(session?.error)throw session.error;
  const userId=session?.data?.session?.user?.id;
  if(typeof userId!=="string"||!userId)throw fail("REGISTER_ITEM_AUTH_REQUIRED","Sessione utente non disponibile.");
  const store=storageOrThrow(storage),key=keyFor({userId,workspaceId,condominiumId}),hash=await fingerprint(payload);
  let pending=null;
  try{const raw=store.getItem(key);if(raw!==null)pending=parsePending(raw);}catch(error){if(error?.code==="REGISTER_ITEM_PENDING_INVALID")throw error;throw fail("REGISTER_ITEM_STORAGE_UNAVAILABLE","Impossibile leggere la richiesta precedente.",error);}
  if(pending&&pending.fingerprint!==hash)throw fail("REGISTER_ITEM_DIFFERENT_PAYLOAD","Un precedente inserimento ha esito incerto. Ripetere gli stessi dati prima di crearne uno diverso.");
  if(!pending){
    const id=createId?createId():globalThis.crypto?.randomUUID?.();
    if(typeof id!=="string"||!UUID.test(id))throw fail("REGISTER_ITEM_ID_INVALID","Identificativo univoco della voce non valido.");
    pending={version:1,id,fingerprint:hash};
    try{store.setItem(key,JSON.stringify(pending));}catch(error){throw fail("REGISTER_ITEM_STORAGE_UNAVAILABLE","Impossibile conservare il token prima dell'inserimento.",error);}
  }
  const row={...payload,id:pending.id};
  let writeResponse=null,writeError=null;
  try{writeResponse=await client.from("condominium_register_items").insert(row).select("*").maybeSingle();writeError=writeResponse?.error||null;}catch(error){writeError=error;}
  if(!writeError&&matches(writeResponse?.data,payload,pending.id)){
    return{status:"persisted",id:pending.id,reconciled:false,cleanupPending:!clearPending(store,key,pending.id)};
  }
  let read;
  try{read=await client.from("condominium_register_items").select("*").eq("id",pending.id).eq("workspace_id",workspaceId).eq("condominium_id",condominiumId).maybeSingle();}
  catch(error){throw fail("REGISTER_ITEM_OUTCOME_UNKNOWN","Esito dell'inserimento non verificabile. Token conservato: riprovare con gli stessi dati.",error);}
  if(read?.error)throw fail("REGISTER_ITEM_OUTCOME_UNKNOWN","Esito dell'inserimento non verificabile. Token conservato: riprovare con gli stessi dati.",read.error);
  if(read?.data){
    if(!matches(read.data,payload,pending.id))throw fail("REGISTER_ITEM_ID_CONFLICT","Identificativo già presente con dati differenti. Verifica manuale necessaria.");
    return{status:"persisted",id:pending.id,reconciled:true,cleanupPending:!clearPending(store,key,pending.id)};
  }
  if(writeError&&definitive(writeError)){
    clearPending(store,key,pending.id);
    throw writeError;
  }
  throw fail("REGISTER_ITEM_OUTCOME_UNKNOWN","Inserimento non confermato. Token conservato per un retry sicuro con gli stessi dati.",writeError);
}
