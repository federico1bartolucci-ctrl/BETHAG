import React, { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "./lib/supabase";
import { saveRegisterSupplier } from "./lib/registerSupplierSave.mjs";
import { updateSupplierWithinScope } from "./lib/supplierUpdateScope.mjs";
import { localISODate, localISODateAfterDays } from "./lib/local-date";
import { deleteCondominiumWork } from "./lib/bethagBackend";
import { deleteRegisterRecordSafely } from "./lib/registerRecordDeletion.mjs";
import { mapRegisterDocumentRows } from "./lib/registerDocumentRows.mjs";
import { mapWorkDocumentLinkIds, replaceWorkDocumentLinksAtomically } from "./lib/workDocumentLinks.mjs";
import { canCloseWork, closeWorkAtomically } from "./lib/workClosure.mjs";
import { clearWorkSaveRequest, getOrCreateWorkSaveRequest, saveWorkWithHistory } from "./lib/workSaveWithHistory.mjs";
import { readPendingWorkExpenseRequest, getOrCreateWorkExpenseRequest, clearWorkExpenseRequest, insertWorkExpenseWithOutcome } from "./lib/workExpenseSave.mjs";
import { insertActivityWithUniqueLegacyId } from "./lib/activityLegacyId.mjs";
import { compensateSalPaymentAfterEventFailure, insertSalPaymentWorkEventWithOutcome } from "./lib/salPaymentCompensation.mjs";
import { insertWorkProgressRecord } from "./lib/insertWorkProgressRecord.mjs";
import { validateWorkProgressSequence } from "./lib/workProgressSequence.mjs";
import { updateRegisterItemWithinScope } from "./lib/registerItemUpdateScope.mjs";
import { assertRegisterWorkUpdateScope } from "./lib/registerWorkUpdateScope.mjs";
import { isCurrentRegisterLoad } from "./lib/registerLoadGeneration.mjs";
import { getRegisterItemRequestStorage, saveRegisterItem } from "./lib/registerItemSave.mjs";

type Condominium={id:number;name:string};
type RegisterItem={id:string;condominium_id:string;item_type:string;category:string;title:string;location:string;responsible:string;expiry_date:string|null;status:string;notes:string;supplier_id:string|null;estimated_amount:number};
type Supplier={id:string;condominium_id:string;business_name:string;contact_name:string;fiscal_code:string;vat_number:string;email:string;phone:string;category:string;contract_start:string|null;contract_end:string|null;notes:string};
type Work={id:string;condominium_id:string;title:string;category:string;description:string;status:string;priority:string;supplier_id:string|null;register_item_id:string|null;fund_id:string|null;start_date:string|null;expected_end_date:string|null;actual_end_date:string|null;estimated_amount:number;approved_amount:number;actual_amount:number;progress_percent:number;notes:string}; type DocumentItem={id:number;name:string;condominiumId:string;category:string;date:string;size:string;notes:string}; type Fund={id:string;name:string;purpose:string;target_amount:number;allocated_amount:number;used_amount:number;active:boolean}; type WorkProgress={id:string;work_id:string;progress_no:number;progress_date:string;title:string;status:string;percentage:number;amount:number;paid_amount:number;notes:string;ledger_entry_id:string|null;payment_entry_id:string|null};

export default function RegisterPage({workspaceId,condominiums,isAdministrator=false}:{workspaceId:string;condominiums:Condominium[];isAdministrator?:boolean}){
 const [selected,setSelected]=useState<number|"all">(condominiums[0]?.id??"all");
 const loadRequestRef=useRef(0);
 const [loadedContextKey,setLoadedContextKey]=useState<string|null>(null);
 const currentContextKey=JSON.stringify([workspaceId,selected]);
 const contextIsLoaded=loadedContextKey===currentContextKey;
 const [dbId,setDbId]=useState<string|null>(null); const [items,setItems]=useState<RegisterItem[]>([]); const [suppliers,setSuppliers]=useState<Supplier[]>([]); const [works,setWorks]=useState<Work[]>([]); const [progress,setProgress]=useState<WorkProgress[]>([]); const [funds,setFunds]=useState<Fund[]>([]); const [documents,setDocuments]=useState<DocumentItem[]>([]); const [showDocuments,setShowDocuments]=useState(false); const [documentWork,setDocumentWork]=useState<Work|null>(null); const [linkedDocumentIds,setLinkedDocumentIds]=useState<number[]>([]); const [documentLinkSnapshot,setDocumentLinkSnapshot]=useState<number[]>([]); const [showExpense,setShowExpense]=useState(false); const [showProgress,setShowProgress]=useState(false); const [showPayment,setShowPayment]=useState(false); const [showHistory,setShowHistory]=useState(false); const [historyWork,setHistoryWork]=useState<Work|null>(null); const [historyEvents,setHistoryEvents]=useState<any[]>([]); const [paymentProgress,setPaymentProgress]=useState<WorkProgress|null>(null); const [paymentWork,setPaymentWork]=useState<Work|null>(null); const [paymentForm,setPaymentForm]=useState({entry_date:"",amount:0,notes:""}); const [progressWork,setProgressWork]=useState<Work|null>(null); const [progressForm,setProgressForm]=useState({progress_no:1,progress_date:"",title:"",status:"Presentato",percentage:"0",amount:0,paid_amount:0,notes:""}); const [expenseWork,setExpenseWork]=useState<Work|null>(null); const [expenseForm,setExpenseForm]=useState({entry_date:"",due_date:"",category:"Manutenzione",description:"",amount:0,payment_status:"Da pagare",notes:""});
 const [tab,setTab]=useState<"registro"|"fornitori"|"lavori">("registro"); const [loading,setLoading]=useState(true); const [saving,setSaving]=useState(false); const [error,setError]=useState("");
 const pendingWorkClosureRequestIds=useRef<Record<string,string>>({});
 const pendingWorkSaveRequests=useRef<Record<string,{version:1;workId:string;eventId:string;fingerprint:string;eventDate:string}>>({});
 const pendingWorkExpenseRequests=useRef<Record<string,{version:number;id:string;fingerprint:string;entryDate:string}>>({}); const pendingSupplierRequests=useRef<Record<string,{version:number;id:string;fingerprint:string}>>({});
 const [form,setForm]=useState({item_type:"Sicurezza",category:"Impianti",title:"",location:"",responsible:"",expiry_date:"",status:"Attivo",notes:"",supplier_id:"",estimated_amount:0});
 const [supplierForm,setSupplierForm]=useState({business_name:"",contact_name:"",fiscal_code:"",vat_number:"",email:"",phone:"",category:"",contract_start:"",contract_end:"",notes:""});
 const [editing,setEditing]=useState<string|null>(null); const [editingItemScope,setEditingItemScope]=useState<{id:string;workspaceId:string;condominiumId:string;selectedCondominium:number|"all"}|null>(null); const [editingSupplier,setEditingSupplier]=useState<string|null>(null); const [editingSupplierScope,setEditingSupplierScope]=useState<{id:string;workspaceId:string;condominiumId:string;selectedCondominium:number|"all"}|null>(null); const [showWorkForm,setShowWorkForm]=useState(false); const [editingWork,setEditingWork]=useState<string|null>(null); const [editingWorkScope,setEditingWorkScope]=useState<{id:string;workspaceId:string;condominiumId:string;selectedCondominium:number|"all"}|null>(null); const [workForm,setWorkForm]=useState({title:"",category:"Manutenzione",description:"",status:"Da programmare",priority:"Media",supplier_id:"",register_item_id:"",fund_id:"",start_date:"",expected_end_date:"",actual_end_date:"",estimated_amount:0,approved_amount:0,actual_amount:0,progress_percent:0,notes:""}); const [showItemForm,setShowItemForm]=useState(false); const [showSupplierForm,setShowSupplierForm]=useState(false);

 async function resolve(requestId:number){
  if(!supabase||selected==="all"){
    if(isCurrentRegisterLoad(requestId,loadRequestRef.current))setDbId(null);
    return;
  }
  const {data,error}=await supabase.from("condominiums").select("id").eq("workspace_id",workspaceId).eq("legacy_id",selected).maybeSingle();
  if(error)throw error;
  if(isCurrentRegisterLoad(requestId,loadRequestRef.current))setDbId(data?.id??null);
 }
 async function load(){
  const requestId=++loadRequestRef.current;
  const contextKey=JSON.stringify([workspaceId,selected]);
  if(!supabase){
    if(isCurrentRegisterLoad(requestId,loadRequestRef.current))setLoading(false);
    return;
  }
  setLoading(true);
  setError("");
  try{
    await resolve(requestId);
    if(!isCurrentRegisterLoad(requestId,loadRequestRef.current))return;
    const q=supabase.from("condominium_register_items").select("*").eq("workspace_id",workspaceId).order("expiry_date");
    const supplierQuery=supabase.from("condominium_suppliers").select("*").eq("workspace_id",workspaceId).order("business_name");
    const workQuery=supabase.from("condominium_works").select("*").eq("workspace_id",workspaceId).order("start_date");
    const docs=supabase.from("documents").select("*").eq("workspace_id",workspaceId);
    const fundsQuery=supabase.from("condominium_funds").select("*").eq("workspace_id",workspaceId).order("name");
    const progressQuery=supabase.from("condominium_work_progress").select("*").eq("workspace_id",workspaceId).order("progress_date");
    const [a,b,d,e,fnd,pq]=await Promise.all([q,supplierQuery,workQuery,docs,fundsQuery,progressQuery]);
    if(!isCurrentRegisterLoad(requestId,loadRequestRef.current))return;
    if(a.error)throw a.error;
    if(b.error)throw b.error;
    if(d.error)throw d.error;
    if(e.error)throw e.error;
    if(fnd.error)throw fnd.error;
    if(pq.error)throw pq.error;
    setItems(a.data??[]);
    setSuppliers(b.data??[]);
    setWorks(d.data??[]);
    setDocuments(mapRegisterDocumentRows(e.data??[]));
    setFunds(fnd.data??[]);
    setProgress(pq.data??[]);
    setLoadedContextKey(contextKey);
  }catch(e:any){
    if(isCurrentRegisterLoad(requestId,loadRequestRef.current))setError(e?.message||"Impossibile caricare il registro.");
  }finally{
    if(isCurrentRegisterLoad(requestId,loadRequestRef.current))setLoading(false);
  }
 }
 useEffect(()=>{
  setShowDocuments(false);
  setDocumentWork(null);
  setLinkedDocumentIds([]);
  setDocumentLinkSnapshot([]);
  setShowExpense(false);
  setExpenseWork(null);
  setShowProgress(false);
  setProgressWork(null);
  setShowPayment(false);
  setPaymentProgress(null);
  setPaymentWork(null);
  setShowHistory(false);
  setHistoryWork(null);
  setHistoryEvents([]);
  setShowItemForm(false);
  setShowSupplierForm(false);
  setShowWorkForm(false);
  setEditing(null);
  setEditingItemScope(null);
  setEditingSupplier(null);
  setEditingSupplierScope(null);
  setEditingWork(null);
  setEditingWorkScope(null);
  void load();
  return ()=>{loadRequestRef.current+=1;};
 },[workspaceId,selected]);

 const scopedItems=useMemo(()=>dbId?items.filter(x=>x.condominium_id===dbId):[],[items,dbId]); const scopedSuppliers=useMemo(()=>dbId?suppliers.filter(x=>x.condominium_id===dbId):[],[suppliers,dbId]); const scopedWorks=useMemo(()=>dbId?works.filter(x=>x.condominium_id===dbId):[],[works,dbId]);
 const today=localISODate();
 const expiring=scopedItems.filter(x=>x.expiry_date&&x.expiry_date<=localISODateAfterDays(30));
 async function saveItem(e:React.FormEvent){e.preventDefault();if(!supabase||!dbId||!form.title.trim())return;setSaving(true);setError("");try{const payload={workspace_id:workspaceId,condominium_id:dbId,...form,expiry_date:form.expiry_date||null,supplier_id:form.supplier_id||null,estimated_amount:Number(form.estimated_amount)||0,title:form.title.trim()};if(editing){if(!editingItemScope||editingItemScope.id!==editing)throw new Error("Contesto originale della voce non disponibile: aggiornamento interrotto.");await updateRegisterItemWithinScope({client:supabase,currentWorkspaceId:workspaceId,currentCondominiumId:dbId,currentSelectedCondominium:selected,originalWorkspaceId:editingItemScope.workspaceId,originalCondominiumId:editingItemScope.condominiumId,originalSelectedCondominium:editingItemScope.selectedCondominium,itemId:editing,payload});}else{await saveRegisterItem({client:supabase,workspaceId,condominiumId:dbId,payload,storage:getRegisterItemRequestStorage()});}setEditing(null);setEditingItemScope(null);setShowItemForm(false);setForm({item_type:"Sicurezza",category:"Impianti",title:"",location:"",responsible:"",expiry_date:"",status:"Attivo",notes:"",supplier_id:"",estimated_amount:0});await load();}catch(e:any){setError(e?.message||"Impossibile salvare la voce.");}finally{setSaving(false);}}
 async function saveSupplier(e:React.FormEvent){e.preventDefault();if(!supabase||!dbId||!supplierForm.business_name.trim())return;setSaving(true);setError("");try{const originalScope=editingSupplierScope;if(editingSupplier&&(!originalScope||originalScope.id!==editingSupplier))throw new Error("Contesto originale del fornitore non disponibile: aggiornamento interrotto.");const payload={workspace_id:workspaceId,condominium_id:editingSupplier?originalScope!.condominiumId:dbId,...supplierForm,contract_start:supplierForm.contract_start||null,contract_end:supplierForm.contract_end||null,business_name:supplierForm.business_name.trim()};let cleanupWarning=false;if(editingSupplier){await updateSupplierWithinScope({client:supabase,currentWorkspaceId:workspaceId,currentCondominiumId:dbId,currentSelectedCondominium:selected,originalWorkspaceId:originalScope!.workspaceId,originalCondominiumId:originalScope!.condominiumId,originalSelectedCondominium:originalScope!.selectedCondominium,supplierId:editingSupplier,payload});}else{const result=await saveRegisterSupplier({client:supabase,workspaceId,condominiumId:dbId,payload,pending:pendingSupplierRequests.current});cleanupWarning=result.cleanupPending;}setEditingSupplier(null);setEditingSupplierScope(null);setShowSupplierForm(false);setSupplierForm({business_name:"",contact_name:"",fiscal_code:"",vat_number:"",email:"",phone:"",category:"",contract_start:"",contract_end:"",notes:""});await load();if(cleanupWarning)setError("Fornitore salvato e verificato, ma il token di sicurezza non è stato rimosso. Verificare prima di un nuovo inserimento.");}catch(e:any){setError(e?.message||"Impossibile salvare il fornitore.");}finally{setSaving(false);}}
 async function openWorkDocuments(w:Work){
    if(!supabase||!dbId)return;
    try{
      const {data,error}=await supabase.from("condominium_work_documents")
        .select("document_id")
        .eq("workspace_id",workspaceId)
        .eq("condominium_id",dbId)
        .eq("work_id",w.id);
      if(error)throw error;
      const ids=mapWorkDocumentLinkIds(data);
      setDocumentWork(w);
      setLinkedDocumentIds(ids);
      setDocumentLinkSnapshot(ids);
      setShowDocuments(true);
    }catch(e:any){
      setError("Impossibile caricare i documenti collegati: "+(e?.message||"errore sconosciuto"));
    }
  }
  async function saveWorkDocuments(){
    if(!supabase||!dbId||!documentWork)return;
    setSaving(true);
    setError("");
    try{
      await replaceWorkDocumentLinksAtomically({
        invoke:args=>supabase.rpc("replace_condominium_work_documents",args as any),
        workspaceId,
        condominiumId:dbId,
        workId:documentWork.id,
        expectedDocumentIds:documentLinkSnapshot,
        desiredDocumentIds:linkedDocumentIds,
      });
      setShowDocuments(false);
      setDocumentWork(null);
      setDocumentLinkSnapshot([]);
      await load();
    }catch(e:any){
      const message=typeof e?.message==="string"?e.message:"";
      try{
        await openWorkDocuments(documentWork);
      }catch{}
      if(message.includes("WORK_DOCUMENT_LINKS_CONCURRENT_CHANGE")){
        setError("Un altro amministratore ha modificato i collegamenti durante la selezione. Ho ricaricato l'elenco: verifica la nuova selezione prima di salvare.");
      }else{
        setError("Salvataggio non confermato. Ho ricaricato i collegamenti: verifica lo stato prima di riprovare. "+message);
      }
    }finally{
      setSaving(false);
    }
  }
async function registerProgressPayment(e:React.FormEvent){e.preventDefault();if(!supabase||!dbId||!paymentProgress||!paymentWork)return;setSaving(true);setError("");try{const d=paymentForm.entry_date||localISODate();const approved=Number(paymentWork.approved_amount||0);const otherSal=progress.filter(x=>x.work_id===paymentWork.id&&x.id!==paymentProgress.id).reduce((s,x)=>s+Number(x.amount||0),0);if(approved>0&&otherSal+Number(paymentProgress.amount||0)>approved+0.005)throw new Error("I SAL cumulati superano l'importo approvato del lavoro.");const {data:years,error:ye}=await supabase.from("condominium_fiscal_years").select("id,start_date,end_date,status").eq("workspace_id",workspaceId).eq("condominium_id",dbId).order("start_date",{ascending:false});if(ye)throw ye;const fy=(years||[]).find((x:any)=>x.status!=="Chiuso"&&d>=x.start_date&&d<=x.end_date);if(!fy)throw new Error("Non esiste un esercizio aperto per la data del pagamento.");const amount=Number(paymentForm.amount)||0;if(amount<=0)throw new Error("Indica un importo di pagamento valido.");const alreadyPaid=Number(paymentProgress.paid_amount||0);const salAmount=Number(paymentProgress.amount||0);if(alreadyPaid+amount>salAmount+0.005)throw new Error("Il pagamento supera l'importo residuo del SAL.");const {data,error}=await supabase.from("condominium_ledger_entries").insert({workspace_id:workspaceId,condominium_id:dbId,fiscal_year_id:fy.id,entry_date:d,direction:"Uscita",category:"Pagamento SAL",description:"Pagamento "+paymentWork.title+" · SAL "+paymentProgress.progress_no,amount,payment_status:"Pagato",due_date:d,supplier_id:paymentWork.supplier_id||null,notes:paymentForm.notes.trim(),data:{work_id:paymentWork.id,progress_id:paymentProgress.id,source:"SAL pagamento"}}).select("id").single();if(error)throw error;let progressUpdate=supabase.from("condominium_work_progress").update({paid_amount:Number(paymentProgress.paid_amount||0)+amount,payment_entry_id:data.id}).eq("id",paymentProgress.id).eq("workspace_id",workspaceId);progressUpdate=paymentProgress.paid_amount==null?progressUpdate.is("paid_amount",null):progressUpdate.eq("paid_amount",Number(paymentProgress.paid_amount));const {data:updatedSal,error:pe}=await progressUpdate.select("id").maybeSingle();if(pe||!updatedSal){const updateFailure=pe?.message||"SAL modificato da un altro pagamento concorrente.";const {data:rollbackLedgerDeleted,error:rollbackLedgerError}=await supabase.from("condominium_ledger_entries").delete().eq("id",data.id).eq("workspace_id",workspaceId).select("id").maybeSingle();if(rollbackLedgerError||!rollbackLedgerDeleted)throw new Error("Aggiornamento SAL fallito: "+updateFailure+"; rollback del movimento contabile non confermato: "+(rollbackLedgerError?.message||"nessuna riga eliminata"));throw new Error("Aggiornamento SAL fallito: "+updateFailure+"; movimento contabile compensato.");}const eventOutcome = await insertSalPaymentWorkEventWithOutcome({
      supabase,
      workspaceId,
      condominiumId: dbId,
      workId: paymentWork.id,
      ledgerEntryId: data.id,
      title: "Pagamento SAL " + paymentProgress.progress_no,
      description: "Pagamento registrato e collegato alla Contabilità.",
      amount,
    });
    if (eventOutcome.status === "unknown") {
      setShowPayment(false);
      await load();
      setError("Pagamento e movimento contabile sono stati salvati. L'esito del registro eventi non è verificabile; Non ripetere il pagamento. Verifica lo storico prima di qualsiasi nuovo tentativo.");
      return;
    }
    if (eventOutcome.status === "rejected") {
      const eventError = eventOutcome.error;
      const compensation = await compensateSalPaymentAfterEventFailure({
        supabase,
        workspaceId,
        progressId: paymentProgress.id,
        ledgerEntryId: data.id,
        paidAmountBefore: Number(paymentProgress.paid_amount || 0),
        paymentEntryIdBefore: paymentProgress.payment_entry_id,
        paymentAmount: amount,
      });
      const eventMessage = eventError?.message || "errore sconosciuto";
      if (compensation.status === "compensated") throw new Error("Registrazione evento rifiutata: " + eventMessage + "; pagamento compensato.");
      if (compensation.status === "concurrent-change") throw new Error("Registrazione evento rifiutata: " + eventMessage + "; SAL modificato da un pagamento concorrente. Pagamento e movimento contabile mantenuti; verifica dell'evento richiesta.");
      if (compensation.status === "ledger-delete-failed") throw new Error("Registrazione evento rifiutata: " + eventMessage + "; eliminazione movimento non confermata, pagamento SAL ripristinato. Verifica contabile richiesta.");
      if (compensation.status === "rollback-incomplete") throw new Error("Registrazione evento rifiutata: " + eventMessage + "; rollback incompleto (eliminazione movimento: " + compensation.deleteError?.message + ", ripristino SAL: " + compensation.restoreError?.message + "). Verifica contabile urgente.");
      throw new Error("Registrazione evento rifiutata: " + eventMessage + "; rollback SAL non riuscito, movimento contabile mantenuto. " + compensation.error?.message);
    }
    setShowPayment(false);
    await load();}catch(e:any){setError(e?.message||"Impossibile registrare il pagamento.");}finally{setSaving(false);}}async function auditWork(action:string,condominiumId:string,description:string,data:any={},entityId?:string){if(!supabase)return null;const {error}=await supabase.from("condominium_audit_log").insert({workspace_id:workspaceId,condominium_id:condominiumId,entity_type:"work",entity_id:entityId||null,action,description,data});return error||null;}
async function createDeadlineActivity(w:Work){if(!supabase||!dbId)return;const due=w.expected_end_date||localISODateAfterDays(7);const {error}=await insertActivityWithUniqueLegacyId({insert:row=>supabase.from("activities").insert(row),payload:{workspace_id:workspaceId,condominium_id:dbId,title:"Scadenza lavoro: "+w.title,due_date:due,status:"Aperta",data:{title:"Scadenza lavoro: "+w.title,condominiumId:selected,dueDate:due,priority:w.priority==="Alta"?"Alta":"Media",status:"Aperta",notes:"Attività generata dalla scadenza del lavoro: "+w.title,workId:w.id}}});if(error){setError(error.message||"Impossibile creare l'attività di scadenza.");return;}alert("Attività scadenza creata.");}async function recordProgressPayment(p:WorkProgress,w:Work){if(!supabase||!dbId)return;setSaving(true);setError("");try{const d=p.progress_date||localISODate();const {data:years,error:ye}=await supabase.from("condominium_fiscal_years").select("id,start_date,end_date,status").eq("workspace_id",workspaceId).eq("condominium_id",dbId).order("start_date",{ascending:false});if(ye)throw ye;const fy=(years||[]).find((x:any)=>x.status!=="Chiuso"&&d>=x.start_date&&d<=x.end_date);if(!fy)throw new Error("Non esiste un esercizio aperto per la data del pagamento.");const amount=Number(p.paid_amount||0);if(amount<=0)throw new Error("Il SAL non contiene un importo pagato.");if(p.ledger_entry_id){alert("Questo pagamento è già collegato alla Contabilità.");return;}const {data,error}=await supabase.from("condominium_ledger_entries").insert({workspace_id:workspaceId,condominium_id:dbId,fiscal_year_id:fy.id,entry_date:d,direction:"Uscita",category:"SAL",description:w.title+" · SAL "+p.progress_no,amount,payment_status:"Pagato",due_date:d,supplier_id:w.supplier_id||null,notes:"Pagamento collegato al SAL "+p.progress_no,data:{work_id:w.id,work_progress_id:p.id,source:"SAL"}}).select("id").single();if(error)throw error;const {data:linkedSal,error:ue}=await supabase.from("condominium_work_progress").update({ledger_entry_id:data.id,status:"Pagato"}).eq("id",p.id).eq("workspace_id",workspaceId).is("ledger_entry_id",null).select("id").maybeSingle();if(ue||!linkedSal){const linkFailure=ue?.message||"SAL già collegato da un pagamento concorrente.";const {data:rollbackLedgerDeleted,error:rollbackLedgerError}=await supabase.from("condominium_ledger_entries").delete().eq("id",data.id).eq("workspace_id",workspaceId).select("id").maybeSingle();if(rollbackLedgerError||!rollbackLedgerDeleted)throw new Error("Collegamento SAL fallito: "+linkFailure+"; rollback del movimento contabile non confermato: "+(rollbackLedgerError?.message||"nessuna riga eliminata"));throw new Error("Collegamento SAL fallito: "+linkFailure+"; movimento contabile compensato.");}await load();alert("Pagamento SAL registrato in Contabilità.");}catch(e:any){setError(e?.message||"Impossibile registrare il pagamento SAL.");}finally{setSaving(false);}}async function saveProgress(e:React.FormEvent){
    e.preventDefault();
    if(!supabase||!dbId||!progressWork)return;
    setSaving(true);
    setError("");
    try{
      const current=progress.filter(x=>x.work_id===progressWork.id);
      const maxNo=Math.max(0,...current.map(x=>x.progress_no));
      const no=Math.max(1,Number(progressForm.progress_no)||maxNo+1);
      if(current.some(x=>x.work_id===progressWork.id&&x.progress_no===no)){
        throw new Error("Esiste già un SAL con questo numero per l'intervento.");
      }
      const progressDate=progressForm.progress_date||localISODate();
      const percentage=progressForm.percentage;
      const validatedSequence=validateWorkProgressSequence({
        rows:current,
        progressNo:no,
        progressDate,
        percentage,
        workStartDate:progressWork.start_date,
        expectedEndDate:progressWork.expected_end_date,
        isNew:true,
      });
      const amount=Number(progressForm.amount)||0;
      const paidAmount=Number(progressForm.paid_amount)||0;
      if(amount<0||paidAmount<0)throw new Error("Importi SAL e pagati non possono essere negativi.");
      if(paidAmount>amount+0.005)throw new Error("L'importo pagato non può superare l'importo del SAL.");
      const approved=Number(progressWork.approved_amount||0);
      const cumulativeAmount=current.reduce((s,x)=>s+Number(x.amount||0),0)+amount;
      if(approved>0&&cumulativeAmount>approved+0.005)throw new Error("Il totale dei SAL supera l'importo approvato del lavoro.");
      await insertWorkProgressRecord({
        supabase,
        payload:{
          workspace_id:workspaceId,
          condominium_id:dbId,
          work_id:progressWork.id,
          progress_no:validatedSequence.progressNo,
          progress_date:validatedSequence.progressDate,
          title:progressForm.title.trim()||"SAL "+no,
          status:progressForm.status,
          percentage:validatedSequence.percentage,
          amount,
          paid_amount:paidAmount,
          notes:progressForm.notes.trim()
        }
      });
      setShowProgress(false);
      await load();
    }catch(e:any){
      setError(e?.message||"Impossibile salvare il SAL.");
    }finally{
      setSaving(false);
    }
  }
 async function saveWorkExpense(e:React.FormEvent){e.preventDefault();if(!supabase||!dbId||!expenseWork)return;setSaving(true);setError("");try{const {data:sessionData,error:sessionError}=await supabase.auth.getSession();if(sessionError)throw sessionError;const userId=sessionData.session?.user?.id;if(!userId)throw new Error("Sessione autenticata non disponibile: spesa non registrata.");const requestKey=workspaceId+":"+userId+":"+dbId+":"+expenseWork.id;const pendingRequest=readPendingWorkExpenseRequest({pending:pendingWorkExpenseRequests.current,key:requestKey});const d=expenseForm.entry_date||pendingRequest?.entryDate||localISODate();const amount=Number(expenseForm.amount);if(!Number.isFinite(amount)||amount<=0)throw new Error("L'importo della spesa deve essere maggiore di zero.");const {data:years,error:ye}=await supabase.from("condominium_fiscal_years").select("id,start_date,end_date,status").eq("workspace_id",workspaceId).eq("condominium_id",dbId).order("start_date",{ascending:false});if(ye)throw ye;const fy=(years||[]).find((x:any)=>x.status!=="Chiuso"&&d>=x.start_date&&d<=x.end_date);if(!fy)throw new Error("Non esiste un esercizio aperto per la data indicata.");const payload={workspace_id:workspaceId,condominium_id:dbId,fiscal_year_id:fy.id,entry_date:d,direction:"Uscita",category:expenseForm.category,description:expenseForm.description.trim()||expenseWork.title,amount,payment_status:expenseForm.payment_status,due_date:expenseForm.due_date||d,supplier_id:expenseWork.supplier_id||null,notes:expenseForm.notes.trim(),data:{work_id:expenseWork.id,source:"Manutenzioni e lavori"}};const request=await getOrCreateWorkExpenseRequest({pending:pendingWorkExpenseRequests.current,key:requestKey,payload});const ledgerPayload={...payload,id:request.id,data:{...payload.data,work_expense_request_id:request.id}};const outcome=await insertWorkExpenseWithOutcome({requestId:request.id,payload:ledgerPayload,write:()=>supabase.from("condominium_ledger_entries").insert(ledgerPayload).select("*").single(),read:()=>supabase.from("condominium_ledger_entries").select("*").eq("id",request.id).eq("workspace_id",workspaceId).eq("condominium_id",dbId).maybeSingle()});if(outcome.status==="unknown")throw new Error("Esito del salvataggio non confermato. Non modificare la spesa; riprova con gli stessi dati per riconciliare il movimento contabile.");if(outcome.status==="conflict")throw new Error("Identificativo della spesa già associato a dati diversi. Verifica la Contabilità prima di riprovare.");if(outcome.status==="rejected"){const cleared=clearWorkExpenseRequest({pending:pendingWorkExpenseRequests.current,key:requestKey,id:request.id});if(!cleared)throw new Error("Il database ha rifiutato la spesa, ma il token di sessione non è stato rimosso. Chiudi questa scheda prima di avviare un nuovo tentativo.");throw outcome.error||new Error("Il database ha rifiutato la registrazione della spesa.");}const cleared=clearWorkExpenseRequest({pending:pendingWorkExpenseRequests.current,key:requestKey,id:request.id});setShowExpense(false);setExpenseWork(null);alert(cleared?"Spesa registrata in Contabilità.":"Spesa registrata in Contabilità, ma il token di sessione non è stato rimosso. Chiudi questa scheda prima di registrare una nuova spesa per lo stesso intervento.");}catch(e:any){setError(e?.message||"Impossibile registrare la spesa del lavoro.");}finally{setSaving(false);}} async function openWorkHistory(w:Work){if(!supabase)return;const {data,error}=await supabase.from("condominium_work_events").select("*").eq("workspace_id",workspaceId).eq("work_id",w.id).order("event_date",{ascending:false});if(error){setError(error.message||"Impossibile caricare lo storico dell’intervento.");return;}setHistoryWork(w);setHistoryEvents(data??[]);setShowHistory(true);}
async function logWorkEvent(w:Work,event_type:string,title:string,description:string,amount=0){if(!supabase||!dbId||!w.id)return;const {error}=await supabase.from("condominium_work_events").insert({workspace_id:workspaceId,condominium_id:dbId,work_id:w.id,event_type,title,description,amount,data:{source:"BETHAG"}});if(error)throw error;}
async function closeWork(w:Work){
  if(!supabase||!dbId)return;
  setError("");
  if(!canCloseWork(w.status)){
    setError("Un intervento annullato, completato o con stato non valido non può essere chiuso.");
    return;
  }
  const actualEndDate=localISODate();
  if(w.start_date&&actualEndDate<w.start_date){
    setError("Impossibile chiudere: la data di inizio dell'intervento è successiva alla data odierna.");
    return;
  }
  const ps=progress.filter(x=>x.work_id===w.id);
  const sal=ps.reduce((s,x)=>s+Number(x.amount||0),0);
  const paid=ps.reduce((s,x)=>s+Number(x.paid_amount||0),0);
  const approved=Number(w.approved_amount||0);
  if(approved>0&&sal>approved+0.005){setError("Impossibile chiudere: i SAL superano l'importo approvato.");return;}
  if(paid>sal+0.005){setError("Impossibile chiudere: i pagamenti superano i SAL.");return;}
  const unpaid=Math.max(0,sal-paid);
  if(unpaid>0.005&&!window.confirm("Restano € "+unpaid.toFixed(2)+" di SAL non pagati. Confermi comunque la chiusura?"))return;
  const {data:docs,error:de}=await supabase.from("condominium_work_documents").select("id").eq("work_id",w.id).eq("workspace_id",workspaceId).eq("condominium_id",dbId);
  if(de){setError(de.message);return;}
  if(!docs?.length&&!window.confirm("Il lavoro non ha documenti collegati. Confermi comunque la chiusura?"))return;
  if(!window.confirm("Confermi la chiusura definitiva dell'intervento?"))return;
  setSaving(true);
  try{
    const requestKey=`${workspaceId}:${dbId}:${w.id}`;
    const closureRequestId=pendingWorkClosureRequestIds.current[requestKey]||crypto.randomUUID();
    pendingWorkClosureRequestIds.current[requestKey]=closureRequestId;
    await closeWorkAtomically({
      invoke:args=>supabase.rpc("close_condominium_work_with_history",args as any),
      workspaceId,
      condominiumId:dbId,
      workId:w.id,
      closureRequestId,
      actualEndDate,
    });
    delete pendingWorkClosureRequestIds.current[requestKey];
    await load();
  }catch(e:any){
    try{await load();}catch{}
    const code=String(e?.message||"");
    if(code.includes("WORK_NOT_CLOSABLE")){delete pendingWorkClosureRequestIds.current[`${workspaceId}:${dbId}:${w.id}`];setError("L'intervento è già stato modificato o chiuso da un'altra sessione. Il registro è stato aggiornato.");}
    else if(code.includes("WORK_NOT_FOUND")){delete pendingWorkClosureRequestIds.current[`${workspaceId}:${dbId}:${w.id}`];setError("Intervento non trovato nel workspace o condominio selezionato.");}
    else if(code.includes("AUTH_REQUIRED")){delete pendingWorkClosureRequestIds.current[`${workspaceId}:${dbId}:${w.id}`];setError("Sessione non valida. Accedi nuovamente.");}
    else if(code.includes("WORK_CLOSURE_BEFORE_START_DATE")){delete pendingWorkClosureRequestIds.current[`${workspaceId}:${dbId}:${w.id}`];setError("Impossibile chiudere: la data di inizio dell'intervento è successiva alla data odierna.");}
    else setError("Esito della chiusura non confermato. Il registro è stato ricaricato: verifica lo stato dell'intervento prima di riprovare.");
  }finally{
    setSaving(false);
  }
}
async function saveWork(e:React.FormEvent){
  e.preventDefault();
  if(!supabase||!dbId||!workForm.title.trim())return;
  setSaving(true);setError("");
  let persisted=false;
  try{
    const {data:sessionData,error:sessionError}=await supabase.auth.getSession();
    const actorId=sessionData.session?.user?.id;
    if(sessionError||!actorId)throw new Error("Sessione autenticata non disponibile per salvare l'intervento.");
    const payload={
      workspace_id:workspaceId,condominium_id:dbId,...workForm,
      supplier_id:workForm.supplier_id||null,
      register_item_id:workForm.register_item_id||null,
      fund_id:workForm.fund_id||null,
      start_date:workForm.start_date||null,
      expected_end_date:workForm.expected_end_date||null,
      actual_end_date:workForm.actual_end_date||null,
      estimated_amount:Number(workForm.estimated_amount)||0,
      approved_amount:Number(workForm.approved_amount)||0,
      actual_amount:Number(workForm.actual_amount)||0,
      title:workForm.title.trim()
    };
    if(editingWork){
      if(!editingWorkScope||editingWorkScope.id!==editingWork)throw new Error("Contesto originale del lavoro non disponibile: aggiornamento interrotto.");
      assertRegisterWorkUpdateScope({
        currentWorkspaceId:workspaceId,
        currentCondominiumId:dbId,
        currentSelectedCondominium:selected,
        originalWorkspaceId:editingWorkScope.workspaceId,
        originalCondominiumId:editingWorkScope.condominiumId,
        originalSelectedCondominium:editingWorkScope.selectedCondominium,
        workId:editingWork,
        payload,
      });
    }
    const operationKey=[workspaceId,actorId,dbId,editingWork||"new"].join(":");
    const request=getOrCreateWorkSaveRequest({
      pending:pendingWorkSaveRequests.current,
      key:operationKey,
      workId:editingWork||null,
      payload,
      eventDate:localISODate()
    });
    const workId=request.workId;
    const eventType=editingWork?"Modifica":"Creazione";
    const eventPayload={
      workspace_id:workspaceId,
      condominium_id:dbId,
      work_id:workId,
      event_type:eventType,
      event_date:request.eventDate,
      title:editingWork?"Intervento modificato":"Intervento creato",
      description:workForm.title.trim(),
      amount:Number(workForm.actual_amount||workForm.approved_amount||workForm.estimated_amount||0),
      data:{source:"BETHAG",workSaveRequestId:request.eventId}
    };
    const workColumns="id,workspace_id,condominium_id,title,category,description,status,priority,supplier_id,register_item_id,fund_id,start_date,expected_end_date,actual_end_date,estimated_amount,approved_amount,actual_amount,progress_percent,notes";
    const eventColumns="id,workspace_id,condominium_id,work_id,event_type,event_date,title,description,amount,data";
    const matchesWork=(row:any)=>Object.entries(payload).every(([field,value])=>{
      const actual=row[field];
      return typeof value==="number"?Number(actual)===value:(actual??null)===(value??null);
    });
    const matchesEvent=(row:any)=>
      String(row.id||"")===request.eventId&&
      String(row.workspace_id||"")===workspaceId&&
      String(row.condominium_id||"")===dbId&&
      String(row.work_id||"")===workId&&
      row.event_type===eventPayload.event_type&&
      row.event_date===eventPayload.event_date&&
      row.title===eventPayload.title&&
      row.description===eventPayload.description&&
      Number(row.amount)===eventPayload.amount&&
      row.data?.workSaveRequestId===request.eventId;
    await saveWorkWithHistory({
      workId,
      eventId:request.eventId,
      writeWork:()=>editingWork
        ?supabase.from("condominium_works").update(payload).eq("id",workId).eq("workspace_id",editingWorkScope!.workspaceId).eq("condominium_id",editingWorkScope!.condominiumId).select(workColumns).maybeSingle()
        :supabase.from("condominium_works").insert({...payload,id:workId}).select(workColumns).single(),
      readWork:()=>supabase.from("condominium_works").select(workColumns).eq("id",workId).eq("workspace_id",workspaceId).eq("condominium_id",editingWork?editingWorkScope!.condominiumId:dbId).maybeSingle(),
      matchesWork,
      writeEvent:()=>supabase.from("condominium_work_events").insert({...eventPayload,id:request.eventId}).select(eventColumns).single(),
      readEvent:()=>supabase.from("condominium_work_events").select(eventColumns).eq("id",request.eventId).eq("workspace_id",workspaceId).eq("work_id",workId).maybeSingle(),
      matchesEvent
    });
    persisted=true;
    clearWorkSaveRequest({pending:pendingWorkSaveRequests.current,key:operationKey,workId,eventId:request.eventId});
    setEditingWork(null);setEditingWorkScope(null);setShowWorkForm(false);
    const auditError=await auditWork(editingWork?"UPDATE":"CREATE",dbId,editingWork?"Intervento modificato":"Intervento creato",{title:payload.title},workId);
    await load();
    if(auditError)setError("Intervento e cronologia salvati, ma il registro di audit non è stato aggiornato: "+(auditError.message||"errore non specificato")+". Non ripetere il salvataggio.");
  }catch(e:any){
    if(persisted){
      setError("Intervento e cronologia salvati, ma non è stato possibile completare l'aggiornamento successivo: "+(e?.message||"errore non specificato")+". Non ripetere il salvataggio.");
    }else if(e?.code==="WORK_SAVE_HISTORY_UNCONFIRMED"){
      setError("Intervento salvato, ma lo storico non è confermato. Premi di nuovo Salva senza modificare i dati: la richiesta riutilizzerà gli stessi identificativi.");
    }else if(e?.code==="WORK_SAVE_OUTCOME_UNCONFIRMED"){
      setError("Esito del salvataggio non confermato. Non creare un altro intervento: ripeti la stessa operazione.");
    }else if(e?.code==="WORK_SAVE_PENDING_DIFFERENT_PAYLOAD"){
      setError("Esiste un salvataggio precedente non confermato con dati diversi. Ripeti gli stessi dati o verifica l'intervento prima di modificarli.");
    }else{
      setError(e?.message||"Impossibile salvare il lavoro.");
    }
  }finally{setSaving(false);}
}
 async function createWorkActivity(w:Work){if(!supabase||!dbId)return;const title="Lavoro: "+w.title;const due=w.expected_end_date||w.start_date||localISODateAfterDays(7);const {error}=await insertActivityWithUniqueLegacyId({insert:row=>supabase.from("activities").insert(row),payload:{workspace_id:workspaceId,condominium_id:dbId,title,due_date:due,status:"Aperta",data:{title,condominiumId:selected,dueDate:due,priority:w.priority==="Alta"?"Alta":"Media",status:"Aperta",notes:"Attività generata dal lavoro: "+w.title}}});if(error){setError(error.message||"Impossibile creare l'attività del lavoro.");return;}alert("Attività creata.");}async function createActivity(item:RegisterItem){if(!supabase||!dbId)return;const title="Verifica: "+item.title;const due=item.expiry_date||localISODateAfterDays(7);const {error}=await insertActivityWithUniqueLegacyId({insert:row=>supabase.from("activities").insert(row),payload:{workspace_id:workspaceId,condominium_id:dbId,title,due_date:due,status:"Aperta",data:{title,condominiumId:selected,dueDate:due,priority:"Alta",status:"Aperta",notes:"Attività generata dal Registro e sicurezza: "+item.title}}});if(error){setError(error.message||"Impossibile creare l'attività di verifica.");return;}alert("Attività creata e collegata alla scadenza tecnica.");}async function remove(table:"condominium_register_items"|"condominium_works"|"condominium_suppliers",id:string,label:string){
  if(!supabase||!dbId||!window.confirm("Sei sicuro di voler cancellare "+label+"?"))return;
  setSaving(true);
  setError("");
  try{
    await deleteRegisterRecordSafely({
      table,
      id,
      workspaceId,
      condominiumId:dbId,
      deleteWork:deleteCondominiumWork,
      deleteScopedRecord:async({table:targetTable,id:targetId,workspaceId:targetWorkspaceId,condominiumId})=>{
        const {data,error}=await supabase.from(targetTable)
          .delete()
          .eq("id",targetId)
          .eq("workspace_id",targetWorkspaceId)
          .eq("condominium_id",condominiumId)
          .select("id")
          .maybeSingle();
        return {data,error};
      },
    });
    await load();
  }catch(e:any){
    setError(e?.message||"Impossibile eliminare il record selezionato.");
  }finally{
    setSaving(false);
  }
}
 if(supabase&&!contextIsLoaded){
  return <section className="page-section"><article className="card">
   <p>{loading?"Caricamento del Registro condominiale...":error||"Caricamento del Registro condominiale..."}</p>
   {!loading&&!!error&&<button className="secondary-button" type="button" onClick={()=>void load()}>Riprova</button>}
  </article></section>;
 }
 return <section className="page-section">
  <div className="page-header"><div><span className="eyebrow">Anagrafe tecnica e operativa</span><h1>Registro condominiale</h1><p>Sicurezza, impianti, scadenze tecniche, documenti operativi e fornitori collegati al condominio.</p></div></div>
  <div className="filter-bar"><label>Condominio<select value={String(selected)} onChange={e=>setSelected(e.target.value==="all"?"all":Number(e.target.value))}><option value="all">Seleziona condominio</option>{condominiums.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label></div>
  {error&&<div className="error-box" style={{margin:"15px 0",padding:"16px",border:"2px solid #b42318",borderRadius:12,background:"#fff1f2",color:"#b42318",fontSize:22,fontWeight:900,letterSpacing:".08em",textAlign:"center"}}{error}</div>}
  {dbId&&<><div className="tabs"><button className={tab==="registro"?"active":""} onClick={()=>setTab("registro")}>Sicurezza e impianti</button><button className={tab==="fornitori"?"active":""} onClick={()=>setTab("fornitori")}>Fornitori</button><button className={tab==="lavori"?"active":""} onClick={()=>setTab("lavori")}>Manutenzioni e lavori</button></div>
  {tab==="registro"&&<section className="cards-grid"><article className="card"><div className="section-heading"><div><h2>Registro tecnico</h2><p>{scopedItems.length} elementi · {expiring.length} con scadenza entro 30 giorni.</p></div>{isAdministrator&&<button className="primary-button" onClick={()=>{setEditing(null);setEditingItemScope(null);setShowItemForm(true);setForm({item_type:"Sicurezza",category:"Impianti",title:"",location:"",responsible:"",expiry_date:"",status:"Attivo",notes:"",supplier_id:"",estimated_amount:0})}}>+ Nuova voce</button>}</div>{loading?<p>Caricamento…</p>:scopedItems.length===0?<p>Nessuna voce registrata.</p>:scopedItems.map(x=><article className="row-card" key={x.id}><div><b>{x.title}</b><small>{x.item_type} · {x.category} · {x.location||"ubicazione non indicata"}</small><span>{x.status} · {x.expiry_date?"Scadenza "+x.expiry_date:"nessuna scadenza"}{x.responsible?" · "+x.responsible:""}</span>{x.notes&&<small>{x.notes}</small>}</div>{isAdministrator&&<div className="row-actions"><button className="secondary-button small" onClick={()=>createActivity(x)}>Crea attività</button><button className="secondary-button small" onClick={()=>{setEditing(x.id);setEditingItemScope({id:x.id,workspaceId,condominiumId:x.condominium_id,selectedCondominium:selected});setShowItemForm(true);setForm({item_type:x.item_type,category:x.category,title:x.title,location:x.location,responsible:x.responsible,expiry_date:x.expiry_date||"",status:x.status,notes:x.notes,supplier_id:x.supplier_id||"",estimated_amount:x.estimated_amount||0})}}>Modifica</button><button className="mini-danger" onClick={()=>remove("condominium_register_items",x.id,"la voce del registro")}>×</button></div>}</article>)}</article>
  <article className="card"><h2>Categorie consigliate</h2><p>Ascensore · antincendio · elettrico · gas · acqua · riscaldamento · cancello · autoclave · sicurezza · assicurazione.</p><div className="permission-box"><b>Scadenze</b><span>Le scadenze tecniche possono essere collegate alla gestione operativa e alle attività di BETHAG.</span></div></article></section>}
  {tab==="lavori"&&<section className="cards-grid"><article className="card"><div className="section-heading"><div><h2>Manutenzioni e lavori</h2><p>{scopedWorks.length} interventi registrati.</p></div>{isAdministrator&&<button className="primary-button" onClick={()=>{setEditingWork(null);setEditingWorkScope(null);setShowWorkForm(true)}}>+ Nuovo intervento</button>}</div>{scopedWorks.length===0?<p>Nessun intervento registrato.</p>:scopedWorks.map(w=><article className="row-card" key={w.id}><div><b>{w.title}</b><small>{w.category} · {w.status} · priorità {w.priority}</small><span>{w.start_date||"Data da programmare"}{w.expected_end_date?" → "+w.expected_end_date:""} · stimato € {Number(w.estimated_amount||0).toFixed(2)}</span>{w.description&&<small>{w.description}</small>}{w.expected_end_date&&w.status!=="Completato"&&w.status!=="Annullato"&&<button className="secondary-button small" onClick={()=>createDeadlineActivity(w)}>Crea attività scadenza</button>}{(()=>{const today=localISODate();const overdue=w.expected_end_date&&w.expected_end_date<today&&w.status!=="Completato"&&w.status!=="Annullato";const near=w.expected_end_date&&!overdue&&w.expected_end_date<=localISODateAfterDays(30)&&w.status!=="Completato"&&w.status!=="Annullato";return (overdue||near)?<div className="work-deadline-alert"><b>{overdue?"INTERVENTO IN RITARDO":"Scadenza entro 30 giorni"}</b><span>Fine prevista: {w.expected_end_date}</span></div>:null})()}{(()=>{const ps=progress.filter(x=>x.work_id===w.id).sort((a,b)=>String(a.progress_date).localeCompare(String(b.progress_date)));return ps.length?<div className="work-timeline"><b>Cronologia SAL</b>{ps.map(p=><div key={p.id}><span>{p.progress_date} · SAL {p.progress_no}</span><span>{p.status} · {Number(p.percentage||0)}% · € {Number(p.amount||0).toFixed(2)}</span></div>)}</div>:null})()}{(()=>{const ps=progress.filter(x=>x.work_id===w.id);const sal=ps.reduce((s,x)=>s+Number(x.amount||0),0);const paidSal=ps.reduce((s,x)=>s+Number(x.paid_amount||0),0);const approved=Number(w.approved_amount||0);const actual=Number(w.actual_amount||0);const fund=w.fund_id?funds.find(x=>x.id===w.fund_id):null;const fundAvailable=fund?Math.max(0,Number(fund.allocated_amount||0)-Number(fund.used_amount||0)):null;const budgetResidual=approved-sal;const unaccounted=Math.max(0,paidSal-actual);const balanced=Math.abs(budgetResidual)<=0.01&&unaccounted<=0.01&&(fundAvailable===null||sal<=Number(fund.allocated_amount||0)+0.01);return <div className="work-reconciliation"><b>Quadratura {balanced?"OK":"DA VERIFICARE"}</b><span>{approved<=0?"Budget non definito":budgetResidual>=-0.01?"Entro budget":"Oltre budget"}</span><span>Approvato € {approved.toFixed(2)}</span><span>SAL € {sal.toFixed(2)}</span><span>Pagato SAL € {paidSal.toFixed(2)}</span><span>Spesa effettiva € {actual.toFixed(2)}</span><span>Residuo approvato € {budgetResidual.toFixed(2)}</span>{fund&&<span>Fondo disponibile € {Number(fundAvailable).toFixed(2)}</span>}</div>})()}{progress.filter(x=>x.work_id===w.id).length>0&&<div className="work-sal-list">{progress.filter(x=>x.work_id===w.id).map(p=><div key={p.id}><span>SAL {p.progress_no} · € {Number(p.amount||0).toFixed(2)} · pagato € {Number(p.paid_amount||0).toFixed(2)}</span>{isAdministrator&&<button className="secondary-button small" onClick={()=>{if(p.ledger_entry_id){alert("Pagamento già contabilizzato.");return;}if(window.confirm("Registrare in Contabilità l'importo pagato di questo SAL?"))recordProgressPayment(p,w)}}>{p.ledger_entry_id?"Contabilizzato":"Registra pagamento"}</button>}</div>)}</div>}{w.fund_id&&<small>Fondo: {funds.find(x=>x.id===w.fund_id)?.name||"—"} · avanzamento {Number(w.progress_percent||0)}%</small>}{(()=>{const ps=progress.filter(x=>x.work_id===w.id);const sal=ps.reduce((s,x)=>s+Number(x.amount||0),0);const paid=ps.reduce((s,x)=>s+Number(x.paid_amount||0),0);const approved=Number(w.approved_amount||0);const residual=Math.max(0,approved-sal);const salResidual=Math.max(0,sal-paid);const variance=Number(w.actual_amount||0)-approved;const anomaly=(approved>0&&sal>approved+0.005)||(paid>sal+0.005)||(Number(w.actual_amount||0)>0&&approved>0&&Number(w.actual_amount||0)>approved+0.005);return <div className="work-financial-summary"><span>Approvato <b>€ {approved.toFixed(2)}</b></span><span>SAL <b>€ {sal.toFixed(2)}</b></span><span>Pagato <b>€ {paid.toFixed(2)}</b></span><span>Residuo SAL <b>€ {salResidual.toFixed(2)}</b></span><span>Residuo approvato <b>€ {residual.toFixed(2)}</b></span><span>Scostamento <b>€ {variance.toFixed(2)}</b></span>{anomaly&&<strong className="warning-text">⚠ Verificare quadratura economica</strong>}</div>})()}</div>{isAdministrator&&<div className="row-actions"><button className="secondary-button small" onClick={()=>openWorkHistory(w)}>Storico</button><button className="secondary-button small" onClick={()=>createWorkActivity(w)}>Crea attività</button>{canCloseWork(w.status)&&<button className="secondary-button small" onClick={()=>closeWork(w)}>Chiudi lavoro</button>}<button className="secondary-button small" onClick={()=>{setPaymentWork(w);const ps=progress.filter(x=>x.work_id===w.id);const p=ps[ps.length-1];if(!p){alert("Registra prima un SAL.");return;}setPaymentProgress(p);setPaymentForm({entry_date:localISODate(),amount:Math.max(0,Number(p.amount||0)-Number(p.paid_amount||0)),notes:"Pagamento collegato al SAL "+p.progress_no});setShowPayment(true)}}>Registra pagamento</button><button className="secondary-button small" onClick={()=>{setProgressWork(w);const n=Math.max(0,...progress.filter(x=>x.work_id===w.id).map(x=>x.progress_no))+1;setProgressForm({progress_no:n,progress_date:localISODate(),title:"SAL "+n,status:"Presentato",percentage:0,amount:0,paid_amount:0,notes:""});setShowProgress(true)}}>Nuovo SAL</button><button className="secondary-button small" onClick={()=>openWorkDocuments(w)}>Documenti</button><button className="secondary-button small" onClick={()=>{setExpenseWork(w);setExpenseForm({entry_date:localISODate(),due_date:w.expected_end_date||"",category:w.category,description:w.title,amount:Number(w.actual_amount||w.approved_amount||w.estimated_amount||0),payment_status:"Da pagare",notes:"Spesa generata dal lavoro: "+w.title});setShowExpense(true)}}>Registra spesa</button><button className="secondary-button small" onClick={()=>{setEditingWork(w.id);setEditingWorkScope({id:w.id,workspaceId,condominiumId:w.condominium_id,selectedCondominium:selected});setWorkForm({title:w.title,category:w.category,description:w.description,status:w.status,priority:w.priority,supplier_id:w.supplier_id||"",register_item_id:w.register_item_id||"",fund_id:w.fund_id||"",start_date:w.start_date||"",expected_end_date:w.expected_end_date||"",actual_end_date:w.actual_end_date||"",estimated_amount:w.estimated_amount||0,approved_amount:w.approved_amount||0,actual_amount:w.actual_amount||0,progress_percent:w.progress_percent||0,notes:w.notes}) ;setShowWorkForm(true)}}>Modifica</button><button className="mini-danger" onClick={()=>remove("condominium_works",w.id,"l'intervento")}>×</button></div>}</article>)}</article><article className="card"><h2>Stati di avanzamento</h2><p>Da programmare → Approvato → In corso → Sospeso → Completato → Annullato.</p><div className="permission-box"><b>Collegamenti</b><span>Fornitore, voce del registro tecnico, attività e documentazione possono essere associati allo stesso intervento.</span></div></article></section>}{tab==="fornitori"&&<section className="cards-grid"><article className="card"><div className="section-heading"><div><h2>Fornitori</h2><p>Anagrafica dei soggetti che operano per il condominio.</p></div>{isAdministrator&&<button className="primary-button" onClick={()=>{setEditingSupplier(null);setEditingSupplierScope(null);setShowSupplierForm(true);setSupplierForm({business_name:"",contact_name:"",fiscal_code:"",vat_number:"",email:"",phone:"",category:"",contract_start:"",contract_end:"",notes:""})}}>+ Nuovo fornitore</button>}</div>{scopedSuppliers.map(x=><article className="row-card" key={x.id}><div><b>{x.business_name}</b><small>{x.category||"Categoria non indicata"} · {x.contact_name||"Referente non indicato"}</small><span>{x.email||""}{x.phone?" · "+x.phone:""}{x.contract_end?" · contratto fino al "+x.contract_end:""}</span></div>{isAdministrator&&<div className="row-actions"><button className="secondary-button small" onClick={()=>{setEditingSupplier(x.id);setEditingSupplierScope({id:x.id,workspaceId,condominiumId:x.condominium_id,selectedCondominium:selected});setShowSupplierForm(true);setSupplierForm({business_name:x.business_name,contact_name:x.contact_name,fiscal_code:x.fiscal_code,vat_number:x.vat_number,email:x.email,phone:x.phone,category:x.category,contract_start:x.contract_start||"",contract_end:x.contract_end||"",notes:x.notes})}}>Modifica</button><button className="mini-danger" onClick={()=>remove("condominium_suppliers",x.id,"il fornitore")}>×</button></div>}</article>)}</article></section>}
  </>}
  {isAdministrator&&showItemForm&&<div className="modal-backdrop"><form className="modal-card" onSubmit={saveItem}><h2>Modifica voce registro</h2><div className="form-grid"><label>Tipo<select value={form.item_type} onChange={e=>setForm({...form,item_type:e.target.value})}><option>Sicurezza</option><option>Impianto</option><option>Assicurazione</option><option>Adempimento</option></select></label><label>Categoria<input value={form.category} onChange={e=>setForm({...form,category:e.target.value})}/></label></div><label>Titolo<input required value={form.title} onChange={e=>setForm({...form,title:e.target.value})}/></label><div className="form-grid"><label>Ubicazione<input value={form.location} onChange={e=>setForm({...form,location:e.target.value})}/></label><label>Responsabile<input value={form.responsible} onChange={e=>setForm({...form,responsible:e.target.value})}/></label></div><div className="form-grid"><label>Scadenza<input type="date" value={form.expiry_date} onChange={e=>setForm({...form,expiry_date:e.target.value})}/></label><label>Stato<input value={form.status} onChange={e=>setForm({...form,status:e.target.value})}/></label></div><label>Fornitore<select value={form.supplier_id} onChange={e=>setForm({...form,supplier_id:e.target.value})}><option value="">Nessun fornitore</option>{scopedSuppliers.map(s=><option key={s.id} value={s.id}>{s.business_name}</option>)}</select></label><label>Importo stimato<input type="number" min="0" step="0.01" value={form.estimated_amount} onChange={e=>setForm({...form,estimated_amount:Number(e.target.value)})}/></label><label>Note<textarea value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/></label><div className="form-actions"><button type="button" className="secondary-button" onClick={()=>{setEditing(null);setEditingItemScope(null);setShowItemForm(false)}}>Annulla</button><button className="primary-button" disabled={saving}>Salva</button></div></form></div>}
  {isAdministrator&&showSupplierForm&&<div className="modal-backdrop"><form className="modal-card" onSubmit={saveSupplier}><h2>Modifica fornitore</h2><div className="form-grid"><label>Ragione sociale<input required value={supplierForm.business_name} onChange={e=>setSupplierForm({...supplierForm,business_name:e.target.value})}/></label><label>Categoria<input value={supplierForm.category} onChange={e=>setSupplierForm({...supplierForm,category:e.target.value})}/></label></div><label>Referente<input value={supplierForm.contact_name} onChange={e=>setSupplierForm({...supplierForm,contact_name:e.target.value})}/></label><div className="form-grid"><label>Codice fiscale<input value={supplierForm.fiscal_code} onChange={e=>setSupplierForm({...supplierForm,fiscal_code:e.target.value})}/></label><label>Partita IVA<input value={supplierForm.vat_number} onChange={e=>setSupplierForm({...supplierForm,vat_number:e.target.value})}/></label></div><div className="form-grid"><label>Email<input type="email" value={supplierForm.email} onChange={e=>setSupplierForm({...supplierForm,email:e.target.value})}/></label><label>Telefono<input value={supplierForm.phone} onChange={e=>setSupplierForm({...supplierForm,phone:e.target.value})}/></label></div><div className="form-grid"><label>Inizio contratto<input type="date" value={supplierForm.contract_start} onChange={e=>setSupplierForm({...supplierForm,contract_start:e.target.value})}/></label><label>Fine contratto<input type="date" value={supplierForm.contract_end} onChange={e=>setSupplierForm({...supplierForm,contract_end:e.target.value})}/></label></div><label>Note<textarea value={supplierForm.notes} onChange={e=>setSupplierForm({...supplierForm,notes:e.target.value})}/></label><div className="form-actions"><button type="button" className="secondary-button" onClick={()=>{setEditingSupplier(null);setEditingSupplierScope(null);setShowSupplierForm(false)}}>Annulla</button><button className="primary-button" disabled={saving}>Salva</button></div></form></div>}
 {isAdministrator&&showHistory&&historyWork&&<div className="modal-backdrop"><div className="modal-card"><h2>Storico · {historyWork.title}</h2>{historyEvents.length===0?<p>Nessun evento registrato.</p>:historyEvents.map((ev:any)=><div className="row-card" key={ev.id}><b>{ev.title}</b><small>{ev.event_type} · {new Date(ev.event_date).toLocaleString("it-IT")}</small><span>{ev.description}</span>{Number(ev.amount)>0&&<span>€ {Number(ev.amount).toFixed(2)}</span>}</div>)}<div className="form-actions"><button className="primary-button" onClick={()=>setShowHistory(false)}>Chiudi</button></div></div></div>}{isAdministrator&&showPayment&&paymentProgress&&paymentWork&&<div className="modal-backdrop"><form className="modal-card" onSubmit={registerProgressPayment}><h2>Pagamento SAL {paymentProgress.progress_no}</h2><p>{paymentWork.title}</p><label>Data pagamento<input type="date" value={paymentForm.entry_date} onChange={e=>setPaymentForm({...paymentForm,entry_date:e.target.value})}/></label><label>Importo<input required type="number" min="0.01" step=".01" value={paymentForm.amount} onChange={e=>setPaymentForm({...paymentForm,amount:Number(e.target.value)})}/></label><label>Note<textarea value={paymentForm.notes} onChange={e=>setPaymentForm({...paymentForm,notes:e.target.value})}/></label><div className="form-actions"><button type="button" className="secondary-button" onClick={()=>setShowPayment(false)}>Annulla</button><button className="primary-button" disabled={saving}>Conferma pagamento</button></div></form></div>}{isAdministrator&&showProgress&&progressWork&&<div className="modal-backdrop"><form className="modal-card" onSubmit={saveProgress}><h2>Nuovo SAL · {progressWork.title}</h2><div className="form-grid"><label>N. SAL<input type="number" min="1" value={progressForm.progress_no} onChange={e=>setProgressForm({...progressForm,progress_no:Number(e.target.value)})}/></label><label>Data<input type="date" value={progressForm.progress_date} onChange={e=>setProgressForm({...progressForm,progress_date:e.target.value})}/></label></div><div className="form-grid"><label>Percentuale<input type="number" min="0" max="100" step="1" value={progressForm.percentage} onChange={e=>setProgressForm({...progressForm,percentage:e.target.value})}/></label><label>Importo SAL<input type="number" min="0" step=".01" value={progressForm.amount} onChange={e=>setProgressForm({...progressForm,amount:Number(e.target.value)})}/></label></div><label>Importo pagato<input type="number" min="0" step=".01" value={progressForm.paid_amount} onChange={e=>setProgressForm({...progressForm,paid_amount:Number(e.target.value)})}/></label><label>Stato<select value={progressForm.status} onChange={e=>setProgressForm({...progressForm,status:e.target.value})}><option>Presentato</option><option>Verificato</option><option>Approvato</option><option>Pagato</option><option>Contestato</option></select></label><label>Titolo<input value={progressForm.title} onChange={e=>setProgressForm({...progressForm,title:e.target.value})}/></label><label>Note<textarea value={progressForm.notes} onChange={e=>setProgressForm({...progressForm,notes:e.target.value})}/></label><div className="form-actions"><button type="button" className="secondary-button" onClick={()=>setShowProgress(false)}>Annulla</button><button className="primary-button" disabled={saving}>Salva SAL</button></div></form></div>}{isAdministrator&&showDocuments&&documentWork&&<div className="modal-backdrop"><div className="modal-card"><h2>Documenti · {documentWork.title}</h2><p>Seleziona i documenti già presenti nell’archivio BETHAG.</p><div className="check-list">{documents.filter(d=>d.condominiumId===dbId).map(d=><label key={d.id}><input type="checkbox" checked={linkedDocumentIds.includes(d.id)} onChange={e=>setLinkedDocumentIds(v=>e.target.checked?[...v,d.id]:v.filter(x=>x!==d.id))}/><span>{d.name} · {d.category}</span></label>)}</div><div className="form-actions"><button className="secondary-button" onClick={()=>setShowDocuments(false)}>Annulla</button><button className="primary-button" disabled={saving} onClick={saveWorkDocuments}>Salva collegamenti</button></div></div></div>}{isAdministrator&&showExpense&&expenseWork&&<div className="modal-backdrop"><form className="modal-card" onSubmit={saveWorkExpense}><h2>Registra spesa</h2><p>{expenseWork.title}</p><div className="form-grid"><label>Data<input type="date" value={expenseForm.entry_date} onChange={e=>setExpenseForm({...expenseForm,entry_date:e.target.value})}/></label><label>Scadenza<input type="date" value={expenseForm.due_date} onChange={e=>setExpenseForm({...expenseForm,due_date:e.target.value})}/></label></div><div className="form-grid"><label>Categoria<input value={expenseForm.category} onChange={e=>setExpenseForm({...expenseForm,category:e.target.value})}/></label><label>Importo<input required type="number" min="0" step=".01" value={expenseForm.amount} onChange={e=>setExpenseForm({...expenseForm,amount:Number(e.target.value)})}/></label></div><label>Stato<select value={expenseForm.payment_status} onChange={e=>setExpenseForm({...expenseForm,payment_status:e.target.value})}><option>Da pagare</option><option>Parzialmente pagato</option><option>Pagato</option></select></label><label>Descrizione<textarea value={expenseForm.description} onChange={e=>setExpenseForm({...expenseForm,description:e.target.value})}/></label><label>Note<textarea value={expenseForm.notes} onChange={e=>setExpenseForm({...expenseForm,notes:e.target.value})}/></label><div className="form-actions"><button type="button" className="secondary-button" onClick={()=>setShowExpense(false)}>Annulla</button><button className="primary-button" disabled={saving}>Conferma spesa</button></div></form></div>}{isAdministrator&&showWorkForm&&<div className="modal-backdrop"><form className="modal-card" onSubmit={saveWork}><h2>{editingWork?"Modifica intervento":"Nuovo intervento"}</h2><div className="form-grid"><label>Titolo<input required value={workForm.title} onChange={e=>setWorkForm({...workForm,title:e.target.value})}/></label><label>Categoria<input value={workForm.category} onChange={e=>setWorkForm({...workForm,category:e.target.value})}/></label></div><label>Descrizione<textarea value={workForm.description} onChange={e=>setWorkForm({...workForm,description:e.target.value})}/></label><div className="form-grid"><label>Stato<select value={workForm.status} onChange={e=>setWorkForm({...workForm,status:e.target.value})}><option>Da programmare</option><option>Approvato</option><option>In corso</option><option>Sospeso</option><option>Completato</option><option>Annullato</option></select></label><label>Priorità<select value={workForm.priority} onChange={e=>setWorkForm({...workForm,priority:e.target.value})}><option>Bassa</option><option>Media</option><option>Alta</option></select></label></div><div className="form-grid"><label>Fornitore<select value={workForm.supplier_id} onChange={e=>setWorkForm({...workForm,supplier_id:e.target.value})}><option value="">Nessuno</option>{scopedSuppliers.map(s=><option key={s.id} value={s.id}>{s.business_name}</option>)}</select></label><label>Voce registro<select value={workForm.register_item_id} onChange={e=>setWorkForm({...workForm,register_item_id:e.target.value})}><option value="">Nessuna</option>{scopedItems.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}</select></label></div><div className="form-grid"><label>Inizio<input type="date" value={workForm.start_date} onChange={e=>setWorkForm({...workForm,start_date:e.target.value})}/></label><label>Fine prevista<input type="date" value={workForm.expected_end_date} onChange={e=>setWorkForm({...workForm,expected_end_date:e.target.value})}/></label></div><div className="form-grid"><label>Importo stimato<input type="number" min="0" step=".01" value={workForm.estimated_amount} onChange={e=>setWorkForm({...workForm,estimated_amount:Number(e.target.value)})}/></label><label>Importo approvato<input type="number" min="0" step=".01" value={workForm.approved_amount} onChange={e=>setWorkForm({...workForm,approved_amount:Number(e.target.value)})}/></label></div><label>Avanzamento %<input type="number" min="0" max="100" step="1" value={workForm.progress_percent} onChange={e=>setWorkForm({...workForm,progress_percent:Math.min(100,Math.max(0,Number(e.target.value)))})}/></label><label>Importo effettivo<input type="number" min="0" step=".01" value={workForm.actual_amount} onChange={e=>setWorkForm({...workForm,actual_amount:Number(e.target.value)})}/></label><label>Note<textarea value={workForm.notes} onChange={e=>setWorkForm({...workForm,notes:e.target.value})}/></label><div className="form-actions"><button type="button" className="secondary-button" onClick={()=>{setEditingWork(null);setEditingWorkScope(null);setShowWorkForm(false)}}>Annulla</button><button className="primary-button" disabled={saving}>Salva</button></div></form></div>}</section>
}
