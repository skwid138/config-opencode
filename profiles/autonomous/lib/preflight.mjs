function fail(message) {
  throw new Error(message)
}

export function validateAuthList(rows, ownerValidation) {
  if (
    ownerValidation?.version !== 1 ||
    ownerValidation.lane !== "reliability" ||
    ownerValidation.status !== "owner-validated" ||
    ownerValidation.ownerConfirmedIdentity !== true ||
    ownerValidation.ownerConfirmedAllRows !== true ||
    typeof ownerValidation.expectedCredentialId !== "string" ||
    !ownerValidation.expectedCredentialId.startsWith("cred_")
  )
    fail("AWAITING OWNER AUTHENTICATION/VALIDATION: owner identity attestation is missing or invalid")
  if (!Array.isArray(rows)) fail("native auth metadata is invalid")

  const unexpected = rows.filter((integration) => integration?.id !== "github-copilot")
  if (unexpected.length > 0) fail("unexpected integration is present in the isolated auth profile")
  const copilot = rows.find((integration) => integration.id === "github-copilot")
  if (!copilot) fail("GitHub Copilot integration is missing")
  if (!Array.isArray(copilot.connections)) fail("GitHub Copilot connection metadata is invalid")

  const environmentConnections = copilot.connections.filter((connection) => connection?.type === "env")
  if (environmentConnections.length > 0) fail("environment authentication is present; refusing account ambiguity")
  if (copilot.connections.some((connection) => connection?.type !== "credential" || !/^cred_[A-Za-z0-9_-]+$/.test(connection.id ?? "")))
    fail("GitHub Copilot connection metadata is invalid")
  const credentials = copilot.connections.filter((connection) => connection?.type === "credential")
  if (credentials.length < 1) fail("GitHub Copilot saved credential is missing")
  // v2.4.3 lists saved connections active-first. Labels are not identity proof.
  const credential = credentials[0]
  if (credential.id !== ownerValidation.expectedCredentialId) fail("native credential ID mismatch")
  if (credential.status?.status === "needs_auth") fail("native credential requires owner reauthentication")
  return { credentialId: credential.id, environmentConnections: environmentConnections.length }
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
