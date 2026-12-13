const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PREFIX="bethag:register-supplier-pending:v1:";
function fail(code,message,cause){const e=new Error(message);e.code=code;if(cause!==undefined)e.cause=cause;return e;}
function canonical(v){if(Array.isArray(v))return v.map(canonical);if(v&&typeof v==="object")return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));return v;}
const json=v=>JSON.stringify(canonical(v));
async function digest(payload){if(!globalThis.crypto?.subtle?.digest||typeof TextEncoder!=="function")throw fail("REGISTER_SUPPLIER_FINGERPRINT_UNAVAILABLE","Impossibile verificare i dati del fornitore.");const bytes=await globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode(json(payload)));return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");}
function storageOrThrow(storage){let s=storage;if(s===undefined){try{s=globalThis.sessionStorage;}catch{s=null;}}if(!s||!["getItem","setItem","removeItem"].every(k=>typeof s[k]==="function"))throw fail("REGISTER_SUPPLIER_STORAGE_UNAVAILABLE","Impossibile conservare il token. Inserimento interrotto per evitare duplicazioni.");return s;}
const storageKey=k=>PREFIX+encodeURIComponent(k);
function validate(v){if(!v||v.version!==1||typeof v.id!=="string"||!UUID.test(v.id)||typeof v.fingerprint!=="string"||!/^[a-f0-9]{64}$/i.test(v.fingerprint))throw fail("REGISTER_SUPPLIER_PENDING_INVALID","Il precedente inserimento ha un token non verificabile.");return v;}
function matches(row,payload,id){return !!row&&row.id===id&&Object.keys(payload).every(k=>json(row[k]??null)===json(payload[k]??null));}
function clear({storage,pending,key,id}){try{const s=storageOrThrow(storage),raw=s.getItem(storageKey(key));if(raw!==null&&validate(JSON.parse(raw)).id!==id)return false;s.removeItem(storageKey(key));if(pending?.[key]?.id===id)delete pending[key];return true;}catch{return false;}}
export async function saveRegisterSupplier({client,workspaceId,condominiumId,payload,pending,storage,createId}){
 if(!client?.auth?.getSession||!client?.from||!workspaceId||!condominiumId||payload?.workspace_id!==workspaceId||payload?.condominium_id!==condominiumId||typeof payload?.business_name!=="string"||!payload.business_name.trim())throw fail("REGISTER_SUPPLIER_ARGUMENTS_INVALID","Dati o contesto del fornitore non validi.");
 const session=await client.auth.getSession();if(session?.error)throw session.error;const userId=session?.data?.session?.user?.id;if(!userId)throw fail("REGISTER_SUPPLIER_AUTH_REQUIRED","Sessione utente non disponibile.");
 const key=[userId,workspaceId,condominiumId].join(":");const fp=await digest(payload);const store=storageOrThrow(storage);let stored=null;
 try{const raw=store.getItem(storageKey(key));if(raw!==null)stored=validate(JSON.parse(raw));}catch(e){if(e?.code==="REGISTER_SUPPLIER_PENDING_INVALID")throw e;throw fail("REGISTER_SUPPLIER_STORAGE_UNAVAILABLE","Impossibile leggere il token precedente.",e);}
 const memory=pending?.[key]?validate(pending[key]):null;if(stored&&memory&&stored.id!==memory.id)throw fail("REGISTER_SUPPLIER_PENDING_CONFLICT","I token di inserimento non coincidono.");
 const existing=stored||memory;if(existing&&existing.fingerprint!==fp)throw fail("REGISTER_SUPPLIER_DIFFERENT_PAYLOAD","Esito precedente incerto: ripetere gli stessi dati prima di modificarli.");
 let request=existing;if(!request){const id=createId?createId():globalThis.crypto?.randomUUID?.();if(typeof id!=="string"||!UUID.test(id))throw fail("REGISTER_SUPPLIER_ID_INVALID","Identificativo fornitore non valido.");request={version:1,id,fingerprint:fp};try{store.setItem(storageKey(key),JSON.stringify(request));}catch(e){throw fail("REGISTER_SUPPLIER_STORAGE_UNAVAILABLE","Impossibile conservare il token prima dell'inserimento.",e);}}
 if(pending)pending[key]=request;const row={...payload,id:request.id};let response=null,writeError=null;
 try{response=await client.from("condominium_suppliers").insert(row).select("*").maybeSingle();writeError=response?.error||null;}catch(e){writeError=e;}
 if(!writeError&&matches(response?.data,payload,request.id))return{status:"persisted",id:request.id,reconciled:false,cleanupPending:!clear({storage,pending,key,id:request.id})};
 let read;try{read=await client.from("condominium_suppliers").select("*").eq("id",request.id).eq("workspace_id",workspaceId).eq("condominium_id",condominiumId).maybeSingle();}catch(e){throw fail("REGISTER_SUPPLIER_OUTCOME_UNKNOWN","Esito non verificabile. Token conservato: riprovare con gli stessi dati.",e);}
 if(read?.error)throw fail("REGISTER_SUPPLIER_OUTCOME_UNKNOWN","Esito non verificabile. Token conservato: riprovare con gli stessi dati.",read.error);
 if(read?.data){if(!matches(read.data,payload,request.id))throw fail("REGISTER_SUPPLIER_ID_CONFLICT","Identificativo già presente con dati differenti. Verifica manuale necessaria.");return{status:"persisted",id:request.id,reconciled:true,cleanupPending:!clear({storage,pending,key,id:request.id})};}
 if(writeError&&writeError.code==="23505"){clear({storage,pending,key,id:request.id});throw writeError;}
 throw fail("REGISTER_SUPPLIER_OUTCOME_UNKNOWN","Inserimento non confermato. Token conservato per un retry sicuro con gli stessi dati.",writeError);
}
