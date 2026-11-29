/**
 * Ensure that a resident invitation has a profile row without mutating an
 * existing global identity. Profiles are keyed by Auth user ID and shared
 * across workspaces; workspace-scoped invitations may only create a missing
 * row, never rename, reactivate, or change the role of an existing identity.
 */
export async function ensureResidentInviteProfile(adminClient, {
  id,
  fullName,
  email,
}, onInsertAttempt = () => {}) {
  const { data: existingProfile, error: lookupError } = await adminClient
    .from("profiles")
    .select("id")
    .eq("id", id)
    .maybeSingle();

  if (lookupError) throw lookupError;
  if (existingProfile?.id) {
    return { profileId: existingProfile.id, created: false };
  }

  onInsertAttempt();
  const { data: insertedProfile, error: insertError } = await adminClient
    .from("profiles")
    .insert({
      id,
      full_name: fullName,
      email,
      role: "resident",
      active: true,
    })
    .select("id")
    .maybeSingle();

  if (insertError) {
    if (String(insertError.code || "") === "23505") {
      // Another invitation may have created this Auth user's shared profile
      // after the lookup. Re-read by the primary key and preserve its values.
      const { data: concurrentProfile, error: rereadError } = await adminClient
        .from("profiles")
        .select("id")
        .eq("id", id)
        .maybeSingle();

      if (rereadError) throw rereadError;
      if (concurrentProfile?.id) {
        return {
          profileId: concurrentProfile.id,
          created: false,
          raceRecovered: true,
        };
      }
    }
    throw insertError;
  }

  if (!insertedProfile?.id) {
    throw new Error("Inserimento profilo condòmino non confermato.");
  }

  return { profileId: insertedProfile.id, created: true };
}
