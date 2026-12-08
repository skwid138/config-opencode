import assert from "node:assert/strict"
import test from "node:test"
import { validateAuthList, validateSessionBinding } from "../lib/preflight.mjs"

const approvedIdentity = {
  version: 1,
  lane: "reliability",
  status: "owner-validated",
  ownerConfirmedIdentity: true,
  ownerConfirmedAllRows: true,
  expectedCredentialId: "cred_synthetic_owner_confirmed",
  approvedCredentialIds: ["cred_synthetic_owner_confirmed", "cred_second"],
}

test("auth preflight accepts the owner-confirmed active-first Copilot rows", () => {
  const rows = [
    {
      id: "github-copilot",
      name: "GitHub Copilot",
      connections: [
        { type: "credential", id: approvedIdentity.expectedCredentialId, label: "synthetic", method: "oauth" },
        { type: "credential", id: "cred_second", label: "another appropriate row", method: "oauth" },
      ],
    },
  ]

  assert.deepEqual(validateAuthList(rows, approvedIdentity), {
    credentialId: approvedIdentity.expectedCredentialId,
    approvedCredentialIds: [...approvedIdentity.approvedCredentialIds].sort(),
    environmentConnections: 0,
  })
})

test("the complete owner-approved credential set rejects newly added inactive rows and duplicate records", () => {
  const credentials = approvedIdentity.approvedCredentialIds.map((id) => ({ type: "credential", id, label: "synthetic", method: "oauth" }))
  const row = { id: "github-copilot", name: "GitHub Copilot", connections: credentials }
  for (const rows of [
    [{ ...row, connections: [...credentials, { ...credentials[1], id: "cred_unattested_inactive" }] }],
    [{ ...row, connections: [...credentials, credentials[1]] }], [row, row],
  ]) assert.throws(() => validateAuthList(rows, approvedIdentity), /approved.*set|duplicate/)
})

test("auth metadata rejects removed rows, array holes, malformed records and unknown status shapes without echoing inputs", () => {
  const credentials = approvedIdentity.approvedCredentialIds.map((id) => ({ type: "credential", id, label: "synthetic", method: "oauth" }))
  const row = { id: "github-copilot", name: "GitHub Copilot", connections: credentials }
  const sparse = [...credentials]
  delete sparse[1]
  for (const connections of [credentials.slice(0, 1), sparse, [null], [{ ...credentials[0], id: null }],
    [{ ...credentials[0], label: null }], [{ ...credentials[0], method: "invented" }],
    [{ ...credentials[0], status: {} }], [{ ...credentials[0], status: { status: "active" } }],
    [{ ...credentials[0], status: { status: "needs_auth" } }],
    [...credentials, { type: "env", name: "SYNTHETIC_ENV_AUTH_NAME" }],
  ]) assert.throws(() => validateAuthList([{ ...row, connections }], approvedIdentity), (error) => {
    assert.doesNotMatch(error.message, /SYNTHETIC_ENV_AUTH_NAME|cred_/)
    return true
  })
  for (const rows of [[null], new Array(1), [{ ...row, name: null }], [{ ...row, connections: {} }], {}])
    assert.throws(() => validateAuthList(rows, approvedIdentity), /metadata/)
  for (const ids of [undefined, [], [credentials[0].id, credentials[0].id], new Array(1), [null], ["other"]])
    assert.throws(() => validateAuthList([row], { ...approvedIdentity, approvedCredentialIds: ids }), /attestation|set/)
})

test("saved IDs are opaque non-secret native strings, and valid multirow attestation is set-based but active-first", () => {
  const first = "opaque/native-id:owner"
  const second = "opaque/native-id:second"
  const marker = { ...approvedIdentity, expectedCredentialId: first, approvedCredentialIds: [second, first] }
  const rows = [{ id: "github-copilot", name: "GitHub Copilot", connections: [
    { type: "credential", id: first, label: "Synthetic", method: "oauth" },
    { type: "credential", id: second, label: "Synthetic second", method: "external", status: { status: "needs_auth", message: "Inactive saved connection needs owner action" } },
  ] }]
  assert.deepEqual(validateAuthList(rows, marker).approvedCredentialIds, [first, second])
  assert.throws(() => validateAuthList([{ ...rows[0], connections: [...rows[0].connections].reverse() }], marker), /ID mismatch/)
})

test("auth preflight fails closed on identity mismatch, environment auth, or unattested rows", () => {
  const mismatched = [
    { id: "github-copilot", name: "GitHub Copilot", connections: [{ type: "credential", id: "cred_other", label: "x", method: "oauth" }] },
  ]
  const environment = [
    { id: "github-copilot", name: "GitHub Copilot", connections: [{ type: "env", name: "COPILOT_TOKEN" }] },
  ]
  const ambiguous = [
    {
      id: "github-copilot",
      name: "GitHub Copilot",
      connections: [
        { type: "credential", id: approvedIdentity.expectedCredentialId, label: "one", method: "oauth" },
        { type: "credential", id: "cred_second", label: "two", method: "oauth" },
      ],
    },
  ]

  assert.throws(() => validateAuthList(mismatched, approvedIdentity), /credential ID mismatch/)
  assert.throws(() => validateAuthList(environment, approvedIdentity), /environment authentication/)
  assert.throws(() => validateAuthList(ambiguous, { ...approvedIdentity, ownerConfirmedAllRows: false }), /attestation/)
  assert.throws(() => validateAuthList([{ ...ambiguous[0], connections: [...ambiguous[0].connections].reverse() }], approvedIdentity), /credential ID mismatch/)
  assert.throws(() => validateAuthList([{ ...ambiguous[0], connections: [{ ...ambiguous[0].connections[0], status: { status: "needs_auth", message: "Owner reconnect required" } }] }], approvedIdentity), /reauthentication/)
  assert.throws(() => validateAuthList([{ id: "other", name: "Other", connections: [] }], approvedIdentity), /unexpected integration/)
  assert.throws(() => validateAuthList([], approvedIdentity), /Copilot integration is missing/)
})

test("resume binding compares native session identity and creation time", () => {
  const expected = {
    id: "ses_synthetic",
    projectID: "prj_synthetic",
    directory: "/synthetic/reliability",
    parentID: null,
    created: 1_798_000_000_000,
  }
  const session = {
    id: expected.id,
    projectID: expected.projectID,
    location: { directory: expected.directory },
    parentID: null,
    time: { created: expected.created },
  }

  assert.equal(validateSessionBinding(expected, { data: session }), true)
  assert.throws(
    () => validateSessionBinding(expected, { data: { ...session, time: { created: expected.created + 1 } } }),
    /creation fingerprint mismatch/,
  )
  assert.throws(() => validateSessionBinding(expected, undefined), /native session lookup failed/)
})
