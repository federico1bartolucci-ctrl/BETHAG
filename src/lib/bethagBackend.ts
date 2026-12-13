import { validateWorkProgressSequence } from "./workProgressSequence.mjs";
import { supabase } from "./supabase";
import { ensureInvoiceLinkedWorkEvent } from "./invoiceWorkEventRecovery.mjs";
import { runWithTemporaryStorageCleanup } from "./temporaryStorageCleanup.mjs";
import { uploadTemporaryStorageFiles, assertTemporaryStorageRemoval } from "./temporaryStorageUpload.mjs";
import { persistDocumentRecordWithVerification } from "./documentSaveFlow.mjs";
import { updateDocumentRecordIfStorageVersionMatches } from "./documentRecordCompareAndSwap.mjs";
import { readStorageRetryAfter } from "./storageRetryAfterBridge.mjs";
import { normalizeOptionalOwnershipShare } from "./memberTransferOwnershipShare.mjs";
import { parseInvoiceDate } from "./invoiceDate.mjs";
import { normalizeInvoiceMatchText } from "./invoiceMatchNormalization.mjs";
import { resolveInvoiceSupplierMatch } from "./invoiceSupplierMatching.mjs";
import { resolveActiveWorkspaceId } from "./preferredWorkspaceResolution.mjs";
import { loadExistingCondominiumUnits, requireCondominiumUnitRenameResult } from "./condominiumUnitGeneration.mjs";
import { loadCondominiumWorkReconciliationRows } from "./workReconciliationPagination.mjs";
import { parseBethagAmount as parseSharedBethagAmount } from "./parseBethagAmount.mjs";
import { loadCondominiumWorkDeletionRows } from "./workDeletionGuardPagination.mjs";
import { loadLinkedWorkLedgerRows } from "./workLedgerLinkLookup.mjs";
import { createCommittedMemberTransferOutcome } from "./memberTransferPostCommitOutcome.mjs";
import { buildMemberOwnerReferenceSaveArgs } from "./memberOwnerReferenceSync.mjs";
import { createMemberSavePartialError, resolveUniquePortalAccessId, runMemberPortalAccessSync } from "./memberSavePortalSyncOutcome.mjs";
import { restrictPortalPermissionsForMemberQualification } from "./memberPortalPermissionPolicy.mjs";
import { parseCondominiumStorageDeletionJob, drainCondominiumStorageCleanupOutbox } from "./condominiumStorageDeletion.mjs";

export type BackendState = Record<string, any[]>;

export async function getActiveWorkspaceId(userId?: string | null, preferredWorkspaceId?: string | null) {
  if (!supabase) return null;

  // Several page modules call this helper without an explicit user ID.
  // Resolve the authenticated user before querying: passing undefined to
  // PostgREST creates an invalid UUID filter and pollutes the DB logs.
  let activeUserId = typeof userId === "string" ? userId.trim() : "";
  if (!activeUserId) {
    const { data, error } = await supabase.auth.getUser();
    if (error) throw error;
    activeUserId = data.user?.id ?? "";
  }
  if (!activeUserId) return null;

  const hasPreferredWorkspace = preferredWorkspaceId !== undefined && preferredWorkspaceId !== null;
  if (hasPreferredWorkspace) {
    const requestedWorkspaceId = typeof preferredWorkspaceId === "string"
      ? preferredWorkspaceId.trim()
      : "";
    if (!requestedWorkspaceId) return null;

    const { data: preferred, error: preferredError } = await supabase
      .from("workspace_members")
      .select("workspace_id")
      .eq("user_id", activeUserId)
      .eq("workspace_id", requestedWorkspaceId)
      .eq("active", true)
      .maybeSingle();

    if (preferredError) throw preferredError;
    return resolveActiveWorkspaceId(preferredWorkspaceId, preferred, null);
  }

  const { data, error } = await supabase
    .from("workspace_members")
    .select("workspace_id")
    .eq("user_id", activeUserId)
    .eq("active", true)
    .order("workspace_id")
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return resolveActiveWorkspaceId(undefined, null, data);
}

export async function getWorkspacePlan(preferredWorkspaceId?: string | null): Promise<"free" | "plus" | "professional" | "portal" | null> {
  if (!supabase) return null;
  const workspaceId = await getActiveWorkspaceId(undefined, preferredWorkspaceId);
  if (!workspaceId) return null;

  const { data, error } = await supabase
    .from("workspaces")
    .select("plan")
    .eq("id", workspaceId)
    .maybeSingle();

  if (error) throw error;
  const plan = data?.plan;
  return plan === "free" || plan === "plus" || plan === "professional" || plan === "portal"
    ? plan
    : null;
}

export async function loadBackendState(workspaceId: string): Promise<BackendState> {
  if (!supabase) throw new Error("Supabase non configurato.");

  // PostgREST applies a default maximum row count (commonly 1,000).
  // Load every condominium explicitly: otherwise older workspaces with more
  // than one page silently lose later records on navigation/refresh.
  const condominiumRows: any[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("condominiums")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) throw error;
    const batch = data ?? [];
    condominiumRows.push(...batch);
    if (batch.length < 1000) break;
  }
  const condominiums = { data: condominiumRows, error: null };

  const client = supabase;
  const loadWorkspaceRows = async (
    table: string,
    columns = "*",
    orderBy = "created_at"
  ) => {
    const rows: any[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await client
        .from(table)
        .select(columns)
        .eq("workspace_id", workspaceId)
        .order(orderBy, { ascending: true })
        .range(offset, offset + 999);
      if (error) throw error;
      const batch = data ?? [];
      rows.push(...batch);
      if (batch.length < 1000) break;
    }
    return { data: rows, error: null };
  };
  const loadWorkspaceCondominiumMembers = async () => {
    const rows: any[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await client
        .from("condominium_members")
        .select("*, condominiums!inner(workspace_id)")
        .eq("condominiums.workspace_id", workspaceId)
        .order("created_at", { ascending: true })
        .range(offset, offset + 999);
      if (error) throw error;
      const batch = data ?? [];
      rows.push(...batch);
      if (batch.length < 1000) break;
    }
    return { data: rows, error: null };
  };

  const [
    condominiumMembers,
    condominiumUnits,
    documents,
    deadlines,
    assemblies,
    suppliers,
    activities,
    communications,
    condominiumRequests,
    condominiumWorks,
    fiscalYears,
    ledgerEntries,
    funds,
    expenseAllocations,
    taxObligations,
    legalCases,
    portalAccess,
    workspaceMembers,
    condominiumMemberTransfers,
  ] = await Promise.all([
    loadWorkspaceCondominiumMembers(),
    loadWorkspaceRows("condominium_units"),
    supabase.from("documents").select("*").eq("workspace_id", workspaceId),
    supabase.from("deadlines").select("*").eq("workspace_id", workspaceId),
    supabase.from("assemblies").select("*").eq("workspace_id", workspaceId),
    supabase.from("suppliers").select("*").eq("workspace_id", workspaceId),
    supabase.from("activities").select("*").eq("workspace_id", workspaceId),
    supabase.from("communications").select("*").eq("workspace_id", workspaceId),
    supabase.from("condominium_requests").select("*").eq("workspace_id", workspaceId),
    supabase.from("condominium_works").select("*").eq("workspace_id", workspaceId).order("created_at"),
    supabase.from("condominium_fiscal_years").select("*").eq("workspace_id", workspaceId).order("start_date"),
    supabase.from("condominium_ledger_entries").select("*").eq("workspace_id", workspaceId).order("entry_date"),
    supabase.from("condominium_funds").select("*").eq("workspace_id", workspaceId).order("created_at"),
    supabase.from("condominium_expense_allocations").select("*").eq("workspace_id", workspaceId).order("created_at"),
    supabase.from("condominium_tax_obligations").select("*").eq("workspace_id", workspaceId).order("due_date"),
    supabase.from("condominium_legal_cases").select("*").eq("workspace_id", workspaceId).order("created_at"),
    supabase.from("portal_access").select("*").eq("workspace_id", workspaceId).order("created_at"),
    supabase.from("workspace_members").select("*").eq("workspace_id", workspaceId).eq("role", "collaborator").order("created_at"),
    loadWorkspaceRows(
      "condominium_member_transfers",
      "id,condominium_id,unit_id,incoming_member_id,transfer_date,data,created_at"
    ),
  ]);

  const firstError = [
    condominiumMembers,
    condominiumUnits,
    documents,
    deadlines,
    assemblies,
    suppliers,
    activities,
    communications,
    condominiumRequests,
    condominiumWorks,
    fiscalYears,
    ledgerEntries,
    funds,
    expenseAllocations,
    taxObligations,
    legalCases,
    portalAccess,
    workspaceMembers,
    condominiumMemberTransfers,
  ].find((result) => result.error)?.error;

  if (firstError) throw firstError;

  const condominiumLegacyByDbId = new Map(
    (condominiums.data ?? []).map((row: any) => [row.id, row.legacy_id])
  );

  const transferIncomingIdentityByMemberId = new Map<string, { name: string; email: string; ownershipShare: number | null }>();
  for (const transfer of condominiumMemberTransfers.data ?? []) {
    const transferData = transfer.data && typeof transfer.data === "object" ? transfer.data : {};
    const ids = Array.isArray(transferData.incoming_member_ids) ? transferData.incoming_member_ids : [];
    const incomingMembers = Array.isArray(transferData.incoming_members) ? transferData.incoming_members : [];
    ids.forEach((memberId: any, index: number) => {
      const incoming = incomingMembers[index];
      if (!incoming || !String(memberId || "").trim()) return;
      transferIncomingIdentityByMemberId.set(String(memberId), {
        name: String(incoming.name ?? "").trim(),
        email: String(incoming.email ?? "").trim().toLowerCase(),
        ownershipShare: normalizeOptionalOwnershipShare(incoming.ownership_share),
      });
    });
    // Compatibilità con i subentri precedenti che avevano un solo incoming_member_id.
    if (transfer.incoming_member_id && !transferIncomingIdentityByMemberId.has(String(transfer.incoming_member_id))) {
      const legacyName = String(transferData.incoming_name ?? "").trim();
      if (legacyName) {
        transferIncomingIdentityByMemberId.set(String(transfer.incoming_member_id), {
          name: legacyName,
          email: String(transferData.incoming_email ?? "").trim().toLowerCase(),
          ownershipShare: normalizeOptionalOwnershipShare(transferData.incoming_share),
        });
      }
    }
  }

  const mappedCondominiumMembers = (condominiumMembers.data ?? []).map((row: any) => {
    // I millesimi appartengono esclusivamente all'unità immobiliare.
    // Eliminiamo anche eventuali valori legacy rimasti nel JSON del condòmino,
    // così un vecchio record non può farli riapparire nella scheda persona.
    const { millesimi: _legacyMillesimi, ...memberData } = row.data ?? {};
    const identity = transferIncomingIdentityByMemberId.get(String(row.id));
    const storedName = String(row.name ?? "").trim();
    const fallbackName = String(memberData.name ?? memberData.fullName ?? memberData.full_name ?? "").trim();
    const resolvedName =
      (storedName && !["condòmino", "condomino"].includes(storedName.toLowerCase()) ? storedName : "") ||
      (identity?.name ?? "") ||
      fallbackName ||
      (String(memberData.incoming_name ?? "").trim() || "");
    const resolvedEmail = String(row.email ?? memberData.email ?? identity?.email ?? "").trim().toLowerCase();
    const existingFirstName = String(memberData.firstName ?? memberData.first_name ?? "").trim();
    const existingLastName = String(memberData.lastName ?? memberData.last_name ?? "").trim();
    const nameParts = resolvedName.split(/\s+/).filter(Boolean);
    const resolvedFirstName = existingFirstName || (nameParts.length > 1 ? nameParts.slice(0, -1).join(" ") : (nameParts[0] ?? ""));
    const resolvedLastName = existingLastName || (nameParts.length > 1 ? nameParts[nameParts.length - 1] : "");
    return {
      ...memberData,
      id: row.legacy_id,
      name: resolvedName || storedName || "Condòmino",
      firstName: resolvedFirstName,
      lastName: resolvedLastName,
      email: resolvedEmail,
      ownershipShare: identity?.ownershipShare ?? memberData.ownership_share ?? memberData.ownershipShare,
      data: {
        ...memberData,
        name: resolvedName || storedName || "Condòmino",
        firstName: resolvedFirstName,
        lastName: resolvedLastName,
        email: resolvedEmail,
      },
      condominiumId:
        condominiumLegacyByDbId.get(row.condominium_id) ??
        row.data?.condominiumId ??
        null,
      unitId: row.unit_id ?? row.data?.unitId ?? "",
      // Le colonne strutturate sono la fonte di verità per lo stato attivo.
      // Il campo data.active è legacy e non deve nascondere lo storico.
      active: row.active ?? true,
      currentOwner: row.data?.current_owner !== false,
      positionStatus: row.data?.position_status ?? "Attivo",
    };
  });

  const ownerIdsByUnit = new Map<string, number[]>();
  mappedCondominiumMembers.forEach((member: any) => {
    // La colonna tecnica role identifica il ruolo di accesso al portale
    // (es. resident), mentre la qualifica condominiale è conservata nel
    // JSON anagrafico. I proprietari devono quindi essere ricavati dalla
    // qualifica condominiale, altrimenti un refresh può perdere i proprietari
    // associati all'unità.
    const condominiumRole = String(member.data?.role ?? member.role ?? "").trim();
    if (condominiumRole !== "Proprietario" || member.currentOwner === false || member.positionStatus === "In chiusura" || !member.unitId) return;
    const current = ownerIdsByUnit.get(String(member.unitId)) ?? [];
    if (!current.includes(member.id)) current.push(member.id);
    ownerIdsByUnit.set(String(member.unitId), current);
  });

  const condominiumSupplierLegacyByDbId = new Map<string, number>();
  const { data: condominiumSuppliersForWorks, error: condominiumSuppliersForWorksError } = await supabase
    .from("condominium_suppliers")
    .select("id,condominium_id,business_name,data")
    .eq("workspace_id", workspaceId);
  if (condominiumSuppliersForWorksError) throw condominiumSuppliersForWorksError;

  (condominiumSuppliersForWorks ?? []).forEach((supplier: any) => {
    const storedLegacyId = Number(supplier.data?.legacySupplierId ?? supplier.data?.supplierId);
    if (Number.isFinite(storedLegacyId) && storedLegacyId > 0) {
      condominiumSupplierLegacyByDbId.set(String(supplier.id), storedLegacyId);
    }
  });

  const mappedCondominiumUnits = (condominiumUnits.data ?? []).map((row: any) => {
    const storedOwnerIds = Array.isArray(row.data?.ownerMemberIds) ? row.data.ownerMemberIds : [];
    const linkedOwnerIds = ownerIdsByUnit.get(String(row.id)) ?? [];
    return {
      ...row.data,
      id: row.id,
      condominiumId: condominiumLegacyByDbId.get(row.condominium_id) ?? row.data?.condominiumId ?? null,
      // Lo stato strutturato del ciclo di vita prevale sui campi legacy nel JSON.
      // Le unità storiche restano disponibili per la genealogia, ma non sono attive.
      lifecycleStatus: row.lifecycle_status ?? row.data?.lifecycleStatus ?? "Attiva",
      lifecycleEffectiveDate: row.lifecycle_effective_date ?? row.data?.lifecycleEffectiveDate ?? null,
      supersededAt: row.superseded_at ?? row.data?.supersededAt ?? null,
      unitCode: row.unit_code,
      buildingCode: row.building_code ?? row.data?.buildingCode ?? "",
      unitType: row.data?.unitType ?? "Abitazione",
      cadastralCategory: row.data?.cadastralCategory ?? "",
      cadastralAutonomous: row.data?.cadastralAutonomous ?? (row.data?.unitType !== "Abitazione"),
      millesimi: row.data?.millesimi ?? "",
      incorporatedInUnitId: row.data?.incorporatedInUnitId ?? null,
      relationshipToResidentialUnit: row.data?.relationshipToResidentialUnit ?? (row.data?.incorporatedInUnitId ? "Pertinenza" : "Nessuna"),
      ownerMode: row.data?.ownerMode ?? "condominium_member",
      ownerMemberIds: Array.from(new Set([...storedOwnerIds, ...linkedOwnerIds])),
      externalOwners: Array.isArray(row.data?.externalOwners) ? row.data.externalOwners : [],
      notes: row.data?.notes ?? "",
      active: (row.lifecycle_status ?? row.data?.lifecycleStatus ?? "Attiva") === "Attiva" && (row.data?.active ?? true),
    };
  });


  // Recover at most one bounded Storage cleanup batch during workspace hydration.
  // A deleted condominium can outlive a lost RPC response; the durable outbox
  // is the source of truth and this retry must never block workspace loading.
  try {
    const recovery = await enqueueBackendSync(() =>
      runCondominiumStorageCleanupRecovery(workspaceId, null, 1)
    );
    if (recovery.pending) {
      console.warn("BETHAG condominium Storage cleanup remains pending.", recovery.errorCodes);
    }
  } catch (cleanupRecoveryError) {
    console.warn("BETHAG condominium Storage cleanup recovery deferred.", cleanupRecoveryError);
  }

  return {
    condominiums: (condominiums.data ?? []).map((row: any) => ({
      ...row.data,
      id: row.legacy_id,
      // Le colonne strutturate sono la fonte di verità per i dati essenziali
      // del condominio. Questo fallback è fondamentale quando il JSON data
      // di una vecchia riga è incompleto: il refresh non deve trasformare
      // dati già presenti nel database in valori null/vuoti.
      name: row.name ?? row.data?.name ?? "",
      address: row.address ?? row.data?.address ?? "",
      city: row.city ?? row.data?.city ?? "",
      cap: row.postal_code ?? row.data?.cap ?? "",
      province: row.province ?? row.data?.province ?? "",
      archivedAt: row.archived_at ?? undefined,
      archivedBy: row.archived_by ?? undefined,
      archiveReason: row.archive_reason ?? "",
    })),
    condominiumUnits: mappedCondominiumUnits,
    condominiumMembers: mappedCondominiumMembers,
    documents: (documents.data ?? []).map((row: any) => ({
      ...row.data,
      id: row.legacy_id,
      storagePath: row.file_path ?? row.data?.storagePath ?? undefined,
    })),
    deadlines: (deadlines.data ?? []).map((row: any) => ({ ...row.data, id: row.legacy_id })),
    assemblies: (assemblies.data ?? []).map((row: any) => ({ ...row.data, id: row.legacy_id })),
    suppliers: (suppliers.data ?? []).map((row: any) => ({ ...row.data, id: row.legacy_id })),
    activities: (activities.data ?? []).map((row: any) => ({ ...row.data, id: row.legacy_id })),
    communications: (communications.data ?? []).map((row: any) => ({
      ...row.data,
      id: row.legacy_id,
      // The relational foreign key is authoritative; legacy JSON can be stale.
      condominiumId: condominiumLegacyByDbId.get(row.condominium_id) ?? row.data?.condominiumId ?? null,
      publishedToPortal: row.published ?? row.data?.publishedToPortal ?? false,
      title: row.title ?? row.data?.title ?? "",
      body: row.body ?? row.data?.body ?? "",
    })),
    condominiumRequests: (condominiumRequests.data ?? []).map((row: any) => ({
      ...row.data,
      id: row.legacy_id,
      requesterUserId: row.requester_user_id ?? row.data?.requesterUserId ?? undefined,
      memberId: row.data?.memberId ?? null,
    })),
    condominiumWorks: (condominiumWorks.data ?? []).map((row: any) => ({
      ...(row.data && typeof row.data === "object" ? row.data : {}),
      id: row.id,
      condominiumId: condominiumLegacyByDbId.get(row.condominium_id) ?? row.data?.condominiumId ?? null,
      title: row.title ?? row.data?.title ?? "",
      category: row.category ?? row.data?.category ?? "Manutenzione",
      description: row.description ?? row.data?.description ?? "",
      status: row.status ?? row.data?.status ?? "Da programmare",
      priority: row.priority ?? row.data?.priority ?? "Media",
      supplierId: row.supplier_id ? (condominiumSupplierLegacyByDbId.get(String(row.supplier_id)) ?? row.data?.supplierId ?? null) : (row.data?.supplierId ?? null),
      startDate: row.start_date ?? row.data?.startDate ?? "",
      expectedEndDate: row.expected_end_date ?? row.data?.expectedEndDate ?? "",
      actualEndDate: row.actual_end_date ?? row.data?.actualEndDate ?? "",
      estimatedAmount: Number(row.estimated_amount ?? row.data?.estimatedAmount ?? 0),
      approvedAmount: Number(row.approved_amount ?? row.data?.approvedAmount ?? 0),
      actualAmount: Number(row.actual_amount ?? row.data?.actualAmount ?? 0),
      progressPercent: Number(row.progress_percent ?? row.data?.progressPercent ?? 0),
      activityId: row.data?.activityId ?? null,
      documentIds: Array.isArray(row.data?.documentIds) ? row.data.documentIds : [],
      notes: row.notes ?? row.data?.notes ?? "",
    })),
    fiscalYears: fiscalYears.data ?? [],
    ledgerEntries: ledgerEntries.data ?? [],
    funds: funds.data ?? [],
    expenseAllocations: expenseAllocations.data ?? [],
    taxObligations: taxObligations.data ?? [],
    legalCases: legalCases.data ?? [],
    collaborators: (workspaceMembers.data ?? []).map((row: any) => ({
      id: row.legacy_id,
      userId: row.user_id,
      name: row.data?.name ?? "",
      email: row.data?.email ?? "",
      workspaceId,
      status: row.active ? "Attivo" : "Disattivato",
      permissions: Array.isArray(row.permissions) ? row.permissions : [],
    })),
    portalMembers: (portalAccess.data ?? []).map((row: any) => ({
      ...row.data,
      id: row.legacy_id,
      name: row.name,
      email: row.email,
      condominiumId: condominiumLegacyByDbId.get(row.condominium_id) ?? row.data?.condominiumId ?? null,
      role: row.role === "council" ? "council" : "resident",
      apartment: row.apartment ?? "",
      permissions: row.permissions ?? [],
      active: row.active ?? true,
    })),
  };
}

