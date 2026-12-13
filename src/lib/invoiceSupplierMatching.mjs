import { normalizeInvoiceMatchText } from "./invoiceMatchNormalization.mjs";

export function resolveInvoiceSupplierMatch({ supplierRows, supplierName, supplierVatNumber }) {
  const rows = Array.isArray(supplierRows) ? supplierRows : [];
  const normalizeTaxId = (value) => String(value ?? "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  const targetVat = normalizeTaxId(supplierVatNumber);
  const targetName = normalizeInvoiceMatchText(String(supplierName ?? ""));

  if (targetVat) {
    const byVatMatches = rows.filter((item) => {
      const data = item?.data && typeof item.data === "object" ? item.data : {};
      const candidateVat = normalizeTaxId(data.vatNumber ?? data.partitaIva ?? data.vat ?? data.supplierVatNumber ?? data.piva);
      return candidateVat && candidateVat === targetVat;
    });
    if (byVatMatches.length > 1) {
      throw new Error(`La partita IVA ${targetVat} risulta associata a più fornitori. Seleziona manualmente il fornitore prima di confermare la fattura.`);
    }
    if (byVatMatches.length === 1) return byVatMatches[0]?.id ?? null;
  }

  if (!targetName) return null;
  const exactMatches = rows.filter((item) => normalizeInvoiceMatchText(String(item?.name ?? "")) === targetName);
  if (exactMatches.length > 1) {
    throw new Error(`Il nome del fornitore "${supplierName}" corrisponde a più anagrafiche esatte. Seleziona manualmente il fornitore corretto prima di confermare la fattura.`);
  }
  const exact = exactMatches[0] ?? null;
  const exactNameHasConflictingVat = Boolean(exact && targetVat && (() => {
    const data = exact.data && typeof exact.data === "object" ? exact.data : {};
    const exactVat = normalizeTaxId(data.vatNumber ?? data.partitaIva ?? data.vat ?? data.supplierVatNumber ?? data.piva);
    return exactVat && exactVat !== targetVat;
  })());
  if (exactNameHasConflictingVat) {
    throw new Error(`La partita IVA rilevata (${targetVat}) non coincide con quella del fornitore "${exact.name}". Verifica il fornitore prima di confermare la fattura.`);
  }

  const containedMatches = exact ? [exact] : rows.filter((item) => {
    const candidate = normalizeInvoiceMatchText(String(item?.name ?? ""));
    return candidate && targetName && (candidate.includes(targetName) || targetName.includes(candidate));
  });
  if (!exact && containedMatches.length > 1) {
    throw new Error(`Il nome del fornitore "${supplierName}" corrisponde a più anagrafiche. Seleziona manualmente il fornitore corretto prima di confermare la fattura.`);
  }
  return containedMatches[0]?.id ?? null;
}


export async function loadInvoiceSupplierRows(client, workspaceId, condominiumId) {
  if (!workspaceId || !condominiumId) throw new Error("Workspace e condominio sono obbligatori per la ricerca del fornitore.");
  const rows = [];
  const scope = `condominium_id.eq.${condominiumId},condominium_id.is.null`;
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await client
      .from("suppliers")
      .select("id,name,data,condominium_id")
      .eq("workspace_id", workspaceId)
      .or(scope)
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error("Pagina fornitori non valida: risposta senza array di righe.");
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}
