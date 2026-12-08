import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { lstat, open, realpath } from "node:fs/promises"
import path from "node:path"

const digest = (value) => createHash("sha256").update(value).digest("hex")

function parseIdentityDocument(text) {
  const document = JSON.parse(text)
  // JSON.parse owns grammar validation but discards duplicate members. Keep
  // whole JSON strings as tokens so quoted member-like value text is skipped;
  // decode member names so escaped aliases cannot hide duplicate flat fields.
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}\[\]:,]|[^\s{}\[\]:,]+/g) ?? []
  const keys = tokens.flatMap((token, index) => tokens[index + 1] === ":" ? [JSON.parse(token)] : [])
  if (new Set(keys).size !== keys.length) throw new Error()
  return document
}

export function isolatedGitIdentity(document = null, configurationSha256 = null) {
  // Empty explicit identities stop Git from borrowing repository identities or
  // guessing from USER/hostname. This is a cooperative prerequisite, not a
  // sandbox against intentional shell overrides. Git authentication is separate.
  const environment = Object.freeze({
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.useConfigOnly", GIT_CONFIG_VALUE_0: "true",
    GIT_AUTHOR_NAME: document?.name ?? "", GIT_AUTHOR_EMAIL: document?.email ?? "",
    GIT_COMMITTER_NAME: document?.name ?? "", GIT_COMMITTER_EMAIL: document?.email ?? "",
  })
  return Object.freeze({ environment, binding: Object.freeze({ version: 1, status: document ? "owner-approved" : "unconfigured", configurationSha256,
    environmentSha256: digest(JSON.stringify(environment)) }) })
}

export async function loadGitIdentity(stateRoot) {
  const filepath = path.join(stateRoot, "owner-git-identity.json")
  let info
  try { info = await lstat(filepath) } catch (error) {
    if (error.code === "ENOENT") return isolatedGitIdentity()
    throw new Error("owner Git identity configuration cannot be validated")
  }
  let file
  try {
    if (!info.isFile() || info.isSymbolicLink() || await realpath(filepath) !== filepath) throw new Error()
    file = await open(filepath, constants.O_RDONLY | constants.O_NOFOLLOW)
    info = await file.stat()
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600 || info.nlink !== 1 || info.size > 4096) throw new Error()
    const bytes = await file.readFile()
    if (bytes.length > 4096) throw new Error()
    const document = parseIdentityDocument(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    // Git trims edge punctuation from names. Reject it instead of silently
    // changing the owner's approved identity; never normalize owner input.
    if (!document || typeof document !== "object" || Array.isArray(document) ||
      JSON.stringify(Object.keys(document).sort()) !== JSON.stringify(["email", "name", "status", "version"]) ||
      document.version !== 1 || document.status !== "owner-approved" ||
      typeof document.name !== "string" || document.name !== document.name.trim() || document.name.length === 0 || document.name.length > 200 || /[<>\p{C}]/u.test(document.name) || /^[.,:;"'\\]|[.,:;"'\\]$/u.test(document.name) ||
      typeof document.email !== "string" || document.email.length > 254 || !/^[A-Za-z0-9._+%-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(document.email)) throw new Error()
    return isolatedGitIdentity(document, digest(bytes))
  } catch {
    // Neither malformed payloads nor identity values belong in error output.
    throw new Error("owner Git identity configuration is invalid or unsafe; owner provisioning required")
  } finally { await file?.close() }
}