let backendSyncQueue: Promise<void> = Promise.resolve();

function enqueueBackendSync<T>(task: () => Promise<T>): Promise<T> {
  const run = backendSyncQueue.then(task, task);
  backendSyncQueue = run.then(() => undefined, () => undefined);
  return run;
}


async function runCondominiumStorageCleanupRecovery(
  workspaceId: string,
  cleanupId: string | null = null,
  maxBatches = 3
) {
  if (!supabase) return { pending: false, processedBatches: 0, completedJobs: 0, failedPaths: [], errorCodes: [] };
  return drainCondominiumStorageCleanupOutbox({
    workspaceId,
    cleanupId,
    maxBatches,
    batchSize: 1000,
    claimNext: async ({ workspaceId: requestedWorkspaceId, cleanupId: requestedCleanupId, batchSize }: any) => {
      const { data, error } = await supabase.rpc("claim_condominium_storage_cleanup", {
        p_workspace_id: requestedWorkspaceId,
        p_cleanup_id: requestedCleanupId,
        p_batch_size: batchSize,
      });
      if (error) throw error;
      return data;
    },
    removeBatch: (paths: string[]) => supabase.storage.from("bethag-documents").remove(paths),
    inspectPath: (path: string) => supabase.storage.from("bethag-documents").info(path),
    acknowledgeBatch: async ({ jobId, leaseToken, removedPaths, errorCode }: any) => {
      const { data, error } = await supabase.rpc("acknowledge_condominium_storage_cleanup", {
        p_job_id: jobId,
        p_lease_token: leaseToken,
        p_removed_paths: removedPaths,
        p_error_code: errorCode,
      });
      if (error) throw error;
      return data;
    },
  });
}

