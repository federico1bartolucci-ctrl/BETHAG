import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { findAuthUserByEmail } from "../_shared/auth-user-directory.js";
import { linkResidentMemberIfUnchanged } from "../_shared/resident-invite-member-link.js";
import { buildResidentInviteFailureState } from "../_shared/resident-invite-failure-state.js";
import { createSupabaseAdminClientOptions } from "../_shared/supabase-admin-client-options.js";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function getNamedKey(jsonName: string, legacyName: string) {
  const raw = Deno.env.get(jsonName);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      return parsed.default || Object.values(parsed)[0] || null;
    } catch {
      return null;
    }
  }
  return Deno.env.get(legacyName) || null;
}

const ownerPortalPermissions = [
  "documenti",
  "verbali",
  "regolamento",
  "pagamenti_ordinari",
  "pagamenti_straordinari",
  "assemblee",
  "comunicazioni",
];

const tenantPortalPermissions = [
  "pagamenti_ordinari",
  "comunicazioni",
  "regolamento",
];

function parsePositiveSafeInteger(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !/^\d+$/.test(value.trim())) return null;
  const parsed = typeof value === "string" ? Number(value.trim()) : value;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

Deno.serve(async (req: Request) => {
  let failureStage = "request";
  let invitationAttempted = false;
  let invitationRejected = false;
  let existingAuthUserResolved = false;
  let memberLinkAttempted = false;
  let memberLinked = false;
  let memberLinkNotApplied = false;
  let profileWriteAttempted = false;
  let profilePersisted = false;
  let portalWriteAttempted = false;
  let portalAccessPersisted = false;
  let invited = false;

  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Metodo non consentito." }, 405);

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Sessione non disponibile." }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const publishableKey =
      getNamedKey("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_PUBLISHABLE_KEY") ||
      Deno.env.get("SUPABASE_ANON_KEY");
    const secretKey =
      getNamedKey("SUPABASE_SECRET_KEYS", "SUPABASE_SECRET_KEY") ||
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !publishableKey || !secretKey) {
      return json({ error: "Configurazione Supabase server incompleta." }, 503);
    }

    const userClient = createClient(supabaseUrl, publishableKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const adminClient = createClient(supabaseUrl, secretKey, createSupabaseAdminClientOptions(secretKey));

    failureStage = "request_authentication";
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Utente non autenticato." }, 401);

    failureStage = "request_body";
    const body = await req.json();
    const workspaceId = typeof body?.workspaceId === "string" ? body.workspaceId.trim() : "";
    const legacyId = parsePositiveSafeInteger(body?.legacyId);
    const condominiumLegacyId = parsePositiveSafeInteger(body?.condominiumId);

    if (!workspaceId || legacyId === null || condominiumLegacyId === null) {
      return json({ error: "Workspace, condominio e identificativo condòmino devono essere validi interi positivi." }, 400);
    }

    failureStage = "workspace_admin_check";
    const { data: membership, error: membershipError } = await userClient
      .from("workspace_members")
      .select("workspace_id, role, active")
      .eq("workspace_id", workspaceId)
      .eq("user_id", userData.user.id)
      .eq("role", "admin")
      .eq("active", true)
      .maybeSingle();

    if (membershipError) throw membershipError;
    if (!membership) return json({ error: "Operazione riservata all'Amministratore del workspace." }, 403);

    if (!condominiumLegacyId) {
      return json({ error: "Condominio del condòmino non specificato." }, 400);
    }

    failureStage = "condominium_lookup";
    const { data: condominiumForMember, error: condominiumLookupError } = await adminClient
      .from("condominiums")
      .select("id, workspace_id, legacy_id, name")
      .eq("legacy_id", condominiumLegacyId)
      .eq("workspace_id", workspaceId)
      .maybeSingle();

    if (condominiumLookupError) throw condominiumLookupError;
    if (!condominiumForMember) return json({ error: "Condominio non trovato nel workspace indicato." }, 404);

    failureStage = "resident_member_lookup";
    const { data: member, error: memberError } = await adminClient
      .from("condominium_members")
      .select("id, condominium_id, user_id, name, email, role, active, permissions, data, legacy_id, unit_id")
      .eq("condominium_id", condominiumForMember.id)
      .eq("legacy_id", legacyId)
      .maybeSingle();

    if (memberError) throw memberError;
    if (!member) return json({ error: "Condòmino non trovato." }, 404);
    if (!member.active) return json({ error: "Il profilo condòmino è disattivato." }, 409);
    const memberQualification = String(member.data?.role || "").trim();
    if (memberQualification !== "Proprietario" && memberQualification !== "Inquilino") {
      return json({ error: "Qualifica condominiale non valida: correggere il ruolo prima di inviare l'invito." }, 409);
    }

    failureStage = "resident_condominium_scope";
    const { data: condominium, error: condominiumError } = await adminClient
      .from("condominiums")
      .select("id, workspace_id, legacy_id, name")
      .eq("id", member.condominium_id)
      .eq("workspace_id", workspaceId)
      .maybeSingle();

    if (condominiumError) throw condominiumError;
    if (!condominium) return json({ error: "Il condòmino non appartiene al workspace indicato." }, 403);

    const email = String(member.email || "").trim().toLowerCase();
    const name = String(member.name || "Condòmino").trim();
    if (!email) return json({ error: "Il condòmino non ha un indirizzo e-mail." }, 400);

    let targetUserId = member.user_id || null;

    if (!targetUserId) {
      failureStage = "auth_invitation";
      invitationAttempted = true;
      const { data: invitedUser, error: inviteError } =
        await adminClient.auth.admin.inviteUserByEmail(email, {
          data: {
            full_name: name,
            bethag_role: "resident",
            bethag_invited: true,
            bethag_password_set: false,
            workspace_id: workspaceId,
          },
          redirectTo: "https://federico1bartolucci-ctrl.github.io/BETHAG/",
        });

      if (inviteError) {
        const message = inviteError.message || "";
        if (/already.*registered|already.*exists|duplicate/i.test(message)) {
          const existingUser = await findAuthUserByEmail(adminClient, email);
          if (!existingUser) throw inviteError;
          existingAuthUserResolved = true;
          targetUserId = existingUser.id;
        } else {
          const inviteStatus = Number((inviteError as { status?: unknown }).status);
          invitationRejected = Number.isInteger(inviteStatus) && inviteStatus >= 400 && inviteStatus < 500;
          throw inviteError;
        }
      } else {
        targetUserId = invitedUser.user?.id || null;
        invited = true;
      }
    }

    if (!targetUserId) throw new Error("Impossibile determinare l'utente condòmino.");

    // Link only if the resident still matches the snapshot used for invitation and portal permissions.
    failureStage = "member_link";
    memberLinkAttempted = true;
    const linkedMember = await linkResidentMemberIfUnchanged(adminClient, member, targetUserId);
    if (!linkedMember?.length) {
      memberLinkNotApplied = true;
      const failureState = buildResidentInviteFailureState({
        failureStage,
        invitationAttempted,
        invitationSent: invited,
        invitationRejected,
        existingAuthUserResolved,
        memberLinkAttempted,
        memberLinked,
        memberLinkNotApplied,
        profileWriteAttempted,
        profilePersisted,
        portalWriteAttempted,
        portalAccessPersisted,
      });
      return json({
        error: invited
          ? "Il profilo condòmino è stato rimosso o modificato durante l'invito. L'invito e-mail potrebbe essere già stato inviato, ma nessun accesso al portale è stato creato. Verifica l'anagrafica prima di riprovare."
          : "Il profilo condòmino è stato rimosso o modificato durante l'invito. Nessun accesso al portale è stato creato.",
        code: failureState.requiresReconciliation ? "RESIDENT_INVITE_PARTIAL_FAILURE" : "RESIDENT_INVITE_STALE_SNAPSHOT",
        invitationSent: invited,
        ...failureState,
      }, 409);
    }
    memberLinked = true;

    failureStage = "profile_lookup";
    const { data: existingProfile, error: existingProfileError } = await adminClient
      .from("profiles")
      .select("role")
      .eq("id", targetUserId)
      .maybeSingle();
    if (existingProfileError) throw existingProfileError;

    const preserveElevatedRole =
      existingProfile?.role === "admin" || existingProfile?.role === "collaborator";

    failureStage = "profile_write";
    profileWriteAttempted = true;
    const { error: profileError } = await adminClient
      .from("profiles")
      .upsert({
        id: targetUserId,
        full_name: name,
        email,
        role: preserveElevatedRole ? existingProfile.role : "resident",
        active: true,
      }, { onConflict: "id" });
    if (profileError) throw profileError;
    profilePersisted = true;

    const apartment =
      String(member.data?.apartment || "").trim() ||
      String(member.data?.unitCode || "").trim();

    const portalPermissions =
      memberQualification === "Inquilino"
        ? tenantPortalPermissions
        : ownerPortalPermissions;

    const portalData = {
      name,
      email,
      condominiumId: Number(condominium.legacy_id),
      apartment,
      permissions: portalPermissions,
      active: true,
    };

    failureStage = "portal_access_write";
    portalWriteAttempted = true;
    const { error: portalError } = await adminClient
      .from("portal_access")
      .upsert({
        workspace_id: workspaceId,
        legacy_id: Number(member.legacy_id),
        condominium_id: member.condominium_id,
        name,
        email,
        role: "resident",
        apartment,
        permissions: portalPermissions,
        active: true,
        user_id: targetUserId,
        data: portalData,
      }, { onConflict: "workspace_id,legacy_id" });
    if (portalError) throw portalError;
    portalAccessPersisted = true;
    failureStage = "portal_access_persisted";

    if (invited) {
      await adminClient.auth.admin.updateUserById(targetUserId, {
        user_metadata: {
          full_name: name,
          bethag_role: "resident",
          workspace_id: workspaceId,
        },
      });
    }

    failureStage = "complete";
    return json({
      success: true,
      userId: targetUserId,
      invited,
      portalAccess: true,
    });
  } catch (error) {
    console.error("bethag-invite-resident", error);

    const authError = error as {
      message?: string;
      code?: string;
      status?: number;
    };

    const errorCode = String(authError?.code || "");
    const message =
      authError?.message ||
      "Invito condòmino non riuscito.";

    // Gli errori di input provenienti da Supabase Auth restano 4xx,
    // così il client può distinguere un dato non accettato da un errore server.
    const failureState = buildResidentInviteFailureState({
      failureStage,
      invitationAttempted,
      invitationSent: invited,
      invitationRejected,
      existingAuthUserResolved,
      memberLinkAttempted,
      memberLinked,
      memberLinkNotApplied,
      profileWriteAttempted,
      profilePersisted,
      portalWriteAttempted,
      portalAccessPersisted,
    });
    const status = failureState.requiresReconciliation
      ? 500
      : typeof authError?.status === "number" &&
          authError.status >= 400 &&
          authError.status < 500
        ? authError.status
        : errorCode === "email_address_invalid"
          ? 400
          : 500;

    return json({
      error: message,
      code: failureState.requiresReconciliation
        ? "RESIDENT_INVITE_PARTIAL_FAILURE"
        : errorCode || "RESIDENT_INVITE_FAILED",
      invitationSent: invited,
      ...failureState,
    }, status);
  }
});