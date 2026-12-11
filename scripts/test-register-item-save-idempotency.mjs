import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { saveRegisterItem } from "../src/lib/registerItemSave.mjs";
function memoryStorage(){const values=new Map();return{values,getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key)};}
const payload={workspace_id:"workspace-1",condominium_id:"condominium-1",item_type:"Sicurezza",category:"Impianti",title:"Verifica ascensore",location:"Scala A",responsible:"Tecnico",expiry_date:"2027-01-31",status:"Attivo",notes:"Controllo annuale",supplier_id:null,estimated_amount:125};
const storage=memoryStorage(),rows=new Map(),id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let writes=0,reads=0,loseResponse=true;
const client={auth:{async getSession(){return{data:{session:{user:{id:"user-1"}}},error:null};}},from(table){
  assert.equal(table,"condominium_register_items");
  let inserted=null,readId=null,workspace=null,condominium=null;
  const query={
    insert(row){inserted=row;return query;},select(){return query;},
    eq(field,value){if(field==="id")readId=value;if(field==="workspace_id")workspace=value;if(field==="condominium_id")condominium=value;return query;},
    async maybeSingle(){
      if(inserted){writes++;if(loseResponse){loseResponse=false;rows.set(inserted.id,{...inserted});return{data:null,error:Object.assign(new Error("response lost after commit"),{status:408})};}return{data:null,error:{code:"23505"}};}
      reads++;if(reads<=2)return{data:null,error:null};
      const row=rows.get(readId);return{data:row&&row.workspace_id===workspace&&row.condominium_id===condominium?{...row}:null,error:null};
    }
  };return query;
}};
const args={client,workspaceId:"workspace-1",condominiumId:"condominium-1",payload,storage,createId:()=>id};
await assert.rejects(()=>saveRegisterItem(args),error=>error.code==="REGISTER_ITEM_OUTCOME_UNKNOWN");
assert.equal(rows.size,1);assert.equal(storage.values.size,1);
await assert.rejects(()=>saveRegisterItem({...args,payload:{...payload,title:"Altro intervento"}}),error=>error.code==="REGISTER_ITEM_DIFFERENT_PAYLOAD");
assert.equal(writes,1,"changed payload must not issue another insert");
await assert.rejects(()=>saveRegisterItem({...args,createId:()=>{throw new Error("retry must reuse UUID");}}),error=>error.code==="REGISTER_ITEM_OUTCOME_UNKNOWN");
assert.equal(rows.size,1);assert.equal(writes,2);assert.equal(storage.values.size,1,"unique conflict plus stale reconciliation must retain the pending token");
const result=await saveRegisterItem({...args,createId:()=>{throw new Error("retry must reuse UUID");}});
assert.equal(result.status,"persisted");assert.equal(result.reconciled,true);assert.equal(rows.size,1);assert.equal(writes,3);assert.equal(storage.values.size,0);
const source=await readFile(new URL("../src/RegisterPage.tsx",import.meta.url),"utf8");
assert.ok(source.includes('import { getRegisterItemRequestStorage, saveRegisterItem } from "./lib/registerItemSave.mjs";'));
const start=source.indexOf("async function saveItem"),end=source.indexOf("async function saveSupplier",start);
assert.ok(start>=0&&end>start);const handler=source.slice(start,end);
assert.ok(handler.includes("saveRegisterItem("));assert.ok(handler.includes("updateRegisterItemWithinScope("));assert.ok(!handler.includes('.insert(payload)'));
const pkg=JSON.parse(await readFile(new URL("../package.json",import.meta.url),"utf8"));
assert.equal(pkg.scripts.test.split("test-register-item-save-idempotency.mjs").length-1,1);
console.log("PASS Register item idempotency: committed insert/lost response, stale reconciliation, same-ID retry, changed-payload rejection and update-path preservation.");