async function syncBackendStateNow(
  workspaceId: string,
  state: BackendState,
  allowedModules: string[] | null = null
) {
  if (!supabase) throw new Error("Supabase non configurato.");

  const canSyncModule = (module: string) =>
    allowedModules === null || allowedModules.includes(module);

  const canSyncCondomini = canSyncModule("condomini");
  const canSyncPortal = canSyncModule("portale");

  // Condominium writes are handled by the explicit save/archive/restore/delete RPCs.
  // Re-upserting the entire workspace snapshot here on every unrelated state
  // change caused thousands of writes, row-lock contention and stalled edits.
  // Only read the compact legacy-id map needed by dependent tables.
  const existingCondominiumRows: any[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("condominiums")
      .select("id, legacy_id")
      .eq("workspace_id", workspaceId)
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) throw error;
    const batch = data ?? [];
    existingCondominiumRows.push(...batch);
    if (batch.length < 1000) break;
  }
  const condominiumDbIdByLegacyId = new Map(
    existingCondominiumRows
      .filter((row: any) => row.legacy_id !== null && row.legacy_id !== undefined)
      .map((row: any) => [String(row.legacy_id), row.id])
  );

  const getCondominiumDbId = (legacyId: unknown) =>
    legacyId === null || legacyId === undefined || legacyId === ""
      ? undefined
      : condominiumDbIdByLegacyId.get(String(legacyId));

  // Resolve any communication condominium references that are not present
  // in the initial workspace snapshot before constructing the upsert batch.
  const communicationLegacyIds = Array.from(new Set(
    (state.communications ?? [])
      .map((item: any) => item.condominiumId)
      .filter((id: any) => id !== null && id !== undefined && id !== "")
      .map((id: any) => String(id))
  ));
  const missingCommunicationLegacyIds = communicationLegacyIds.filter(
    (legacyId) => !condominiumDbIdByLegacyId.has(legacyId)
  );
  if (missingCommunicationLegacyIds.length) {
    const { data: missingCondominiums, error: missingCondominiumsError } = await supabase
      .from("condominiums")
      .select("id, legacy_id")
      .eq("workspace_id", workspaceId)
      .in("legacy_id", missingCommunicationLegacyIds);
    if (missingCondominiumsError) throw missingCondominiumsError;
    (missingCondominiums ?? []).forEach((row: any) => {
      condominiumDbIdByLegacyId.set(String(row.legacy_id), row.id);
    });
  }

  // Condominium writes are performed only by the explicit save/archive/restore/delete RPCs.
  // Do not replay the whole workspace snapshot from background sync.

  // Le richieste dipendono dagli ID DB dei condòmini: vengono sincronizzate
  // dopo la persistenza dei membri, così la mappa degli ID DB è disponibile.
  let condominiumSupplierIdByLegacySupplierKey = new Map<string, string>();
  if (canSyncModule("attivita")) {
    const selectedSupplierIds = Array.from(new Set(
      (state.condominiumWorks ?? [])
        .map((item: any) => Number(item.supplierId))
        .filter((id: number) => Number.isFinite(id) && id > 0)
    ));
    if (selectedSupplierIds.length) {
      const { data: condominiumSuppliers, error: condominiumSuppliersError } = await supabase
        .from("condominium_suppliers")
        .select("id,condominium_id,business_name,data")
        .eq("workspace_id", workspaceId);
      if (condominiumSuppliersError) throw condominiumSuppliersError;

      const normalizeSupplierName = (value: unknown) =>
        String(value ?? "").trim().toLowerCase().replace(/\\s+/g, " ");
      const genericSuppliersByLegacyId = new Map(
        (state.suppliers ?? []).map((supplier: any) => [Number(supplier.id), supplier])
      );

      for (const legacySupplierId of selectedSupplierIds) {
        const supplier = genericSuppliersByLegacyId.get(legacySupplierId);
        if (!supplier) continue;
        const workCondominiumIds = Array.from(new Set(
          (state.condominiumWorks ?? [])
            .filter((work: any) => Number(work.supplierId) === legacySupplierId)
            .map((work: any) => getCondominiumDbId(work.condominiumId))
            .filter(Boolean)
        ));
        const condominiumDbId = getCondominiumDbId(Number(supplier.condominiumId));
        const candidateCondominiumIds = workCondominiumIds.length
          ? workCondominiumIds
          : (condominiumDbId ? [condominiumDbId] : Array.from(condominiumDbIdByLegacyId.values()));
        const name = normalizeSupplierName(supplier.name);
        for (const workCondominiumId of candidateCondominiumIds) {
          const existing = (condominiumSuppliers ?? []).find((row: any) =>
            String(row.condominium_id) === String(workCondominiumId) &&
            normalizeSupplierName(row.business_name) === name
          );

          if (existing) {
            condominiumSupplierIdByLegacySupplierKey.set(legacySupplierId + "::" + String(workCondominiumId), existing.id);
            continue;
          }

          if (!workCondominiumIds.includes(workCondominiumId)) continue;

          const { data: created, error: createError } = await supabase
            .from("condominium_suppliers")
            .insert({
              workspace_id: workspaceId,
              condominium_id: workCondominiumId,
              business_name: supplier.name,
              email: supplier.email || null,
              phone: supplier.phone || null,
              category: supplier.service || null,
              data: { source: "supplier_legacy", legacySupplierId, supplierId: legacySupplierId }
            })
            .select("id")
            .single();
          if (createError) throw createError;
          condominiumSupplierIdByLegacySupplierKey.set(legacySupplierId + "::" + String(workCondominiumId), created.id);
        }
      }
    }
  }

  let cumulativeWorkActualAmountById = new Map<string, number>();
  if (canSyncModule("attivita")) {
    const workIds = (state.condominiumWorks ?? []).map((item: any) => String(item.id)).filter(Boolean);
    if (workIds.length) {
      const { data: progressRows, error: progressRowsError } = await supabase
        .from("condominium_work_progress").select("work_id,amount").eq("workspace_id", workspaceId).in("work_id", workIds);
      if (progressRowsError) throw progressRowsError;
      for (const row of progressRows ?? []) {
        const key = String(row.work_id);
        cumulativeWorkActualAmountById.set(key, (cumulativeWorkActualAmountById.get(key) ?? 0) + Math.max(0, Number(row.amount) || 0));
      }
    }
  }

  const rowsByTable: Array<[string, any[]]> = [
    canSyncModule("documenti") ? ["documents", (state.documents ?? []).map((item: any) => ({
      workspace_id: workspaceId, legacy_id: item.id, condominium_id: getCondominiumDbId(item.condominiumId) ?? null,
      title: item.name, category: item.category, status: item.publication,
      file_path: item.storagePath ?? null,
      data: item,
    }))] : null,
    canSyncModule("scadenze") ? ["deadlines", (state.deadlines ?? []).map((item: any) => ({
      workspace_id: workspaceId, legacy_id: item.id, condominium_id: getCondominiumDbId(item.condominiumId) ?? null,
      title: item.title, due_date: item.dueDate || null, status: item.status, data: item,
    }))] : null,
    canSyncModule("assemblee") ? ["assemblies", (state.assemblies ?? []).map((item: any) => ({
      workspace_id: workspaceId, legacy_id: item.id, condominium_id: getCondominiumDbId(item.condominiumId) ?? null,
      title: item.title, assembly_date: item.date ? new Date(item.date).toISOString() : null, status: item.status, data: item,
    }))] : null,
    canSyncModule("fornitori") ? ["suppliers", (state.suppliers ?? []).map((item: any) => ({
      workspace_id: workspaceId, legacy_id: item.id, condominium_id: getCondominiumDbId(item.condominiumId) ?? null,
      name: item.name, category: item.service, data: item,
    }))] : null,
    canSyncModule("attivita") ? ["activities", (state.activities ?? []).map((item: any) => ({
      workspace_id: workspaceId, legacy_id: item.id, condominium_id: getCondominiumDbId(item.condominiumId) ?? null,
      title: item.title, activity_date: item.dueDate ? new Date(item.dueDate).toISOString() : null, status: item.status, data: item,
    }))] : null,
    canSyncModule("comunicazioni") ? ["communications", (state.communications ?? []).map((item: any) => ({
      workspace_id: workspaceId, legacy_id: item.id, condominium_id: getCondominiumDbId(item.condominiumId) ?? null,
      title: item.title, body: item.body, published: item.publishedToPortal,
      // Keep the UI labels in JSON data, but store only the canonical values
      // accepted by communications_email_status_check in the relational column.
      email_status: item.emailStatus === "Predisposta" ? "prepared"
        : item.emailStatus === "Non inviata" ? null
        : ["prepared", "no_recipients", "In elaborazione", "Inviata", "Parzialmente inviata", "Errore", "Consegnata"].includes(item.emailStatus)
          ? item.emailStatus
          : null,
      email_prepared_at: item.emailPreparedAt || null, data: item,
    }))] : null,
    canSyncModule("attivita") ? ["condominium_works", (state.condominiumWorks ?? []).map((item: any) => ({
      id: item.id,
      workspace_id: workspaceId,
      condominium_id: getCondominiumDbId(item.condominiumId) ?? null,
      title: item.title,
      category: item.category ?? "Manutenzione",
      description: item.description ?? "",
      status: item.status ?? "Da programmare",
      priority: item.priority ?? "Media",
      start_date: item.startDate || null,
      expected_end_date: item.expectedEndDate || null,
      actual_end_date: item.actualEndDate || null,
      estimated_amount: Number(item.estimatedAmount || 0),
      approved_amount: Number(item.approvedAmount || 0),
      actual_amount: cumulativeWorkActualAmountById.has(String(item.id))
        ? cumulativeWorkActualAmountById.get(String(item.id))
        : Number(item.actualAmount || 0),
      progress_percent: Math.max(0, Math.min(100, Number(item.progressPercent || 0))),
      supplier_id: item.supplierId ? (condominiumSupplierIdByLegacySupplierKey.get(`${Number(item.supplierId)}::${String(getCondominiumDbId(item.condominiumId) ?? "")}`) ?? null) : null,
      notes: item.notes ?? "",
      data: item,
    })).filter((row: any) => row.condominium_id && row.title)] : null,
  ].filter((entry): entry is [string, any[]] => Boolean(entry));

  const communicationRows = rowsByTable.find(([table]) => table === "communications")?.[1] ?? [];
  const publishedWithoutCondominium = communicationRows.filter(
    (row: any) => row.published === true && !row.condominium_id
  );
  if (publishedWithoutCondominium.length) {
    throw new Error(
      "Sincronizzazione comunicazioni interrotta: riferimenti condominiali non risolti per " +
      publishedWithoutCondominium.map((row: any) => String(row.legacy_id)).join(", ")
    );
  }

  for (const [table, rows] of rowsByTable) {
    if (!rows.length) continue;
    await upsertRows(table, rows, table === "condominium_works" ? "id" : undefined);
  }

  // Collaborator membership, status and permissions are changed only by
  // their explicit invitation/update/removal actions. Replaying the complete
  // in-memory collaborator snapshot during unrelated workspace syncs can
  // overwrite server-owned membership state and creates redundant writes.
  const portalRows = canSyncPortal
    ? (state.portalMembers ?? []).map((item: any) => ({
        workspace_id: workspaceId,
        legacy_id: item.id,
        condominium_id: getCondominiumDbId(item.condominiumId) ?? null,
        name: item.name,
        email: item.email,
        role: item.role === "council" ? "council" : "resident",
        apartment: item.apartment ?? "",
        permissions: item.permissions ?? [],
        active: item.active ?? true,
        user_id: item.userId ?? null,
        data: item,
      // Auth/portal records created by invitation or registration may
      // intentionally have no legacy_id. They are authoritative server rows,
      // not legacy-sync rows: attempting to upsert them with NULL legacy_id
      // cannot match the (workspace_id, legacy_id) conflict target and can
      // collide with the unique case-insensitive workspace/condominium/email
      // constraint on every backend refresh.
      })).filter((row: any) =>
        row.condominium_id &&
        row.legacy_id !== null &&
        row.legacy_id !== undefined &&
        String(row.legacy_id).trim() !== ""
      )
    : [];

  if (portalRows.length) await upsertRows("portal_access", portalRows);
  // L'accesso al Portale è persistente: uno stato locale parziale durante
  // hydration/refresh non deve mai cancellare autorizzazioni server.
  // La rimozione passa esclusivamente dalle azioni esplicite dell'interfaccia.

  // Anche i collaboratori sono persistenti: invito, aggiornamento,
  // disattivazione e rimozione passano esclusivamente dalle azioni esplicite
  // che operano direttamente su workspace_members.

  if (!canSyncCondomini) return;

  const unitRowsByKey = new Map<string, any>();

  // Più condòmini possono appartenere alla stessa unità abitativa.
  // Prima della sincronizzazione dobbiamo quindi eliminare i duplicati
  // della coppia (condominio, codice unità). Senza questa deduplicazione
  // PostgreSQL può rifiutare un singolo upsert che contiene due volte
  // la stessa chiave di conflitto; in quel caso il secondo condòmino
  // rimaneva solo nello stato locale e spariva al successivo refresh.
  const desiredUnitMap = new Map<string, any>();
  for (const item of state.condominiumMembers ?? []) {
    const condominiumId = getCondominiumDbId(item.condominiumId);
    const unitCode = String(item.apartment ?? "").trim();
    if (!condominiumId || !unitCode) continue;

    const key = String(condominiumId) + "::" + unitCode.toLowerCase();
    if (!desiredUnitMap.has(key)) {
      desiredUnitMap.set(key, {
        workspace_id: workspaceId,
        condominium_id: condominiumId,
        unit_code: unitCode,
        data: { unitCode },
      });
    }
  }

  const desiredUnits = Array.from(desiredUnitMap.values());
  if (desiredUnits.length) {
    const unitCondominiums = Array.from(new Set(desiredUnits.map((row: any) => row.condominium_id)));

    const existingResult = await supabase
      .from("condominium_units")
      .select("id, condominium_id, unit_code")
      .in("condominium_id", unitCondominiums);
    if (existingResult.error) throw existingResult.error;

    const existingKeys = new Set(
      (existingResult.data ?? []).map((unit: any) =>
        String(unit.condominium_id) + "::" + String(unit.unit_code).trim().toLowerCase()
      )
    );

    // Creiamo solo le unità mancanti. Non sovrascriviamo mai un'unità già
    // presente: potrebbe contenere dati catastali, proprietari esterni,
    // pertinenze e altri dati inseriti dall'amministratore.
    const missingUnits = desiredUnits.filter((row: any) =>
      !existingKeys.has(
        String(row.condominium_id) + "::" + String(row.unit_code).trim().toLowerCase()
      )
    );
    let missingUnitsInsertError: any = null;
    if (missingUnits.length) {
      // The database enforces uniqueness through expression indexes on
      // lower(trim(unit_code)); PostgREST cannot infer those with the raw
      // (condominium_id, unit_code) conflict target. Insert the missing rows
      // directly and treat only a concurrent unique race as recoverable.
      const inserted = await supabase
        .from("condominium_units")
        .insert(missingUnits);
      missingUnitsInsertError = inserted.error;
      if (missingUnitsInsertError && missingUnitsInsertError.code !== "23505") {
        throw missingUnitsInsertError;
      }
    }

    const persistedResult = await supabase
      .from("condominium_units")
      .select("id, condominium_id, unit_code")
      .in("condominium_id", unitCondominiums);
    if (persistedResult.error) throw persistedResult.error;

    const persistedKeys = new Set(
      (persistedResult.data ?? []).map((unit: any) =>
        String(unit.condominium_id) + "::" + String(unit.unit_code).trim().toLowerCase()
      )
    );
    const stillMissing = desiredUnits.filter((row: any) =>
      !persistedKeys.has(
        String(row.condominium_id) + "::" + String(row.unit_code).trim().toLowerCase()
      )
    );
    if (stillMissing.length && missingUnitsInsertError) throw missingUnitsInsertError;
    if (stillMissing.length) throw new Error("Impossibile sincronizzare tutte le unità condominiali richieste.");

    (persistedResult.data ?? []).forEach((unit: any) => {
      unitRowsByKey.set(
        String(unit.condominium_id) + "::" + String(unit.unit_code).trim().toLowerCase(),
        unit
      );
    });
  }

  const memberRows = (state.condominiumMembers ?? []).map((item: any) => ({

    condominium_id: getCondominiumDbId(item.condominiumId) ?? null,
    unit_id: (() => {
      const condominiumDbId = getCondominiumDbId(item.condominiumId);
      const unit = condominiumDbId
        ? unitRowsByKey.get(`${condominiumDbId}::${String(item.apartment ?? "").trim().toLowerCase()}`)
        : null;
      return unit?.id ?? null;
    })(),
    legacy_id: item.id,
    user_id: item.userId ?? null,
    name: [item.firstName, item.lastName].filter(Boolean).join(" ") || item.name || "Condòmino",
    email: item.email ?? null,
    role: item.role === "Inquilino" ? "resident" : "resident",
    // Una posizione "In chiusura" resta attiva nell'anagrafica fino alla
    // chiusura contabile; viene disattivata solo dal flusso di chiusura.
    active: String(item.data?.position_status ?? item.positionStatus ?? "").trim() === "In chiusura"
      ? true
      : (item.active ?? true),
    permissions: item.permissions ?? {},
    data: item,
  })).filter((row: any) => row.condominium_id);

  // The local condominium-member snapshot does not always carry the linked
  // Auth user (for example, an invited resident whose portal access was linked
  // server-side). A background sync must not interpret an omitted userId as an
  // instruction to unlink that account: the AFTER trigger would deactivate
  // portal_access and workspace_members. Preserve the server identity unless
  // the local model explicitly supplies a replacement.
  if (memberRows.length) {
    const memberCondominiumIds = Array.from(new Set(memberRows.map((row: any) => row.condominium_id)));
    const { data: existingMemberLinks, error: existingMemberLinksError } = await supabase
      .from("condominium_members")
      .select("condominium_id,legacy_id,user_id")
      .in("condominium_id", memberCondominiumIds);
    if (existingMemberLinksError) throw existingMemberLinksError;
    const existingUserByLegacyKey = new Map(
      (existingMemberLinks ?? []).map((row: any) => [
        String(row.condominium_id) + "::" + String(row.legacy_id),
        row.user_id,
      ])
    );
    for (const row of memberRows) {
      if (row.user_id === null || row.user_id === undefined) {
        row.user_id = existingUserByLegacyKey.get(
          String(row.condominium_id) + "::" + String(row.legacy_id)
        ) ?? null;
      }
    }
    await upsertRows("condominium_members", memberRows, "condominium_id,legacy_id");
  }

  const memberRowsByLegacyKey = new Map<string, any>();
  if (memberRows.length) {
    const memberCondominiumIds = Array.from(new Set(memberRows.map((row: any) => row.condominium_id)));
    const { data: persistedMembers, error: persistedMembersError } = await supabase
      .from("condominium_members")
      .select("id, condominium_id, legacy_id")
      .in("condominium_id", memberCondominiumIds);
    if (persistedMembersError) throw persistedMembersError;
    (persistedMembers ?? []).forEach((member: any) => {
      memberRowsByLegacyKey.set(`${member.condominium_id}::${member.legacy_id}`, member);
    });
  }

  const requestRows = (state.condominiumRequests ?? []).map((item: any) => {
    const condominiumDbId = getCondominiumDbId(item.condominiumId) ?? null;
    const memberDb = condominiumDbId
      ? memberRowsByLegacyKey.get(String(condominiumDbId) + "::" + String(item.memberId ?? ""))
      : null;
    const requester = (state.condominiumMembers ?? []).find(
      (member: any) => member.id === item.memberId && member.condominiumId === item.condominiumId
    );
    return {
      workspace_id: workspaceId, legacy_id: item.id, condominium_id: condominiumDbId,
      member_id: memberDb?.id ?? null, requester_user_id: item.requesterUserId ?? requester?.userId ?? null,
      title: item.category, description: item.description, status: item.status, data: item,
    };
  });

  if (requestRows.length) await upsertRows("condominium_requests", requestRows);
  // Le richieste/segnalazioni sono persistenti: un refresh o uno stato locale
  // incompleto non può cancellarle. La rimozione passa dall'azione esplicita.

  // I condomini vengono creati/modificati tramite RPC dedicato. Non riconciliamo
  // qui le cancellazioni, perché una sincronizzazione già accodata con uno stato
  // precedente potrebbe eliminare subito un condominio appena salvato.
  // Questi moduli sono persistenti: uno stato locale parziale non deve mai
  // trasformarsi in una cancellazione server al refresh. La cancellazione
  // passa esclusivamente dalle azioni esplicite dell'interfaccia.
  // Le riconciliazioni automatiche restano quindi disabilitate per:
  // documenti, scadenze, assemblee, fornitori, attività e comunicazioni.

  const condominiumIds = Array.from(condominiumDbIdByLegacyId.values());
  for (const condominiumId of condominiumIds) {
    const membersForCondominium = memberRows.filter((row: any) => row.condominium_id === condominiumId);
    await reconcileCondominiumMembers(condominiumId, membersForCondominium);
  }

  // Riconciliazione delle unità dopo quella dei condòmini: in questo modo
  // un'unità rimasta senza condòmini può essere eliminata senza violare
  // la foreign key condominium_members.unit_id.
  const desiredUnitKeys = new Set(
    desiredUnits.map((row: any) =>
      String(row.condominium_id) + "::" + String(row.unit_code).trim().toLowerCase()
    )
  );
  const { data: existingUnitsWorkspace, error: existingUnitsError } = await supabase
    .from("condominium_units")
    .select("id, condominium_id, unit_code")
    .eq("workspace_id", workspaceId);
  if (existingUnitsError) throw existingUnitsError;

  // Le unità sono dati persistenti e non vengono mai cancellate dalla
  // sincronizzazione dello stato locale. La loro eliminazione deve essere
  // effettuata da un'azione esplicita dell'interfaccia, mai da un refresh,
  // login o stato locale temporaneamente incompleto.
  void desiredUnitKeys;
  void existingUnitsWorkspace;
}

