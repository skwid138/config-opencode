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
    environmentConnections: 0,
  })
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
  assert.throws(() => validateAuthList([{ ...ambiguous[0], connections: [{ ...ambiguous[0].connections[0], status: { status: "needs_auth" } }] }], approvedIdentity), /reauthentication/)
  assert.throws(() => validateAuthList([{ id: "other", connections: [] }], approvedIdentity), /unexpected integration/)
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
