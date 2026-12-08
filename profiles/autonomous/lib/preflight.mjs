function fail(message) {
  throw new Error(message)
}

const nonemptyID = (id) => typeof id === "string" && id.length > 0

export function validateOwnerAttestation(ownerValidation) {
  if (
    ownerValidation?.version !== 1 ||
    ownerValidation.lane !== "reliability" ||
    ownerValidation.status !== "owner-validated" ||
    ownerValidation.ownerConfirmedIdentity !== true ||
    ownerValidation.ownerConfirmedAllRows !== true ||
    !nonemptyID(ownerValidation.expectedCredentialId) ||
    !Array.isArray(ownerValidation.approvedCredentialIds) || ownerValidation.approvedCredentialIds.length < 1
  )
    fail("AWAITING OWNER AUTHENTICATION/VALIDATION: owner identity attestation is missing or invalid")
  const ids = new Set()
  for (const id of ownerValidation.approvedCredentialIds) {
    if (!nonemptyID(id) || ids.has(id)) fail("owner-approved credential set is invalid or duplicate")
    ids.add(id)
  }
  if (!ids.has(ownerValidation.expectedCredentialId)) fail("owner-approved credential set omits the expected active ID")
}

export function validateAuthList(rows, ownerValidation) {
  validateOwnerAttestation(ownerValidation)
  if (!Array.isArray(rows)) fail("native auth metadata is invalid")
  const integrations = new Set()
  for (const integration of rows) {
    if (!integration || typeof integration.id !== "string" || typeof integration.name !== "string" || !Array.isArray(integration.connections))
      fail("native integration metadata is invalid")
    if (integrations.has(integration.id)) fail("duplicate integration metadata")
    integrations.add(integration.id)
    if (integration.id !== "github-copilot") fail("unexpected integration is present in the isolated auth profile")
  }
  const copilot = rows[0]
  if (!copilot) fail("GitHub Copilot integration is missing")
  const credentials = copilot.connections
  if (credentials.length < 1) fail("GitHub Copilot saved credential is missing")
  const ids = new Set()
  for (const connection of credentials) {
    if (connection?.type === "env") fail("environment authentication is present; refusing account ambiguity")
    if (connection?.type !== "credential" || !nonemptyID(connection.id) || typeof connection.label !== "string" ||
      !["oauth", "key", "external"].includes(connection.method)) fail("GitHub Copilot connection metadata is invalid")
    if (ids.has(connection.id)) fail("duplicate credential metadata")
    ids.add(connection.id)
    // Pinned Connection.Status has only needs_auth; absence means no reported
    // problem. It is not an invented authenticated/active boolean.
    if (connection.status !== undefined && (!connection.status || connection.status.status !== "needs_auth" ||
      typeof connection.status.message !== "string" || (connection.status.url !== undefined && typeof connection.status.url !== "string")))
      fail("GitHub Copilot connection status metadata is invalid")
  }
  // v2.4.3 lists saved connections active-first. Labels are not identity proof.
  const credential = credentials[0]
  if (credential.id !== ownerValidation.expectedCredentialId) fail("native credential ID mismatch")
  if (credential.status?.status === "needs_auth") fail("native credential requires owner reauthentication")
  if (ids.size !== ownerValidation.approvedCredentialIds.length || ownerValidation.approvedCredentialIds.some((id) => !ids.has(id)))
    fail("native credentials differ from the complete owner-approved credential set")
  return { credentialId: credential.id, approvedCredentialIds: [...ids].sort(), environmentConnections: 0 }
}

export function validateSessionBinding(expected, response) {
  const session = response?.data
  if (!session) fail("native session lookup failed")
  if (session.id !== expected.id) fail("session binding mismatch: native ID changed")
  if (session.projectID !== expected.projectID) fail("session binding mismatch: project changed")
  if (session.location?.directory !== expected.directory) fail("session binding mismatch: location changed")
  if ((session.parentID ?? null) !== (expected.parentID ?? null)) fail("session binding mismatch: parent changed")
  if (session.time?.created !== expected.created) fail("session creation fingerprint mismatch")
  return true
}