async function reconcileCondominiumMembers(condominiumId: string, desiredRows: any[]) {
  if (!supabase) return;
  const { data: existingRows, error } = await supabase
    .from("condominium_members")
    .select("id, legacy_id")
    .eq("condominium_id", condominiumId);
  if (error) throw error;

  // I condòmini sono dati anagrafici persistenti: la sincronizzazione
  // dello stato locale può aggiungere o modificare record, ma non può
  // cancellarli. L'eliminazione passa esclusivamente dall'azione esplicita
  // deleteCondominiumMember(), così un refresh o uno stato locale incompleto
  // non può mai svuotare l'anagrafica.
  void desiredRows;
  void existingRows;
}

async function upsertRows(table: string, rows: any[], onConflict = "workspace_id,legacy_id") {
  if (!supabase || !rows.length) return;
  const { error } = await supabase.from(table).upsert(rows, {
    onConflict,
  });
  if (error) throw error;
}

export async function saveWorkspaceDocumentRecord(workspaceId: string, item: any, previousDocument: any = null) {
  if (!supabase) throw new Error("Supabase non configurato.");
  if (!workspaceId || !item?.id || !item?.condominiumId) {
    throw new Error("Workspace, documento o condominio non validi.");
  }
  if (previousDocument && String(previousDocument.id) !== String(item.id)) {
    throw new Error("Il documento in modifica non corrisponde al record selezionato.");
  }

  return enqueueBackendSync(async () => {
    const { data: condominium, error: condominiumError } = await supabase
      .from("condominiums")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("legacy_id", item.condominiumId)
      .maybeSingle();
    if (condominiumError) throw condominiumError;
    if (!condominium?.id) throw new Error("Condominio del documento non trovato sul server.");

    let previousCondominiumId: string | null = null;
    if (previousDocument) {
      if (String(previousDocument.condominiumId) === String(item.condominiumId)) {
        previousCondominiumId = condominium.id;
      } else {
        const { data: previousCondominium, error: previousCondominiumError } = await supabase
          .from("condominiums")
          .select("id")
          .eq("workspace_id", workspaceId)
          .eq("legacy_id", previousDocument.condominiumId)
          .maybeSingle();
        if (previousCondominiumError) throw previousCondominiumError;
        if (!previousCondominium?.id) {
          throw new Error("Il condominio originale del documento non è più disponibile. Ricarica i dati prima di riprovare.");
        }
        previousCondominiumId = previousCondominium.id;
      }
    }

    const row = {
      workspace_id: workspaceId,
      legacy_id: item.id,
      condominium_id: condominium.id,
      title: item.name,
      category: item.category,
      status: item.publication,
      file_path: item.storagePath ?? null,
      data: item,
    };

    return persistDocumentRecordWithVerification({
      document: row,
      write: async () => {
        if (previousDocument) {
          return updateDocumentRecordIfStorageVersionMatches(supabase, row, {
            expectedCondominiumId: previousCondominiumId,
            expectedStoragePath: previousDocument.storagePath ?? null,
          });
        }

        const { data, error } = await supabase
          .from("documents")
          .insert(row)
          .select("legacy_id")
          .single();
        if (error) throw error;
        if (!data?.legacy_id) throw new Error("Inserimento documento non confermato dal database.");
        return data;
      },
      read: async () => {
        const { data, error } = await supabase
          .from("documents")
          .select("legacy_id,condominium_id,title,category,status,file_path,data")
          .eq("workspace_id", workspaceId)
          .eq("legacy_id", item.id)
          .maybeSingle();
        if (error) throw error;
        return data;
      },
    });
  });
}

export async function saveCondominiumUnit(workspaceId: string, item: any) {
  if (!supabase) throw new Error("Supabase non configurato.");

  return enqueueBackendSync(async () => {
    const { data: condominium, error: condominiumError } = await supabase
      .from("condominiums")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("legacy_id", item.condominiumId)
      .maybeSingle();

    if (condominiumError) throw condominiumError;
    if (!condominium?.id) throw new Error("Condominio non trovato sul server.");

    const unitCode = String(item.unitCode ?? "").trim();
    if (!unitCode) throw new Error("Il codice dell'unità è obbligatorio.");

    // Il vincolo di unicità dell'unità è normalizzato su lower(trim(unit_code)).
    // Non usiamo quindi un upsert con conflict target testuale: Postgres non
    // può inferire un indice espresso da (condominium_id, unit_code).
    const { data: existingUnits, error: existingUnitError } = await supabase
      .from("condominium_units")
      .select("id, unit_code, building_code, lifecycle_status")
      .eq("condominium_id", condominium.id);

    if (existingUnitError) throw existingUnitError;

    const normalizedUnitCode = unitCode.toLowerCase();
    // In modifica l'ID DB dell'unità è la fonte di verità: il codice può
    // essere cambiato senza trasformare la modifica in una nuova unità.
    const existingUnitById = item.id
      ? (existingUnits ?? []).find((unit: any) => String(unit.id) === String(item.id))
      : null;
    if (existingUnitById && (existingUnitById.lifecycle_status ?? "Attiva") !== "Attiva") {
      throw new Error("Le unità storiche o soppresse sono consultabili ma non modificabili come unità attive.");
    }
    const existingUnitByCode = (existingUnits ?? []).find(
      (unit: any) =>
        (unit.lifecycle_status ?? "Attiva") === "Attiva" &&
        String(unit.unit_code ?? "").trim().toLowerCase() === normalizedUnitCode
    );
    const existingUnit = existingUnitById ?? existingUnitByCode;

    const unitData = {
      ...item,
      unitCode,
      unitType: item.unitType ?? "Abitazione",
      cadastralCategory: item.cadastralCategory ?? "",
      cadastralAutonomous: item.cadastralAutonomous ?? true,
      millesimi: item.millesimi ?? "",
      incorporatedInUnitId: item.incorporatedInUnitId ?? null,
      relationshipToResidentialUnit:
        item.relationshipToResidentialUnit ??
        (item.incorporatedInUnitId ? "Pertinenza" : "Nessuna"),
      ownerMode: item.ownerMode ?? "condominium_member",
      ownerMemberIds: Array.isArray(item.ownerMemberIds) ? item.ownerMemberIds : [],
      externalOwners: Array.isArray(item.externalOwners) ? item.externalOwners : [],
      notes: item.notes ?? "",
      active: item.active ?? true,
      building_code: String(item.buildingCode ?? "").trim(),
    };

    if (existingUnit?.id) {
      const previousUnitCode = String(existingUnit.unit_code ?? "").trim();
      const { data, error } = await supabase
        .from("condominium_units")
        .update({
          workspace_id: workspaceId,
          condominium_id: condominium.id,
          unit_code: unitCode,
          building_code: String(item.buildingCode ?? "").trim(),
          data: unitData,
          updated_at: new Date().toISOString(),
        })
        .eq("id", existingUnit.id)
        .eq("condominium_id", condominium.id)
        .select("id, unit_code, data")
        .single();

      if (error) throw error;

      // Il riferimento strutturato unit_id resta invariato. Aggiorniamo solo
      // il vecchio campo testuale apartment dei condòmini collegati, così le
      // schermate legacy restano coerenti anche dopo la rinumerazione.
      if (previousUnitCode !== unitCode) {
        const { data: linkedMembers, error: linkedMembersError } = await supabase
          .from("condominium_members")
          .select("id, data")
          .eq("condominium_id", condominium.id)
          .eq("unit_id", existingUnit.id);
        if (linkedMembersError) throw linkedMembersError;

        for (const member of linkedMembers ?? []) {
          const nextMemberData = {
            ...(member.data ?? {}),
            apartment: unitCode,
          };
          const { error: memberUpdateError } = await supabase
            .from("condominium_members")
            .update({
              data: nextMemberData,
              updated_at: new Date().toISOString(),
            })
            .eq("id", member.id)
            .eq("condominium_id", condominium.id)
            .eq("unit_id", existingUnit.id);
          if (memberUpdateError) throw memberUpdateError;
        }
      }

      return data;
    }

    const { data, error } = await supabase
      .from("condominium_units")
      .insert({
        workspace_id: workspaceId,
        condominium_id: condominium.id,
        unit_code: unitCode,
        building_code: String(item.buildingCode ?? "").trim(),
        data: unitData,
      })
      .select("id, unit_code, data")
      .single();

    if (error) throw error;
    return data;
  });
}

export async function saveCondominiumMember(
  workspaceId: string,
  item: any
) {
  if (!supabase) throw new Error("Supabase non configurato.");

  return enqueueBackendSync(async () => {
    const { data: condominium, error: condominiumError } = await supabase
      .from("condominiums")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("legacy_id", item.condominiumId)
      .maybeSingle();

    if (condominiumError) throw condominiumError;
    if (!condominium?.id) throw new Error("Condominio non trovato sul server.");

    const apartment = String(item.apartment ?? "").trim();
    let unitId: string | null = null;

    if (apartment) {
      // L'unità è il contenitore dei millesimi e degli altri dati patrimoniali.
      // Quando associamo una persona non dobbiamo mai sovrascrivere il JSON
      // dell'unità con il solo unitCode: altrimenti un semplice salvataggio
      // anagrafico potrebbe cancellare millesimi, proprietari e pertinenze.
      const { data: existingUnits, error: existingUnitError } = await supabase
        .from("condominium_units")
        .select("id, unit_code, data")
        .eq("condominium_id", condominium.id);

      if (existingUnitError) throw existingUnitError;

      const normalizedApartment = apartment.toLowerCase();
      const existingUnit = (existingUnits ?? []).find(
        (unit: any) =>
          String(unit.unit_code ?? "").trim().toLowerCase() === normalizedApartment
      );

      if (existingUnit?.id) {
        unitId = existingUnit.id;
      } else {
        throw new Error(
          "L'unità indicata non esiste nel condominio. Crea prima l'unità nella gestione delle unità immobiliari."
        );
      }
    }

    const { data: previousMemberRow, error: previousMemberError } = await supabase
      .from("condominium_members")
      .select("id, email, user_id, name, data, unit_id")
      .eq("condominium_id", condominium.id)
      .eq("legacy_id", item.id)
      .maybeSingle();

    if (previousMemberError) throw previousMemberError;

    const { millesimi: _legacyMillesimi, ...memberData } = item ?? {};
    const row = {
      condominium_id: condominium.id, unit_id: unitId, legacy_id: item.id,
      user_id: item.userId ?? null,
      name: [item.firstName, item.lastName].filter(Boolean).join(" ") || item.name || "Condòmino",
      email: item.email ?? null, role: "resident", active: item.active ?? true,
      permissions: item.permissions ?? {}, data: memberData,
    };

    // Member upsert and owner-reference synchronization share one PostgreSQL transaction.
    const atomicSaveArgs = buildMemberOwnerReferenceSaveArgs({
      workspaceId, condominiumId: condominium.id, unitId, member: item, row,
    });
    const { data: atomicResult, error } = await supabase
      .rpc("save_condominium_member_with_owner_sync", atomicSaveArgs)
      .single();
    if (error) throw error;
    if (!atomicResult?.member_id || atomicResult.member_legacy_id === null || atomicResult.member_legacy_id === undefined) {
      throw new Error("Il salvataggio atomico del condòmino non ha restituito un risultato valido.");
    }
    const data = {
      id: atomicResult.member_id,
      legacy_id: atomicResult.member_legacy_id,
      unit_id: atomicResult.member_unit_id,
    };

    if (previousMemberRow?.id) {
      // Keep Portal access synchronization scoped to exactly one previous row.
      // A zero-row or ambiguous lookup is a partial save, not a successful sync.
      const previousEmail = String(previousMemberRow.email ?? "").trim().toLowerCase();
      const nextEmail = String(item.email ?? "").trim();
      const previousUserId = previousMemberRow.user_id ?? null;
      let portalTargetQuery = supabase.from("portal_access").select("id, permissions")
        .eq("workspace_id", workspaceId)
        .eq("condominium_id", condominium.id);

      if (previousUserId) {
        portalTargetQuery = portalTargetQuery.eq("user_id", previousUserId);
      } else if (previousEmail) {
        // Email can be shared by multiple residents; name and apartment are
        // retained as additional identity filters, then cardinality is checked.
        portalTargetQuery = portalTargetQuery
          .ilike("email", previousEmail)
          .eq("name", previousMemberRow.name ?? row.name)
          .eq("apartment", String(previousMemberRow.data?.apartment ?? apartment));
      } else {
        portalTargetQuery = null as any;
      }

      if (portalTargetQuery) {
        let portalTargetResult;
        try {
          portalTargetResult = await portalTargetQuery.limit(2);
        } catch (portalLookupError) {
          throw createMemberSavePartialError({ status: "unknown", error: portalLookupError }, data.unit_id);
        }
        if (portalTargetResult?.error) {
          throw createMemberSavePartialError({ status: "failed", error: portalTargetResult.error }, data.unit_id);
        }

        let portalAccessId;
        try {
          portalAccessId = resolveUniquePortalAccessId(portalTargetResult?.data);
        } catch (portalTargetError) {
          throw createMemberSavePartialError({ status: "failed", error: portalTargetError }, data.unit_id);
        }

        if (portalAccessId !== null) {
          const nextPortalPermissions = restrictPortalPermissionsForMemberQualification(
            portalTargetResult.data[0]?.permissions,
            item.role,
          );
          const portalSyncOutcome = await runMemberPortalAccessSync(() => {
            let portalUpdateQuery = supabase.from("portal_access").update({
              name: row.name,
              email: nextEmail || null,
              apartment: apartment,
              condominium_id: condominium.id,
              active: item.active ?? true,
              user_id: item.userId ?? previousUserId ?? null,
              permissions: nextPortalPermissions,
            })
              .eq("workspace_id", workspaceId)
              .eq("condominium_id", condominium.id)
              .eq("id", portalAccessId);
  
            // Repeat the old identity predicate at write time. If the Portal row was
            // reassigned after the lookup, the update must affect zero rows and be
            // reported as an uncertain partial save instead of overwriting a new owner.
            if (previousUserId) {
              portalUpdateQuery = portalUpdateQuery.eq("user_id", previousUserId);
            } else {
              portalUpdateQuery = portalUpdateQuery
                .ilike("email", previousEmail)
                .eq("name", previousMemberRow.name ?? row.name)
                .eq("apartment", String(previousMemberRow.data?.apartment ?? apartment));
            }
  
            return portalUpdateQuery.select("id").maybeSingle();
          });
  
          if (portalSyncOutcome.status !== "completed") {
            throw createMemberSavePartialError(portalSyncOutcome, data.unit_id);
          }
        }
      }
    }

    return data;
  });
}


export async function previewCondominiumMemberTransfer(
  workspaceId: string,
  unitId: string,
  outgoingMemberLegacyId: number,
  transferDate: string
) {
  if (!supabase) throw new Error("Supabase non configurato.");
  if (typeof workspaceId !== "string" || !workspaceId.trim()) throw new Error("Workspace non disponibile.");
  if (typeof unitId !== "string" || !unitId.trim()) throw new Error("Unità non disponibile.");
  const { data: member, error: memberError } = await supabase
    .from("condominium_members")
    .select("id, condominium_id, unit_id, condominiums!inner(workspace_id)")
    .eq("condominiums.workspace_id", workspaceId)
    .eq("unit_id", unitId)
    .eq("legacy_id", outgoingMemberLegacyId)
    .maybeSingle();
  if (memberError) throw memberError;
  if (!member?.id || !member?.condominium_id || member.unit_id !== unitId) {
    throw new Error("Proprietario uscente non trovato nell'unità e nel workspace indicati.");
  }
  const { data, error } = await supabase.rpc("preview_condominium_member_transfer", {
    p_unit_id: unitId,
    p_outgoing_member_id: member.id,
    p_transfer_date: transferDate,
  });
  if (error) throw new Error(error.message || "Impossibile calcolare l'anteprima contabile del subentro.");
  return data;
}

export async function getMemberTransferAccountingSnapshot(
  workspaceId: string,
  outgoingMemberLegacyId: number
) {
  if (!supabase) throw new Error("Supabase non configurato.");
  if (typeof workspaceId !== "string" || !workspaceId.trim()) throw new Error("Workspace non disponibile.");
  const { data: member, error: memberError } = await supabase
    .from("condominium_members")
    .select("id, condominium_id, condominiums!inner(workspace_id)")
    .eq("condominiums.workspace_id", workspaceId)
    .eq("legacy_id", outgoingMemberLegacyId)
    .maybeSingle();
  if (memberError) throw memberError;
  if (!member?.id || !member?.condominium_id) throw new Error("Proprietario uscente non trovato nel workspace.");

  const { data: transfer, error: transferError } = await supabase
    .from("condominium_member_transfers")
    .select("id, status, transfer_date")
    .eq("workspace_id", workspaceId)
    .eq("condominium_id", member.condominium_id)
    .eq("outgoing_member_id", member.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (transferError) throw transferError;
  if (!transfer?.id) throw new Error("Nessun subentro contabile associato a questo proprietario nel workspace.");

  const { data, error } = await supabase.rpc("get_member_transfer_accounting_snapshot", {
    p_transfer_id: transfer.id,
  });
  if (error) throw new Error(error.message || "Impossibile recuperare la situazione contabile del subentro.");
  return { transferId: transfer.id, status: transfer.status, transferDate: transfer.transfer_date, snapshot: data };
}

export async function closeCondominiumMemberTransfer(
  transferId: string
) {
  if (!supabase) throw new Error("Supabase non configurato.");
  const { data, error } = await supabase.rpc("close_condominium_member_transfer", {
    p_transfer_id: transferId,
  });
  if (error) throw new Error(error.message || "Impossibile chiudere la posizione contabile del subentro.");
  return data;
}

export async function saveCondominium(
  workspaceId: string,
  item: any
) {
  if (!supabase) throw new Error("Supabase non configurato.");

  // Explicit condominium saves must not wait behind a full-workspace background sync.
  // The RPC is transactional and owns the condominium row; related module sync
  // continues through the serialized queue independently.
  {
    // Il workspace salvato nello stato React può essere obsoleto dopo un
    // refresh/login. Risolviamo sempre quello effettivamente associato alla
    // sessione autenticata prima di inviare la modifica al server.
    const { data: userResult, error: userError } = await supabase.auth.getUser();
    if (userError) throw new Error(userError.message || "Impossibile verificare la sessione autenticata.");
    const userId = userResult.user?.id;
    if (!userId) throw new Error("Sessione autenticata non disponibile. Accedi nuovamente a BETHAG.");

    const activeWorkspaceId = await getActiveWorkspaceId(userId, workspaceId);
    if (!activeWorkspaceId) throw new Error("Workspace amministratore non trovato.");

    const { data, error } = await supabase.rpc("save_condominium", {
      p_workspace_id: activeWorkspaceId,
      p_legacy_id: item.id,
      p_name: item.name,
      p_address: item.address,
      p_city: item.city,
      p_postal_code: item.cap,
      p_province: item.province,
      p_data: item,
    });

    if (error) {
      throw new Error(error.message || error.details || error.hint || "Il salvataggio del condominio è stato rifiutato dal server.");
    }

    const condominiumDbId = data as string;
    const requestedUnits = Math.max(0, Number(item.units) || 0);

    if (requestedUnits > 0 && !item.structure?.configured) {
      const existingUnits = await loadExistingCondominiumUnits(
        supabase,
        condominiumDbId,
        activeWorkspaceId,
      );

      // Le unità residenziali iniziali hanno come codice l'interno numerico
      // (1, 2, 3, ...). Non usiamo più "Interno 1", perché il codice deve
      // coincidere con quello utilizzato dall'anagrafica dei condòmini.
      for (let index = 0; index < requestedUnits; index += 1) {
        const code = String(index + 1);
        const legacyCode = `Interno ${index + 1}`;
        const exact = (existingUnits ?? []).find(
          (unit: any) => String(unit.unit_code).trim().toLowerCase() === code.toLowerCase()
        );
        const legacy = (existingUnits ?? []).find(
          (unit: any) => String(unit.unit_code).trim().toLowerCase() === legacyCode.toLowerCase()
        );

        if (exact) continue;

        if (legacy) {
          await requireCondominiumUnitRenameResult(
            supabase
              .from("condominium_units")
              .update({
                unit_code: code,
                data: {
                  ...(legacy.data ?? {}),
                  unitCode: code,
                },
              })
              .eq("id", legacy.id)
              .eq("condominium_id", condominiumDbId)
              .eq("workspace_id", activeWorkspaceId),
            legacy.id,
            code,
          );
          continue;
        }

        const { error: insertError } = await supabase
          .from("condominium_units")
          .insert({
            workspace_id: activeWorkspaceId,
            condominium_id: condominiumDbId,
            unit_code: code,
            data: {
              unitCode: code,
              unitType: "Abitazione",
              cadastralCategory: "",
              cadastralAutonomous: true,
              millesimi: "",
              incorporatedInUnitId: null,
              notes: "",
              active: true,
            },
          });

        if (insertError) throw insertError;
      }
    }

    return data as string;
  }
}

export async function archiveCondominium(workspaceId: string, legacyId: number, reason?: string | null) {
  if (!supabase) throw new Error("Supabase non configurato.");

  // Lifecycle writes use dedicated transactional RPCs. Background sync no
  // longer upserts condominium rows, so these operations must not wait behind
  // unrelated workspace synchronization.
  const { data: condominium, error: lookupError } = await supabase
    .from("condominiums")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("legacy_id", legacyId)
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (!condominium?.id) throw new Error("Condominio non trovato sul server.");

  const { error: archiveError } = await supabase.rpc("archive_condominium", {
    p_workspace_id: workspaceId,
    p_condominium_id: condominium.id,
    p_reason: reason ?? null,
  });
  if (archiveError) throw archiveError;

  const { data, error } = await supabase
    .from("condominiums")
    .select("archived_at, archived_by, archive_reason, data")
    .eq("id", condominium.id)
    .eq("workspace_id", workspaceId)
    .single();
  if (error) throw error;
  return data;
}

export async function restoreCondominium(workspaceId: string, legacyId: number) {
  if (!supabase) throw new Error("Supabase non configurato.");

  const { data: condominium, error: lookupError } = await supabase
    .from("condominiums")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("legacy_id", legacyId)
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (!condominium?.id) throw new Error("Condominio non trovato sul server.");

  const { error: restoreError } = await supabase.rpc("restore_condominium", {
    p_workspace_id: workspaceId,
    p_condominium_id: condominium.id,
  });
  if (restoreError) throw restoreError;
}

export async function claimFirstWorkspaceAdmin(workspaceId?: string | null) {
  if (!supabase) throw new Error("Supabase non configurato.");

  const { data, error } = await supabase.rpc("claim_first_workspace_admin", {
    p_workspace_id: workspaceId ?? null,
  });

  if (error) throw error;
  return data as string;
}

function isRetryableBackendSyncError(error: unknown): boolean {
  const candidate = error as { name?: string; message?: string; status?: number; code?: string } | null;
  const status = Number(candidate?.status ?? 0);
  if ([0, 408, 425, 429, 500, 502, 503, 504].includes(status)) return true;
  if (candidate?.name === "TypeError" && /fetch|network/i.test(String(candidate.message ?? ""))) return true;
  return /failed to fetch|network request failed|networkerror|temporarily unavailable/i.test(
    String(candidate?.message ?? error ?? "")
  );
}

function waitForBackendSyncRetry(delayMs: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, delayMs));
}

export function syncBackendState(
  workspaceId: string,
  state: BackendState,
  allowedModules: string[] | null = null
) {
  return enqueueBackendSync(async () => {
    let lastError: unknown;
    // Workspace synchronization consists of idempotent upserts and read/verify
    // operations. Retry only transient transport/server failures; never retry
    // authorization, validation, constraint, or other permanent 4xx errors.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await syncBackendStateNow(workspaceId, state, allowedModules);
      } catch (error) {
        lastError = error;
        if (!isRetryableBackendSyncError(error) || attempt === 2) throw error;
        await waitForBackendSyncRetry(400 * (2 ** attempt));
      }
    }
    throw lastError;
  });
}

function parseBethagAmount(value: unknown): number {
  return parseSharedBethagAmount(value, 0);
}

function parseBethagDate(value: unknown): string {
  return parseInvoiceDate(value);
}

function extractBethagDocumentData(data: unknown): Record<string, any> {
  const root = data && typeof data === "object" ? data as Record<string, any> : {};
  const nested = typeof root.extractedData === "string"
    ? (() => { try { return JSON.parse(root.extractedData); } catch { return {}; } })()
    : (root.extractedData && typeof root.extractedData === "object" ? root.extractedData : {});
  return { ...root, ...nested };
}

export async function reconcileCondominiumWork(workspaceId: string, workId: string) {
  if (!supabase) throw new Error("Supabase non configurato.");
  return enqueueBackendSync(async () => {
    const { data: work, error: workError } = await supabase.from("condominium_works").select("id,title,condominium_id,estimated_amount,approved_amount,actual_amount").eq("workspace_id", workspaceId).eq("id", workId).maybeSingle();
    if (workError) throw workError;
    if (!work) throw new Error("Lavoro non trovato.");
    const links = await loadCondominiumWorkReconciliationRows(supabase, "condominium_work_documents", workspaceId, {
      workId, select: "document_id,title",
    });
    const documentLegacyIds = links.map((x: any) => Number(x.document_id)).filter((id: number) => Number.isFinite(id));
    const docs = documentLegacyIds.length
      ? await loadCondominiumWorkReconciliationRows(supabase, "documents", workspaceId, {
          legacyIds: documentLegacyIds, select: "id,legacy_id,title,category,data",
        })
      : [];
    const invoices = docs.map((doc: any) => {
      const d = extractBethagDocumentData(doc.data);
      const amount = parseBethagAmount(d.invoiceAmount ?? d.amount ?? d.totalAmount ?? d.importo ?? d.importoTotale ?? d.expenseAmount);
      const type = String(doc.category ?? "").toLowerCase() + " " + String(d.documentType ?? d.aiDocumentType ?? "").toLowerCase();
      const confirmed = String(d.invoiceConfirmation?.status ?? "").toLowerCase() === "confermato";
      const isInvoice = type.includes("fattur") || confirmed;
      return isInvoice ? { id: doc.id, legacyId: doc.legacy_id, title: doc.title, amount } : null;
    }).filter(Boolean);
    const progress = await loadCondominiumWorkReconciliationRows(supabase, "condominium_work_progress", workspaceId, {
      workId, select: "progress_no,title,amount,paid_amount,ledger_entry_id",
    });
    progress.sort((a: any, b: any) => Number(a.progress_no || 0) - Number(b.progress_no || 0));
    const ledger = await loadCondominiumWorkReconciliationRows(supabase, "condominium_ledger_entries", workspaceId, {
      condominiumId: work.condominium_id, direction: "Uscita",
      select: "id,amount,payment_status,description,data,document_id",
    });
    const invoiceDocumentIds = new Set((docs ?? []).filter((doc: any) => (invoices as any[]).some((invoice: any) => invoice.id === doc.id)).map((doc: any) => doc.id));
    const invoiceLedger = ledger.filter((entry: any) => entry.document_id && invoiceDocumentIds.has(entry.document_id));
    const salLedger = (ledger ?? []).filter((entry: any) =>
      progress.some((p: any) => p.ledger_entry_id === entry.id) ||
      (entry.data?.source === "condominium_work_progress" && entry.data?.workId === workId)
    );
    const linkedLedger = [...invoiceLedger, ...salLedger.filter((entry: any) => !invoiceLedger.some((invoiceEntry: any) => invoiceEntry.id === entry.id))];
    const invoiceAmount = (invoices as any[]).reduce((sum, x) => sum + Number(x.amount || 0), 0);
    const salAmount = (progress ?? []).reduce((sum: number, x: any) => sum + Number(x.amount || 0), 0);
    const invoiceAccountingAmount = invoiceLedger.reduce((sum: number, x: any) => sum + Number(x.amount || 0), 0);
    const salAccountingAmount = salLedger.reduce((sum: number, x: any) => sum + Number(x.amount || 0), 0);
    const accountingAmount = invoiceAccountingAmount || salAccountingAmount;
    const approvedAmount = Number(work.approved_amount || 0);
    const expectedAmount = approvedAmount || Number(work.estimated_amount || 0);
    return {
      workId, title: work.title, invoiceCount: (invoices as any[]).length, invoiceAmount, salAmount,
      accountingAmount, invoiceAccountingAmount, salAccountingAmount, approvedAmount,
      estimatedAmount: Number(work.estimated_amount || 0), expectedAmount,
      residualToInvoices: invoiceAmount - salAmount,
      residualToAccounting: invoiceAmount - (invoiceAccountingAmount || salAccountingAmount),
      residualToExpected: expectedAmount - invoiceAmount,
      documents: invoices, progress: progress ?? [], ledger: linkedLedger
    };
  });
}

export async function syncCondominiumWorkDocuments(workspaceId: string, workId: string, condominiumId: string, legacyDocumentIds: number[]) {
  if (!supabase) throw new Error("Supabase non configurato.");
  return enqueueBackendSync(async () => {
    const requestedDocumentIds = Array.from(new Set((legacyDocumentIds ?? []).map(Number).filter((id) => Number.isFinite(id))));
    const { data: docs, error: docsError } = await supabase
      .from("documents")
      .select("id,legacy_id,title,data,category")
      .eq("workspace_id", workspaceId)
      .in("legacy_id", requestedDocumentIds.length ? requestedDocumentIds : [-1]);
    if (docsError) throw docsError;

    const { data: existingLinks, error: existingLinksError } = await supabase
      .from("condominium_work_documents")
      .select("document_id")
      .eq("workspace_id", workspaceId)
      .eq("work_id", workId);
    if (existingLinksError) throw existingLinksError;

    const existingLegacyIds = (existingLinks ?? []).map((row: any) => Number(row.document_id)).filter((id) => Number.isFinite(id));
    let existingDocs: any[] = [];
    if (existingLegacyIds.length) {
      const { data: existingDocsRows, error: existingDocsError } = await supabase
        .from("documents")
        .select("id,legacy_id,title,data,category")
        .eq("workspace_id", workspaceId)
        .in("legacy_id", existingLegacyIds);
      if (existingDocsError) throw existingDocsError;
      existingDocs = existingDocsRows ?? [];
    }
    const requestedSet = new Set(requestedDocumentIds);
    const protectedDocuments = existingLegacyIds.filter((legacyId) => {
      const doc = existingDocs.find((item: any) => Number(item.legacy_id) === legacyId);
      const data = doc?.data && typeof doc.data === "object" ? doc.data : {};
      const confirmed = String(data.invoiceConfirmation?.status ?? "").toLowerCase() === "confermato";
      const isInvoice = String(doc?.category ?? "").toLowerCase().includes("fattur") || confirmed;
      return isInvoice;
    });
    const removedProtected = protectedDocuments.filter((legacyId) => !requestedSet.has(legacyId));
    if (removedProtected.length) {
      throw new Error("Il lavoro contiene una fattura già confermata e contabilizzata: il collegamento non può essere rimosso con un semplice salvataggio del lavoro. Gestisci prima la fattura e la relativa scrittura contabile.");
    }

    const missingRequested = requestedDocumentIds.filter((legacyId) => !(docs ?? []).some((doc: any) => Number(doc.legacy_id) === legacyId));
    if (missingRequested.length) {
      throw new Error("Uno o più documenti selezionati per il lavoro non sono più disponibili nel workspace. Il salvataggio è stato annullato per evitare di perdere collegamenti esistenti.");
    }

    const existingSet = new Set(existingLegacyIds);
    const documentsToRemove = existingLegacyIds.filter((legacyId) => !requestedSet.has(legacyId));
    if (documentsToRemove.length) {
      const { error: deleteError } = await supabase
        .from("condominium_work_documents")
        .delete()
        .eq("workspace_id", workspaceId)
        .eq("work_id", workId)
        .in("document_id", documentsToRemove);
      if (deleteError) throw deleteError;
    }

    const rows = (docs ?? [])
      .filter((doc: any) => requestedSet.has(Number(doc.legacy_id)) && !existingSet.has(Number(doc.legacy_id)))
      .map((doc: any) => ({ workspace_id: workspaceId, condominium_id: condominiumId, work_id: workId, document_id: doc.legacy_id, title: doc.title || null }));
    if (!rows.length) return (docs ?? []).filter((doc: any) => requestedSet.has(Number(doc.legacy_id)));
    const { data, error } = await supabase.from("condominium_work_documents").insert(rows).select("*");
    if (error) throw error;
    return data ?? [];
  });
}

export async function recordCondominiumWorkEvent(workspaceId: string, workId: string, condominiumId: string, event: { eventType: string; title: string; description?: string; amount?: number; data?: any }) {
  if (!supabase) throw new Error("Supabase non configurato.");
  return enqueueBackendSync(async () => {
    const { data, error } = await supabase.from("condominium_work_events").insert({ workspace_id: workspaceId, condominium_id: condominiumId, work_id: workId, event_type: event.eventType, event_date: new Date().toISOString(), title: event.title, description: event.description ?? null, amount: event.amount ?? null, data: event.data ?? {} }).select("*").single();
    if (error) throw error;
    return data;
  });
}

export async function saveCondominiumWorkProgress(workspaceId: string, workId: string, input: { progressNo: number; progressDate: string; title: string; status: string; percentage: number | string; amount: number; paidAmount: number; notes: string; registerAccounting: boolean; }) {
  if (!supabase) throw new Error("Supabase non configurato.");
  return enqueueBackendSync(async () => {
    const { data: work, error: workError } = await supabase.from("condominium_works").select("id,condominium_id,supplier_id,title,category,data,start_date,expected_end_date").eq("workspace_id", workspaceId).eq("id", workId).maybeSingle();
    if (workError) throw workError;
    if (!work) throw new Error("Lavoro non trovato sul server.");

    const amount = Math.max(0, Number(input.amount) || 0);
    const paidAmount = Math.max(0, Number(input.paidAmount) || 0);

    if (paidAmount > amount + 0.000001) {
      throw new Error("L'importo pagato non può essere superiore all'importo del SAL.");
    }

    let ledgerSupplierId: string | null = null;
    const legacySupplierId = Number(work.data?.supplierId);
    if (Number.isFinite(legacySupplierId) && legacySupplierId > 0) {
      const { data: supplier, error: supplierError } = await supabase
        .from("suppliers")
        .select("id")
        .eq("workspace_id", workspaceId)
        .eq("legacy_id", legacySupplierId)
        .maybeSingle();
      if (supplierError) throw supplierError;
      ledgerSupplierId = supplier?.id ?? null;
    }

    const { data: existingProgress, error: existingProgressError } = await supabase.from("condominium_work_progress").select("id,ledger_entry_id,amount,paid_amount,progress_date,title,notes").eq("workspace_id", workspaceId).eq("work_id", workId).eq("progress_no", input.progressNo).maybeSingle();
    if (existingProgressError) throw existingProgressError;

    const { data: neighbouringProgress, error: neighbouringProgressError } = await supabase
      .from("condominium_work_progress")
      .select("progress_no,progress_date,percentage")
      .eq("workspace_id", workspaceId)
      .eq("work_id", workId)
      .neq("progress_no", input.progressNo)
      .order("progress_no", { ascending: true });
    if (neighbouringProgressError) throw neighbouringProgressError;

    const validatedSequence = validateWorkProgressSequence({
      rows: neighbouringProgress ?? [],
      progressNo: input.progressNo,
      progressDate: input.progressDate,
      percentage: input.percentage,
      workStartDate: work.start_date,
      expectedEndDate: work.expected_end_date,
      isNew: !existingProgress,
    });

    let ledgerEntryId: string | null = existingProgress?.ledger_entry_id ?? null;
    if (existingProgress?.ledger_entry_id && !input.registerAccounting) {
      const accountingFieldsChanged =
        Math.abs(Number(existingProgress.amount || 0) - amount) > 0.000001 ||
        Math.abs(Number(existingProgress.paid_amount || 0) - paidAmount) > 0.000001 ||
        String(existingProgress.progress_date || "").slice(0, 10) !== String(input.progressDate) ||
        String(existingProgress.title || "") !== String(input.title || ("SAL " + input.progressNo)) ||
        String(existingProgress.notes || "") !== String(input.notes || "");
      if (accountingFieldsChanged) {
        throw new Error("Il SAL è già contabilizzato: per modificare importo, pagato, data o descrizione devi usare «Salva + Contabilità», così BETHAG mantiene allineata la scrittura contabile.");
      }
    }
    if (input.registerAccounting) {
      if (existingProgress?.ledger_entry_id) {
        if (amount <= 0) {
          throw new Error("Un SAL già contabilizzato non può essere portato a zero. Occorre gestire lo storno della scrittura contabile prima di azzerarlo.");
        }
        const { data: existingLedger, error: existingLedgerError } = await supabase
          .from("condominium_ledger_entries")
          .select("id,fiscal_year_id")
          .eq("workspace_id", workspaceId)
          .eq("id", existingProgress.ledger_entry_id)
          .maybeSingle();
        if (existingLedgerError) throw existingLedgerError;
        if (!existingLedger?.id) throw new Error("La scrittura contabile collegata al SAL non è più disponibile.");
        const { data: fiscalYear, error: fiscalYearError } = await supabase
          .from("condominium_fiscal_years")
          .select("id,status")
          .eq("workspace_id", workspaceId)
          .eq("condominium_id", work.condominium_id)
          .lte("start_date", validatedSequence.progressDate)
          .gte("end_date", validatedSequence.progressDate)
          .maybeSingle();
        if (fiscalYearError) throw fiscalYearError;
        if (!fiscalYear?.id) throw new Error("La data del SAL non ricade in alcun esercizio contabile del condominio.");
        if (String(fiscalYear.id) !== String(existingLedger.fiscal_year_id)) {
          throw new Error("La modifica della data del SAL sposterebbe la scrittura in un esercizio diverso. Gestisci la scrittura contabile nel relativo esercizio prima di modificare la data.");
        }
        if (fiscalYear.status !== "Aperto") {
          throw new Error("L'esercizio contabile del SAL è chiuso: la scrittura non può essere modificata.");
        }
        ledgerEntryId = existingProgress.ledger_entry_id;
        const { data: updatedLedger, error: ledgerUpdateError } = await supabase.from("condominium_ledger_entries").update({
          amount,
          entry_date: input.progressDate,
          payment_status: paidAmount >= amount ? "Pagato" : paidAmount > 0 ? "Parzialmente pagato" : "Da pagare",
          description: (work.title || "Lavoro condominiale") + " — " + (input.title || "SAL " + input.progressNo),
          notes: input.notes || null
        }).eq("workspace_id", workspaceId).eq("id", ledgerEntryId).select("id");
        if (ledgerUpdateError) throw ledgerUpdateError;
        if (!updatedLedger?.length) throw new Error("La scrittura contabile del SAL non è stata aggiornata: nessun movimento corrispondente trovato.");
      } else {
        const { data: fiscalYear, error: fiscalYearError } = await supabase
          .from("condominium_fiscal_years")
          .select("id,status")
          .eq("workspace_id", workspaceId)
          .eq("condominium_id", work.condominium_id)
          .eq("status", "Aperto")
          .lte("start_date", input.progressDate)
          .gte("end_date", input.progressDate)
          .maybeSingle();
        if (fiscalYearError) throw fiscalYearError;
        if (!fiscalYear?.id) throw new Error("Non esiste un esercizio contabile aperto che comprenda la data del SAL. Apri l'esercizio corretto prima di registrare il SAL.");
        const { data: ledger, error: ledgerError } = await supabase.from("condominium_ledger_entries").insert({
          workspace_id: workspaceId, condominium_id: work.condominium_id, fiscal_year_id: fiscalYear.id,
          entry_date: input.progressDate, direction: "Uscita", category: work.category || "Lavori e manutenzioni",
          description: (work.title || "Lavoro condominiale") + " — " + (input.title || "SAL " + input.progressNo),
          amount, payment_status: paidAmount >= amount ? "Pagato" : paidAmount > 0 ? "Parzialmente pagato" : "Da pagare",
          supplier_id: ledgerSupplierId, notes: input.notes || null,
          data: { source: "condominium_work_progress", workId, progressNo: input.progressNo }
        }).select("id").single();
        if (ledgerError) throw ledgerError;
        ledgerEntryId = ledger.id;
      }
    }

    const { data: previousProgressRows, error: previousProgressError } = await supabase.from("condominium_work_progress").select("progress_no,amount").eq("workspace_id", workspaceId).eq("work_id", workId);
    if (previousProgressError) throw previousProgressError;
    const previousAmount = (previousProgressRows ?? []).filter((row: any) => Number(row.progress_no) !== Number(input.progressNo)).reduce((sum: number, row: any) => sum + (Number(row.amount) || 0), 0);
    const cumulativeActualAmount = previousAmount + Math.max(0, amount);

    const { data: progress, error: progressError } = await supabase.from("condominium_work_progress").upsert({
      workspace_id: workspaceId, condominium_id: work.condominium_id, work_id: work.id,
      progress_no: input.progressNo, progress_date: validatedSequence.progressDate, title: input.title || ("SAL " + input.progressNo),
      status: input.status, percentage: validatedSequence.percentage, amount: Math.max(0, amount),
      paid_amount: Math.max(0, paidAmount), notes: input.notes || null, ledger_entry_id: ledgerEntryId
    }, { onConflict: "work_id,progress_no" }).select("*").single();
    if (progressError) throw progressError;

    const { data: budgetReference, error: budgetReferenceError } = await supabase
      .from("condominium_works")
      .select("estimated_amount,approved_amount")
      .eq("workspace_id", workspaceId)
      .eq("id", workId)
      .maybeSingle();
    if (budgetReferenceError) throw budgetReferenceError;
    const approvedAmount = Number(budgetReference?.approved_amount || 0);
    const estimatedAmount = Number(budgetReference?.estimated_amount || 0);
    const budgetReferenceAmount = approvedAmount > 0 ? approvedAmount : estimatedAmount;
    const budgetWarning = budgetReferenceAmount > 0 && cumulativeActualAmount > budgetReferenceAmount + 0.01
      ? {
          type: approvedAmount > 0 ? "approved_amount_exceeded" : "estimated_amount_exceeded",
          referenceAmount: budgetReferenceAmount,
          cumulativeActualAmount,
          exceededBy: cumulativeActualAmount - budgetReferenceAmount,
        }
      : null;

    const { error: workUpdateError } = await supabase.from("condominium_works").update({
      status: validatedSequence.percentage >= 100
        ? "Completato"
        : validatedSequence.percentage > 0
          ? "In corso"
          : work.status === "Completato"
            ? "In corso"
            : work.status,
      actual_end_date: validatedSequence.percentage >= 100 ? validatedSequence.progressDate : null
    }).eq("workspace_id", workspaceId).eq("id", workId);
    if (workUpdateError) throw workUpdateError;
    return { ...progress, cumulativeActualAmount, budgetWarning };
  });
}

export async function deleteCondominiumWork(workspaceId: string, id: string) {
  if (!supabase) throw new Error("Supabase non configurato.");
  return enqueueBackendSync(async () => {
    const { data: work, error: workError } = await supabase
      .from("condominium_works")
      .select("id,title")
      .eq("workspace_id", workspaceId)
      .eq("id", id)
      .maybeSingle();
    if (workError) throw workError;
    if (!work) throw new Error("Lavoro non trovato o già eliminato: nessuna eliminazione eseguita.");

    const progressRows = await loadCondominiumWorkDeletionRows(
      supabase,
      "condominium_work_progress",
      workspaceId,
      id,
      { select: "id,progress_no,ledger_entry_id,payment_entry_id" }
    );
    const hasAccountingProgress = progressRows.some((row: any) => Boolean(row.ledger_entry_id) || Boolean(row.payment_entry_id));
    const linkedLedger = await loadLinkedWorkLedgerRows(supabase, workspaceId, id);

    const linkedDocuments = await loadCondominiumWorkDeletionRows(
      supabase,
      "condominium_work_documents",
      workspaceId,
      id,
      { select: "id,document_id" }
    );
    const linkedLegacyIds = Array.from(new Set(linkedDocuments.map((row: any) => row.document_id)));
    const documents = linkedLegacyIds.length
      ? await loadCondominiumWorkDeletionRows(
        supabase,
        "documents",
        workspaceId,
        id,
        { legacyIds: linkedLegacyIds, select: "id,legacy_id,category,data" }
      )
      : [];
    const linkedInvoiceCount = documents.filter((doc: any) => {
      const data = doc.data && typeof doc.data === "object" ? doc.data : {};
      return String(doc.category ?? "").toLowerCase().includes("fattur") ||
        String(data.invoiceConfirmation?.status ?? "").toLowerCase() === "confermato";
    }).length;

    if (hasAccountingProgress || (linkedLedger ?? []).length > 0) {
      throw new Error("Il lavoro non può essere eliminato perché presenta registrazioni contabili collegate. Prima occorre gestire o stornare le scritture contabili; in questo modo BETHAG evita di lasciare movimenti finanziari senza il relativo lavoro.");
    }
    if (linkedInvoiceCount > 0) {
      throw new Error("Il lavoro non può essere eliminato perché contiene una o più fatture collegate. Gestisci prima il collegamento e la relativa contabilizzazione per evitare di perdere la tracciabilità dell'intervento.");
    }

    const { data: deletedWork, error: deleteError } = await supabase
      .from("condominium_works")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("id", id)
      .select("id")
      .maybeSingle();
    if (deleteError) throw deleteError;
    if (!deletedWork?.id || String(deletedWork.id) !== String(id)) {
      throw new Error("Lavoro non trovato o già eliminato: nessuna eliminazione eseguita.");
    }
  });
}

export async function deleteWorkspaceRecord(
  workspaceId: string,
  table: "documents" | "deadlines" | "assemblies" | "suppliers" | "activities" | "communications",
  legacyId: number
) {
  if (!supabase) throw new Error("Supabase non configurato.");

  return enqueueBackendSync(async () => {
    const allowedTables = ["documents", "deadlines", "assemblies", "suppliers", "activities", "communications"] as const;
    if (!allowedTables.includes(table)) {
      throw new Error("Tabella non autorizzata.");
    }

    const { data, error } = await supabase
      .from(table)
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("legacy_id", legacyId)
      .select("legacy_id");

    if (error) throw error;
    if (!data?.length) throw new Error("Record non trovato o già eliminato.");
  });
}


export async function deletePortalMember(workspaceId: string, legacyId: number) {
  if (!supabase) throw new Error("Supabase non configurato.");

  return enqueueBackendSync(async () => {
    const { data, error } = await supabase
      .from("portal_access")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("legacy_id", legacyId)
      .select("id");

    if (error) throw error;
    if (!data?.length) throw new Error("Accesso al Portale non trovato o già eliminato.");
  });
}

export async function deleteCondominium(workspaceId: string, legacyId: number, securityCode?: string) {
  if (!supabase) throw new Error("Supabase non configurato.");

  return enqueueBackendSync(async () => {
    const { data, error } = await supabase.rpc("delete_condominium_with_storage_paths", {
      p_workspace_id: workspaceId,
      p_legacy_id: legacyId,
      p_security_code: securityCode ?? null,
    });
    if (error) {
      try {
        await runCondominiumStorageCleanupRecovery(workspaceId, null, 3);
      } catch {
        // Keep the original RPC error; the durable outbox remains recoverable.
      }
      throw error;
    }

    let deletionJob;
    try {
      deletionJob = parseCondominiumStorageDeletionJob(data);
    } catch (snapshotError) {
      const recovery = await runCondominiumStorageCleanupRecovery(workspaceId, null, 3);
      return {
        databaseDeleted: true,
        storageDeleted: false,
        failedStoragePaths: recovery.failedPaths,
        storageErrors: [{
          message: snapshotError instanceof Error
            ? snapshotError.message
            : "Risposta di cancellazione non valida; verificare la coda Storage persistente.",
        }],
        cleanupPending: true,
      };
    }

    const recovery = await runCondominiumStorageCleanupRecovery(workspaceId, deletionJob.cleanupId, 5);
    return {
      databaseDeleted: true,
      storageDeleted: !recovery.pending,
      failedStoragePaths: recovery.failedPaths,
      storageErrors: recovery.pending
        ? [{
            message: "Pulizia Storage registrata nell'outbox e ancora in attesa di conferma." +
              (recovery.errorCodes.length ? " Codici: " + recovery.errorCodes.join(", ") : ""),
          }]
        : [],
      cleanupId: deletionJob.cleanupId,
      cleanupPending: recovery.pending,
    };
  });
}

export async function deleteCondominiumUnit(
  workspaceId: string,
  condominiumId: number,
  unitId: string
) {
  if (!supabase) throw new Error("Supabase non configurato.");

  return enqueueBackendSync(async () => {
    const { data: condominium, error: condominiumError } = await supabase
      .from("condominiums")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("legacy_id", condominiumId)
      .maybeSingle();

    if (condominiumError) throw condominiumError;
    if (!condominium?.id) throw new Error("Condominio non trovato sul server.");

    const { data, error } = await supabase
      .from("condominium_units")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("condominium_id", condominium.id)
      .eq("id", unitId)
      .select("id");

    if (error) throw error;
    if (!data?.length) throw new Error("Unità non trovata o già eliminata.");
  });
}

export async function deleteCondominiumMember(
  workspaceId: string,
  condominiumId: number,
  legacyId: number
) {
  if (!supabase) throw new Error("Supabase non configurato.");

  return enqueueBackendSync(async () => {
    const { data: condominium, error: condominiumError } = await supabase
      .from("condominiums")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("legacy_id", condominiumId)
      .maybeSingle();

    if (condominiumError) throw condominiumError;
    if (!condominium?.id) return;

    // Keep member deletion as one database mutation. The BEFORE DELETE guard
    // rejects members with financial history; AFTER DELETE triggers deactivate
    // Portal access and remove the legacy owner reference in the same transaction.
    // Do not duplicate trigger cleanup with a client-side JSONB read/modify/write:
    // that stale write can overwrite a concurrent co-owner save.
    const { data: deletedMemberRows, error } = await supabase
      .from("condominium_members")
      .delete()
      .eq("condominium_id", condominium.id)
      .eq("legacy_id", legacyId)
      .select("id");

    if (error) throw error;
    if (!deletedMemberRows?.length) {
      throw new Error("Condòmino non trovato o già eliminato.");
    }
  });
}

export async function storeWorkspaceDocuments(
  workspaceId: string,
  files: File[],
  condominiumId?: string
): Promise<any[]> {
  if (!supabase) throw new Error("Supabase non configurato.");
  if (!workspaceId) throw new Error("Workspace non disponibile.");
  if (!files.length) return [];

  return uploadTemporaryStorageFiles(files, {
    createRecord: (file: File) => {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const pathPrefix = condominiumId ? workspaceId + "/" + condominiumId : workspaceId;
      const path = pathPrefix + "/" + Date.now() + "-" + Math.random().toString(36).slice(2, 10) + "-" + safeName;
      return { name: file.name, path, type: file.type || "application/octet-stream", size: file.size, lastModified: file.lastModified };
    },
    uploadFile: async (file: File, record: any) => {
      return supabase.storage.from("bethag-documents").upload(record.path, file, {
        upsert: false,
        contentType: file.type || "application/octet-stream",
        cacheControl: "3600",
      }).then(response => {
        if (response?.error) {
          const error = new Error(`Impossibile memorizzare "${file.name}": ${response.error.message}`);
          Object.assign(error, response.error);
          throw error;
        }
        return response;
      });
    },
    removeFile: deleteWorkspaceStoredFile,
  });
}

export async function deleteWorkspaceStoredFile(path: string): Promise<void> {
  if (!supabase) throw new Error("Supabase non configurato.");
  if (!path) return;
  const response = await supabase.storage.from("bethag-documents").remove([path]);
  const error = response?.error;
  const retryAfter = error ? readStorageRetryAfter(error, path) : null;
  if (error && Number(error.status) !== 404) {
    const cleanupError = new Error(`Impossibile eliminare il file memorizzato: ${error.message}`);
    (cleanupError as any).status = error.status;
    if (retryAfter !== undefined && retryAfter !== null) {
      (cleanupError as any).retryAfter = retryAfter;
    }
    throw cleanupError;
  }
  if (!error) assertTemporaryStorageRemoval(response, path);
}


export async function storeCondominiumDocuments(
  workspaceId: string,
  files: File[]
): Promise<any[]> {
  if (!supabase) throw new Error("Supabase non configurato.");
  if (!workspaceId) throw new Error("Workspace non disponibile.");
  if (!files.length) return [];

  return uploadTemporaryStorageFiles(files, {
    createRecord: (file: File) => {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const path = workspaceId + "/" + Date.now() + "-" + Math.random().toString(36).slice(2, 10) + "-" + safeName;
      return { name: file.name, path, type: file.type || "application/octet-stream", size: file.size, lastModified: file.lastModified };
    },
    uploadFile: async (file: File, record: any) => {
      return supabase.storage.from("bethag-documents").upload(record.path, file, {
        upsert: false,
        contentType: file.type || "application/octet-stream",
        cacheControl: "3600",
      }).then(response => {
        if (response?.error) {
          const error = new Error(`Impossibile memorizzare "${file.name}": ${response.error.message}`);
          Object.assign(error, response.error);
          throw error;
        }
        return response;
      });
    },
    removeFile: deleteWorkspaceStoredFile,
  });
}

export async function analyzeWorkspaceStoredDocumentsWithAI(
  workspaceId: string,
  files: Array<{ filename: string; storagePath: string; mimeType?: string }>
): Promise<any> {
  if (!supabase) throw new Error("Supabase non configurato.");
  if (!workspaceId || !files.length) throw new Error("Workspace o documenti mancanti.");

  const { data, error } = await supabase.functions.invoke("bethag-ai-document", {
    body: { workspaceId, files },
  });
  if (error) throw error;
  if (!data?.draft) throw new Error(data?.error ?? "L'AI non ha restituito una proposta.");
  return data.draft;
}

export async function analyzeWorkspaceDocumentsWithAI(
  workspaceId: string,
  files: File[]
): Promise<any> {
  if (!supabase) throw new Error("Supabase non configurato.");
  if (!workspaceId || !files.length) throw new Error("Workspace o documenti mancanti.");

  const stored = await storeWorkspaceDocuments(workspaceId, files);
  return runWithTemporaryStorageCleanup({
    stored,
    analyze: (items: any[]) => analyzeWorkspaceStoredDocumentsWithAI(
      workspaceId,
      items.map((item: any) => ({
        filename: item.name,
        storagePath: item.path,
        mimeType: item.type,
      }))
    ),
    removeFile: deleteWorkspaceStoredFile,
  });
}

export async function analyzeCondominiumStoredDocumentsWithAI(
  workspaceId: string,
  files: Array<{ filename: string; storagePath: string; mimeType?: string }>
): Promise<any> {
  if (!supabase) throw new Error("Supabase non configurato.");
  if (!workspaceId || !files.length) throw new Error("Workspace o documenti mancanti.");

  const { data, error } = await supabase.functions.invoke("bethag-ai-condominium", {
    body: { workspaceId, files },
  });
  if (error) throw error;
  if (!data?.draft) throw new Error(data?.error ?? "L'AI non ha restituito una proposta.");
  return data.draft;
}

export async function analyzeCondominiumDocumentsWithAI(
  workspaceId: string,
  files: File[]
): Promise<any> {
  if (!supabase) throw new Error("Supabase non configurato.");
  if (!files.length) throw new Error("Nessun documento selezionato.");

  const stored = await storeCondominiumDocuments(workspaceId, files);
  return runWithTemporaryStorageCleanup({
    stored,
    analyze: (items: any[]) => analyzeCondominiumStoredDocumentsWithAI(
      workspaceId,
      items.map((item: any) => ({
        filename: item.name,
        storagePath: item.path,
        mimeType: item.type,
      }))
    ),
    removeFile: deleteWorkspaceStoredFile,
  });
}


export async function createCondominiumCreationIntake(
  workspaceId: string,
  payload: {
    source?: "AI" | "Importazione" | "Manuale";
    sourceDocuments?: any[];
    extractedData?: Record<string, any>;
    structure?: Record<string, any>;
    validationErrors?: any[];
    warnings?: any[];
    notes?: string;
  }
) {
  if (!supabase) throw new Error("Supabase non configurato.");

  return enqueueBackendSync(async () => {
    const { data: userResult, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!userResult.user) throw new Error("Sessione utente non disponibile.");

    const { data, error } = await supabase
      .from("condominium_creation_intakes")
      .insert({
        workspace_id: workspaceId,
        source: payload.source ?? "AI",
        status: "Da verificare",
        source_documents: payload.sourceDocuments ?? [],
        extracted_data: payload.extractedData ?? {},
        structure: payload.structure ?? {},
        validation_errors: payload.validationErrors ?? [],
        warnings: payload.warnings ?? [],
        notes: payload.notes ?? "",
        created_by: userResult.user.id,
      })
      .select("id")
      .single();

    if (error) throw error;
    return data.id as string;
  });
}

export async function confirmCondominiumCreationIntake(
  workspaceId: string,
  intakeId: string,
  payload: {
    extractedData?: Record<string, any>;
    structure?: Record<string, any>;
    validationErrors?: any[];
    warnings?: any[];
    notes?: string;
  }
) {
  if (!supabase) throw new Error("Supabase non configurato.");

  return enqueueBackendSync(async () => {
    const { data: userResult, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!userResult.user) throw new Error("Sessione utente non disponibile.");

    const { data, error } = await supabase
      .from("condominium_creation_intakes")
      .update({
        status: "Confermato",
        extracted_data: payload.extractedData ?? {},
        structure: payload.structure ?? {},
        validation_errors: payload.validationErrors ?? [],
        warnings: payload.warnings ?? [],
        notes: payload.notes ?? "",
        confirmed_by: userResult.user.id,
        confirmed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("workspace_id", workspaceId)
      .eq("id", intakeId)
      .select("id, status")
      .single();

    if (error) throw error;
    return data;
  });
}

export async function cancelCondominiumCreationIntake(
  workspaceId: string,
  intakeId: string
) {
  if (!supabase) throw new Error("Supabase non configurato.");

  return enqueueBackendSync(async () => {
    const { data, error } = await supabase
      .from("condominium_creation_intakes")
      .update({
        status: "Annullato",
        updated_at: new Date().toISOString(),
      })
      .eq("workspace_id", workspaceId)
      .eq("id", intakeId)
      .select("id");

    if (error) throw error;
    if (!data?.length) throw new Error("Pratica di creazione condominio non trovata o già annullata.");
  });
}

export async function confirmCondominiumInvoice(
  workspaceId: string,
  payload: {
    documentLegacyId: number;
    condominiumLegacyId: number;
    extractedData: Record<string, any>;
    supplierId?: string | null;
    workId?: string | null;
  }
) {
  if (!supabase) throw new Error("Supabase non configurato.");
  if (!workspaceId) throw new Error("Workspace non disponibile.");

  return enqueueBackendSync(async () => {
    const { data: condominium, error: condominiumError } = await supabase
      .from("condominiums").select("id").eq("workspace_id", workspaceId)
      .eq("legacy_id", payload.condominiumLegacyId).maybeSingle();
    if (condominiumError) throw condominiumError;
    if (!condominium?.id) throw new Error("Condominio associato alla fattura non trovato.");

    const { data: document, error: documentError } = await supabase
      .from("documents").select("id,data,title").eq("workspace_id", workspaceId)
      .eq("legacy_id", payload.documentLegacyId).maybeSingle();
    if (documentError) throw documentError;
    if (!document?.id) throw new Error("Documento fattura non trovato nel database.");

    const amount = parseBethagAmount(payload.extractedData?.expenseAmount ?? payload.extractedData?.amount ?? payload.extractedData?.totalAmount);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error("L'importo della fattura non è stato riconosciuto con sufficiente certezza. Verificalo prima della conferma.");

    const invoiceDate = parseBethagDate(payload.extractedData?.documentDate ?? payload.extractedData?.invoiceDate);
    if (!invoiceDate) {
      throw new Error("La data della fattura non è stata riconosciuta con sufficiente certezza. Verificala prima della conferma.");
    }
    const invoiceNumber = String(payload.extractedData?.invoiceNumber ?? payload.extractedData?.numeroFattura ?? "").trim();
    const supplierName = String(payload.extractedData?.supplier ?? "").trim();
    const supplierVatNumber = String(
      payload.extractedData?.supplierVatNumber ??
      payload.extractedData?.partitaIva ??
      payload.extractedData?.vatNumber ??
      payload.extractedData?.vat ??
      ""
    ).replace(/[^a-zA-Z0-9]/g, "").toUpperCase();

    let supplierId = payload.supplierId ?? null;
    if (!supplierId) {
      const { data: supplierRows, error: suppliersError } = await supabase
        .from("suppliers").select("id,name,data,condominium_id").eq("workspace_id", workspaceId)
        .or(`condominium_id.eq.${condominium.id},condominium_id.is.null`);
      if (suppliersError) throw suppliersError;
      supplierId = resolveInvoiceSupplierMatch({ supplierRows, supplierName, supplierVatNumber });
    }
    if (!supplierId) throw new Error(supplierName ? `Il fornitore "${supplierName}" non è stato associato automaticamente. Seleziona/crea il fornitore in Anagrafica prima di confermare la fattura.` : "Il fornitore della fattura non è stato riconosciuto. Verificalo prima della conferma.");

    const { data: selectedSupplier, error: selectedSupplierError } = await supabase
      .from("suppliers").select("id,name,data,condominium_id").eq("workspace_id", workspaceId).eq("id", supplierId).maybeSingle();
    if (selectedSupplierError) throw selectedSupplierError;
    if (!selectedSupplier?.id) throw new Error("Il fornitore selezionato non appartiene al workspace corrente.");
    if (selectedSupplier.condominium_id && String(selectedSupplier.condominium_id) !== String(condominium.id)) {
      throw new Error("Il fornitore selezionato non appartiene al condominio della fattura.");
    }
    if (supplierVatNumber) {
      const supplierData = selectedSupplier.data && typeof selectedSupplier.data === "object" ? selectedSupplier.data : {};
      const storedVat = String(supplierData.vatNumber ?? supplierData.partitaIva ?? supplierData.vat ?? supplierData.supplierVatNumber ?? supplierData.piva ?? "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
      if (storedVat && storedVat !== supplierVatNumber) {
        throw new Error(`La partita IVA rilevata (${supplierVatNumber}) non coincide con quella del fornitore selezionato "${selectedSupplier.name}". Verifica il documento prima di confermare la fattura.`);
      }
    }

    const workId = payload.workId ?? null;
    const aiWorkReference = String(
      payload.extractedData?.workReference ??
      payload.extractedData?.riferimentoLavoro ??
      ""
    ).trim();
    if (workId) {
      const { data: work, error: workError } = await supabase.from("condominium_works")
        .select("id,title,category,status,supplier_id,data")
        .eq("workspace_id", workspaceId).eq("condominium_id", condominium.id).eq("id", workId).maybeSingle();
      if (workError) throw workError;
      if (!work?.id) throw new Error("Il lavoro proposto non appartiene al condominio della fattura.");

      if (aiWorkReference) {
        const normalizeWorkReference = (value: unknown) => normalizeInvoiceMatchText(value);
        const reference = normalizeWorkReference(aiWorkReference);
        const workText = normalizeWorkReference([
          work.title,
          work.category,
          work.data?.title,
          work.data?.description,
          work.data?.notes
        ].filter(Boolean).join(" "));
        const referenceTokens = reference.split(/\s+/).filter((token: string) => token.length >= 4);
        const matchedTokens = referenceTokens.filter((token: string) => workText.includes(token));
        const referenceHasUsefulEvidence = referenceTokens.length > 0 && matchedTokens.length > 0;
        if (!referenceHasUsefulEvidence) {
          throw new Error(`Il riferimento al lavoro rilevato dall'AI ("${aiWorkReference}") non trova riscontro nel lavoro selezionato. Verifica manualmente il collegamento prima di confermare la fattura.`);
        }
      }
    }

    const { data: existingWorkLinks, error: existingWorkLinksError } = await supabase
      .from("condominium_work_documents").select("id,work_id")
      .eq("workspace_id", workspaceId).eq("document_id", payload.documentLegacyId).limit(10);
    if (existingWorkLinksError) throw existingWorkLinksError;
    const existingWorkIds = (existingWorkLinks ?? []).map((row: any) => String(row.work_id));
    if (existingWorkIds.length && !workId) {
      throw new Error("La fattura è già collegata a un lavoro. Per confermarla senza lavoro occorre prima rimuovere esplicitamente il collegamento esistente.");
    }
    if (workId && existingWorkIds.some((existingId: string) => existingId !== String(workId))) {
      throw new Error("La fattura è già collegata a un altro lavoro. Rimuovi prima il collegamento precedente oppure verifica manualmente l'associazione.");
    }

    const dataPayload = { source: "ai_invoice_confirmation", invoiceNumber, invoiceDate, supplierName, workId, confirmedAt: new Date().toISOString(), aiExtractedData: payload.extractedData };
    const { data: existingEntry, error: existingEntryError } = await supabase.from("condominium_ledger_entries")
      .select("id,fiscal_year_id").eq("workspace_id", workspaceId).eq("document_id", document.id).eq("direction", "Uscita").limit(1).maybeSingle();
    if (existingEntryError) throw existingEntryError;

    const { data: fiscalYear, error: fiscalYearError } = await supabase.from("condominium_fiscal_years")
      .select("id,status").eq("workspace_id", workspaceId).eq("condominium_id", condominium.id)
      .eq("status", "Aperto").lte("start_date", invoiceDate).gte("end_date", invoiceDate).maybeSingle();
    if (fiscalYearError) throw fiscalYearError;
    if (!fiscalYear?.id) throw new Error("Non esiste un esercizio contabile aperto che comprenda la data della fattura. Apri l'esercizio corretto prima di confermarla.");
    if (existingEntry?.id && String(existingEntry.fiscal_year_id) !== String(fiscalYear.id)) {
      throw new Error("La fattura è già contabilizzata in un esercizio diverso da quello della data indicata. Gestisci prima la scrittura contabile esistente.");
    }

    let ledgerEntryId: string;
    const ledgerPayload = {
      fiscal_year_id: fiscalYear.id, entry_date: invoiceDate, category: "Fattura",
      description: invoiceNumber ? `Fattura ${invoiceNumber} - ${supplierName || "Fornitore"}` : `Fattura - ${supplierName || "Fornitore"}`,
      amount, supplier_id: supplierId, document_id: document.id,
      notes: "Registrazione confermata dall'amministratore a partire dall'analisi AI.",
      data: dataPayload, updated_at: new Date().toISOString(),
    };
    if (existingEntry?.id) {
      const { data: updated, error } = await supabase.from("condominium_ledger_entries").update(ledgerPayload)
        .eq("workspace_id", workspaceId).eq("id", existingEntry.id).select("id").single();
      if (error) throw error;
      ledgerEntryId = updated.id;
    } else {
      const { data: created, error } = await supabase.from("condominium_ledger_entries").insert({
        workspace_id: workspaceId, condominium_id: condominium.id, ...ledgerPayload,
        direction: "Uscita", payment_status: "Da pagare",
      }).select("id").single();
      if (error) throw error;
      ledgerEntryId = created.id;
    }

    if (workId && !existingWorkIds.includes(String(workId))) {
      const { error } = await supabase.from("condominium_work_documents").insert({
        workspace_id: workspaceId, condominium_id: condominium.id, work_id: workId, document_id: payload.documentLegacyId,
        title: document.title ?? "Fattura", notes: invoiceNumber ? `Fattura ${invoiceNumber}` : "Fattura collegata dall'analisi AI.",
      });
      if (error) throw error;
    }

    // Recover the invoice-linked event independently from the work-document link.
    // The partial unique index arbitrates concurrent sessions; a 23505 loser
    // re-reads the exact event and treats the operation as idempotent.
    if (workId) {
      await ensureInvoiceLinkedWorkEvent({
        findExisting: async () => {
          const { data: existingEvent, error: existingEventError } = await supabase
            .from("condominium_work_events")
            .select("id")
            .eq("workspace_id", workspaceId)
            .eq("work_id", workId)
            .eq("event_type", "invoice_linked")
            .contains("data", { documentId: document.id, ledgerEntryId })
            .maybeSingle();
          if (existingEventError) throw existingEventError;
          return existingEvent;
        },
        insert: async () => {
          const { data: insertedEvent, error: eventError } = await supabase
            .from("condominium_work_events")
            .insert({
              workspace_id: workspaceId, condominium_id: condominium.id, work_id: workId, event_type: "invoice_linked",
              event_date: invoiceDate, title: invoiceNumber ? `Fattura ${invoiceNumber} collegata` : "Fattura collegata",
              description: `Fattura ${supplierName || "fornitore"} registrata in Contabilità per ${amount.toFixed(2)} €.`,
              amount, data: { documentId: document.id, ledgerEntryId, supplierId },
            })
            .select("id")
            .maybeSingle();
          return { data: insertedEvent, error: eventError };
        },
      });
    }

    const currentDocumentData = document.data && typeof document.data === "object" ? document.data : {};
    const { error: documentUpdateError } = await supabase.from("documents").update({
      data: { ...currentDocumentData, invoiceConfirmation: { status: "Confermato", invoiceNumber, invoiceDate, amount, supplierId, supplierName, workId, ledgerEntryId, confirmedAt: new Date().toISOString() } },
      updated_at: new Date().toISOString(),
    }).eq("workspace_id", workspaceId).eq("id", document.id);
    if (documentUpdateError) throw documentUpdateError;

    return { ledgerEntryId, supplierId, workId, amount, invoiceNumber, invoiceDate };
  });
}


export async function updateCondominiumRequestStatus(
  workspaceId: string,
  request: any
) {
  if (!supabase) throw new Error("Supabase non configurato.");

  return enqueueBackendSync(async () => {
    const { data, error } = await supabase
      .from("condominium_requests")
      .update({
        title: request.category,
        description: request.description,
        status: request.status,
        data: request,
        updated_at: new Date().toISOString(),
      })
      .eq("workspace_id", workspaceId)
      .eq("legacy_id", request.id)
      .select("id");

    if (error) throw error;
    if (!data?.length) throw new Error("Richiesta non trovata o non più aggiornabile.");
  });
}

export async function confirmCondominiumMemberTransfer(
  workspaceId: string,
  unitId: string,
  outgoingMemberLegacyId: number,
  incomingName: string,
  incomingEmail: string,
  transferDate: string,
  transferType: string = "Vendita",
  notes: string = "",
  data: Record<string, unknown> = {}
) {
  if (!supabase) throw new Error("Supabase non configurato.");

  return enqueueBackendSync(async () => {
    if (!unitId) throw new Error("Unità immobiliare non disponibile.");
    if (!workspaceId) throw new Error("Workspace non disponibile.");

    const { data: outgoing, error: outgoingError } = await supabase
      .from("condominium_members")
      .select("id,condominium_id,unit_id,legacy_id,data")
      .eq("legacy_id", outgoingMemberLegacyId)
      .eq("unit_id", unitId)
      .maybeSingle();

    if (outgoingError) throw outgoingError;
    if (!outgoing?.id) throw new Error("Proprietario uscente non trovato nel server.");
    if (String(outgoing.unit_id) !== String(unitId)) {
      throw new Error("Il proprietario selezionato non è associato all'unità indicata.");
    }

    const normalizedIncomingEmail = incomingEmail.trim().toLowerCase();
    if (normalizedIncomingEmail) {
      const { data: duplicateMembers, error: duplicateError } = await supabase
        .from("condominium_members")
        .select("legacy_id,name,email,active")
        .eq("condominium_id", outgoing.condominium_id)
        .eq("active", true)
        .ilike("email", normalizedIncomingEmail)
        .neq("legacy_id", outgoingMemberLegacyId)
        .limit(10);

      if (duplicateError) throw duplicateError;
      if ((duplicateMembers ?? []).length > 0) {
        throw new Error("L'e-mail del nuovo proprietario è già associata a un altro condòmino attivo nello stesso condominio.");
      }
    }

    const { data: transferId, error: transferError } = await supabase.rpc(
      "confirm_condominium_member_transfer",
      {
        p_unit_id: unitId,
        p_outgoing_member_id: outgoing.id,
        p_incoming_name: incomingName.trim(),
        p_incoming_email: incomingEmail.trim().toLowerCase() || null,
        p_incoming_user_id: null,
        p_transfer_date: transferDate,
        p_transfer_type: transferType,
        p_notes: notes.trim(),
        p_data: data,
      }
    );

    if (transferError) throw transferError;

    const normalizedTransferId =
      typeof transferId === "string" && transferId.trim() ? transferId.trim() : null;
    let transferRecord: any = null;
    let transferLookupError: unknown = null;
    let incoming: any = null;
    let incomingLookupError: unknown = null;

    if (normalizedTransferId) {
      try {
        const transferLookup = await supabase
          .from("condominium_member_transfers")
          .select("id,incoming_member_id")
          .eq("workspace_id", workspaceId)
          .eq("condominium_id", outgoing.condominium_id)
          .eq("unit_id", unitId)
          .eq("id", normalizedTransferId)
          .maybeSingle();

        transferRecord = transferLookup.data;
        transferLookupError = transferLookup.error;

        if (!transferLookup.error && transferRecord?.incoming_member_id) {
          try {
            const incomingLookup = await supabase
              .from("condominium_members")
              .select("id,legacy_id,name,email,user_id,active,unit_id,data")
              .eq("id", transferRecord.incoming_member_id)
              .eq("condominium_id", outgoing.condominium_id)
              .eq("unit_id", unitId)
              .eq("active", true)
              .maybeSingle();

            incoming = incomingLookup.data;
            incomingLookupError = incomingLookup.error;
          } catch (error) {
            incomingLookupError = error;
          }
        }
      } catch (error) {
        transferLookupError = error;
      }
    }

    // The RPC has already committed. A follow-up read failure must not be
    // reported as a failed transfer, because retrying could create a duplicate.
    return createCommittedMemberTransferOutcome({
      transferId: normalizedTransferId,
      transferRecord,
      transferLookupError,
      incoming,
      incomingLookupError,
    });
  });
}
