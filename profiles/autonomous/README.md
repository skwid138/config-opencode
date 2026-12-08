# Autonomous reliability profile

This profile provides an explicitly selected OpenCode runtime for one owner-approved Cardputer reliability assignment per session and one active assignment per canonical worktree. Independent worktrees may run in parallel. It does not change the default interactive profile. Authenticated validation and any model-backed assignment remain separately authorized owner work.

**Current gate:** `AWAITING OWNER AUTHENTICATION/VALIDATION`. No provider credentials were transferred, no authentication was performed, no model inference was run, and no reliability assignment was started during setup.

## Scope and limits

- The active lane is `reliability`, using `~/code/cardputer-lab-reliability` and private XDG roots under `~/.local/share/opencode-autonomous/reliability/`.
- The runtime copies this profile's config and instructions. It explicitly loads the reviewed `~/code/cardputer-lab/CLAUDE.md` and rejects unexpected OpenCode/instruction sources discovered in applicable locations.
- Global policies restrict providers/integrations to GitHub Copilot, disable MCPs/plugins/skills, and allow only approved read, edit, shell, web fetch/search, and native delegation actions. Unknown privileged tools, media, automation, and native `cd` are denied for primary and children. Known direct publication, auth, session-cleanup, destructive/history, hardware, and administration shell forms are denied by default. The only optional push exception is exact command text derived from a validated owner assignment. Ordinary edits/tests, approved local commits with the owner-provisioned identity, and public research remain available.
- Native glob and grep are disabled because their resources are patterns, not per-result paths. Policies deny `.env`/`.env.*` and `.claude` reads, and native reads/listings and edits of reference/worktree `private/` paths. Public ancestor listings can reveal the private basename, not its contents. Public reference code, owner-controlled shared records, and other lane reports remain readable; only the assigned report is an external write exception. No special `.claude/worktrees` grant remains. The launcher rejects unexpected instruction/config sources and checks effective config and agents before launch.
- These are OpenCode tool policies, not OS isolation. Shell processes, scripts, symlinks, network access, downloaded code, process effects, credentials available outside the isolated roots, and hardware are not contained. The environment is allowlisted, but this is not a sandbox.
- Native per-input caps remain primary/general/build/plan 512, explore 128, depth one. Cumulative **primary** observed steps (`usage.primaryObservedSteps`, completed lower bounds, and `usage.nativeSteps` when known) are separate from optional child steps. Distinct `childSessionIds` and `usage.children` count new sessions; reuse is not a new child or a hard bound on its work. Delegation rounds, child count, token and time controls remain cooperative. Choose useful worker/reviewer `model#variant` values from the approved Sol/Terra/Luna roster, without silent fallback or mandatory hierarchy.
- `resources.maxEstimatedCostUsd` absent or null means **no cost ceiling**; a finite positive value explicitly authorizes one. `usage.estimatedCostUsd: null` means unknown measurement, not zero or no policy. Unknown exact child steps or optional cost without a ceiling do not independently block completion/resume. Applicable known ceilings, material uncertainty against remaining budgets, or unsafe/unverified authority can block more execution. Never extend authority or reset counters.
- Active execution time (`usage.elapsedSeconds`) accumulates across runs, includes tools and child waiting, and excludes safely stopped paused intervals. Uncertain crash/background intervals (`activeTimeUncertain`) remain uncertain and may block continuation. Wall age is not active time or billing. Preserve completed lower bounds after interruption; do not fetch full histories, DBs or logs to invent totals. Native tokens/cost are conservative observations, not provider billing/quota or guaranteed child-inclusive/disjoint totals; avoid double-counting and label unknowns. Interrupts are cooperative, not hard time/spend guarantees.
- `--auto` approves pending asks for the explicitly selected native run. It does not bypass hard policies, but it increases the impact of a misconfigured or unexpected permission. Use only a reviewed, owner-approved assignment.
- The launcher never creates issues, changes auth, switches accounts, selects a different model when one is unavailable, or changes branches. The setup-only branch is specifically rejected for assignments.

## Optional per-assignment ordinary feature pushes

`pushAuthority` is absent/off by default: work remains local-only. The current setup proposal and its private copied assignment have no grant. A linked issue or local assignment does not imply publication authority. The owner's separate config-profile amendment publication grant is not authority for lane assignments.

For a future assignment, the owner may explicitly approve one repository, remote and feature branch, recording `enabled: true`, `repository`, `remote`, `branch`, `expectedEffects` and `expectedCI`. The same grant covers required authorized CI inspection, failure investigation, in-scope fixes and subsequent ordinary commits/pushes after fresh checks, without a per-push owner response. It does not grant PR creation, merges, releases, tags, upstream contributions, repository settings, credential operations, workflow dispatch/rerun, force/deletion/history changes, unapproved destinations, hardware/deployment effects or safeguard bypasses.

Owner Git authentication is separate from Copilot model authentication. A non-secret `ownerGitAuthentication` attestation must have `status: owner-confirmed` and match the granted repository/remote. Missing or mismatched Git auth blocks publication, not independent local work. Do not extract/reuse/synchronize tokens, install helpers, broaden credentials or change accounts. Real Git authentication and real push destinations remain unverified during Phase B.

The launcher preserves the exact owner input in a private `assignments/<id>.assignment.json` snapshot. It binds the owner-assignment SHA256 and exact grant record/SHA256 to checkpoints, session bindings, reports, prompts and child instructions, and rejects silent authority changes or substituted private input on resume. Children use the same private native process configuration; no fixed clone hierarchy is required. Absent, null, explicitly off and legacy local-only records remain local-only.

Before **every** future push:

1. Validate all actual push URLs, not only the fetch URL, the selected repository/worktree/current feature and effective push-refspec/mirror/follow-tags effects. Use one exact non-force feature refspec with `--no-follow-tags`. Reject implicit refs/tags, mirror/all, force/delete/history changes and `--no-verify`. Validate URL userinfo in memory; never persist raw credential-bearing URLs.
2. Establish every outgoing commit. A verified remote feature tip must be an ancestor of assigned HEAD, yielding `tip..HEAD`; divergent or unknown state blocks push without force/rebase/history repair. With no feature tip, use `base..HEAD` only when verified approved remote state proves the base published/reachable. Otherwise scan all HEAD-reachable history or block if prerequisites or budget are unavailable. Never infer publication from a local base or accept an empty guessed range.
3. Pass applicable local tests, risk reviews, privacy checks and the all-outgoing-history secret scanner, including secrets introduced then deleted. Bind evidence to the assignment, authority digest, current HEAD and outgoing-commits digest. Inspect hooks, scripts, Git configuration, credential and other side effects against the approved expected effects. Missing, failed, stale or inconclusive checks block publication only; continue independent work locally.
4. Obtain a new `validated` result from the existing read-only helper, using the private owner snapshot and sanitized checks file:

   ```sh
   node "$PROFILE/lib/publication.mjs" \
     --assignment "$RUNTIME/state/opencode/assignments/OWNER_ASSIGNMENT_ID.assignment.json" \
     --checks "$HOME/path/to/sanitized-prepublication-checks.json"
   ```

   The checks record uses version 1, the exact assignment ID, HEAD, authority/outgoing-commits SHA256, passed tests/reviews/privacy with non-empty evidence, and scoped owner Git authentication. The helper validates history and scans it using the existing local scanner; it never pushes or changes auth. It suppresses finding values and raw failure output. These are future assignment instructions, not Phase B operations.
5. Record expected CI events/runs per pushed SHA, conclusions and usage. Missing expected runs are not passed. Workflows without feature-push triggers are not triggered/inapplicable, not passed. Remote CI follows publication and cannot replace local prepublication checks. If required CI needs a PR, record the owner PR blocker; do not dispatch/rerun workflows or alter workflows to manufacture results. Unknown remote usage stays unknown. Known reliability-base workflows trigger on main/PR, not ordinary feature pushes.

The private native exception admits only `git push --no-follow-tags REMOTE HEAD:refs/heads/FEATURE` after scope validation; it is never inherited from ambient environment or installed through a shared live-config rewrite. `scope-validated` availability is not a passed publication preflight. Shell patterns are not branch/effect containment or hard prepublication sequencing. Repeated checks, hooks, credential and other indirect subprocess effects remain cooperative; no publisher, daemon, policy framework or OS sandbox is provided.

## Prepare the isolated runtime

The checked-in example is deliberately **not executable**: `version: 1`, `executionVersion: 2`, `status: proposed`, no issue/assignment branch, and unknown required budgets. It can prepare a fresh runtime. It is **not** the input for refreshing the existing runtime, whose original v1 proposal must remain byte-identical.

From a normal owner shell, run:

```zsh
PROFILE="$HOME/.config/opencode/profiles/autonomous"
WORKTREE="$HOME/code/cardputer-lab-reliability"

"$PROFILE/launch.zsh" prepare \
  --lane reliability \
  --worktree "$WORKTREE" \
  --assignment "$PROFILE/assignment.example.json"
```

`prepare` creates private `config`, `data`, `state`, and `cache` roots, with OpenCode's `opencode` subdirectories, then copies the reviewed profile files and records their digests. It refuses to overwrite an existing runtime. The launcher strips the caller's environment and sets only its allowlisted paths and flags.

Caught preparation failures remove only that invocation's newly created runtime. A killed process may leave a partial root. `prepare` and `refresh` then fail closed. Only the owner may inspect its provenance and quarantine (rename, not wipe) a confirmed never-authenticated, never-used partial root before preparing again. Preserve all contents. If runtime use, ownership, native data, or credentials are uncertain, stop for owner recovery. Existing runtime/data are never autonomously removed.

Re-deploy only after reviewing the sources/agreement and completing the required audits and verification. Ordinary `refresh` requires the same prepared assignment bytes and an unchanged agreement. For the existing runtime, always use the existing copied proposal, not today's source example:

```zsh
RUNTIME="$HOME/.local/share/opencode-autonomous/reliability"
"$PROFILE/launch.zsh" refresh \
  --lane reliability \
  --worktree "$WORKTREE" \
  --assignment "$RUNTIME/state/opencode/assignment.json"
```

Refresh validates OLD deployed bytes against the OLD manifest before mutation, including exact config/AGENTS paths and modes and overlay absence. It copies assets atomically and publishes the manifest last. Torn publication fails closed; it does not repair tampering, erase state, roll back automatically, or migrate sessions.

### Existing unstarted setup: reviewed agreement transition completed

After coordinator audits, full inert verification and OLD-deployment checks, the single owner-authorized refresh completed at `2026-12-08T08:13:25.433Z` (exit 0, approximately 49 ms). The agreement transition was exactly `c362281ee7299277a9ce013b4724556840d44e9009e874e8bb27a3fbfa7b14ed` → `3ad7e4a036e1e33246dfd7eb0af461cbdd9c8c8d9134964572e9eaf34b4c733a`. The public difference concerns roadmap conventions, not new authority. Unexpected subsequent drift still requires review. This command records that operation, not a request to repeat it:

```zsh
PROFILE="$HOME/.config/opencode/profiles/autonomous"
RUNTIME="$HOME/.local/share/opencode-autonomous/reliability"
WORKTREE="$HOME/code/cardputer-lab-reliability"
"$PROFILE/launch.zsh" refresh \
  --lane reliability \
  --worktree "$WORKTREE" \
  --assignment "$RUNTIME/state/opencode/assignment.json" \
  --reviewed-agreement-from c362281ee7299277a9ce013b4724556840d44e9009e874e8bb27a3fbfa7b14ed \
  --reviewed-agreement-to 3ad7e4a036e1e33246dfd7eb0af461cbdd9c8c8d9134964572e9eaf34b4c733a
```

Both explicit digests must match the old manifest and current known canonical agreement. The gate requires one original instruction source, exact original config/AGENTS bindings, owner-owned canonical `0700` roots/regular `0600` files, unchanged input AND copied proposal bytes, proposed v1 setup with no execution/issue/branch/push/resource grant, and no known assignment/checkpoint/auth/unknown state or execution-report evidence. It inspects only names at known launcher record locations, not native DB/auth stores or private HOME contents. Unknown owned-work evidence retains common-lock `RECOVERY`; no session deletion, force-unlock or rebinding of started/resumed work is available. The owned common lock covers refresh; prepare/refresh cancellation is explicitly refused, not accepted and ignored. Ordinary new/resume and refresh without the pair remain strict.

The original C2 checkpoint recorded historical config `f4aac2689313fef25e10f6eee54c017a957dded4f6814149669d00154a67a85a`, AGENTS `d9b3a76588fdf0b2fc34225a7b3f7d6c4a3ba3716e44def9149559ef12e728a3` and manifest `f0bacce0aa2d92fde1e9f927dad7148f22991c985f3515beadae48dde54059ae`, before the amendment refresh. The December 7 Stage 2 capture of 156 policies is also historical, not the current amended deployment.

Recorded post-refresh source/deployed SHA256 values match: config `5ca4b8b5a1ec51d5389bec69fef45ae9b90778245dace228ce92dd0b310d540e`, AGENTS `c73f557ddeb15eee42776764a6a8098090e197fcf36bd12e42a08d2d763cf8cf`. The manifest is `f51ff400121a9bb21c2d523f483f729028998c73b67c99e5a1801351833df832`, and the reviewed agreement is `3ad7e4a036e1e33246dfd7eb0af461cbdd9c8c8d9134964572e9eaf34b4c733a`. The original copied v1 proposal remains byte-identical at `3028fd6564f27b431a52aac82d24ee9185c1d960f4dbd7ac14fcddb44b475f74`: proposed, unstarted and not runnable, with no issue, assignment branch, push grant or execution budget. No state reset, migration or authority expansion occurred. Owner-auth and Git-identity markers were absent in the recorded `2026-12-08T08:26:35Z` observations; this documentation edit did not inspect them again. Preserve unrelated state and counters.

## Owner authentication and validation (Phase C, not performed)

OpenCode v2.4.3's `auth list --format json` returns an array of `{id,name,connections}` integrations that have connections. Saved credential connections use `type: credential` and `id`; environment connections use `type: env` and `name`. Saved rows are active-first, with environment rows appended; there is no invented active flag or username. `status.status: needs_auth` on the first credential requires owner reauthentication. Labels and IDs do not prove GitHub identity.

The following owner-only commands target the isolated profile. They do not use the interactive profile's config, data, or session database. Native startup and auth listing may contact provider/catalog/account services; do not run them before explicitly starting the owner validation phase.

```zsh
PROFILE="$HOME/.config/opencode/profiles/autonomous"
RUNTIME="$HOME/.local/share/opencode-autonomous/reliability"
WORKTREE="$HOME/code/cardputer-lab-reliability"
REFERENCE="$HOME/code/cardputer-lab"
OPENCODE="$HOME/.config/opencode/bin/opencode"
NODE_BIN="$(whence -p node 2>/dev/null || true)"
if [[ -z "$NODE_BIN" ]]; then
  print -u2 -- "Node.js is required; no dependencies will be installed automatically"
  exit 3
fi
NODE_BIN="${NODE_BIN:A}"
SAFE_PATH="${NODE_BIN:h}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
ISO_HOME="$RUNTIME/state/opencode/home"

isolated_opencode() {
  (
    cd "$WORKTREE" || exit 1
    env -i \
      HOME="$ISO_HOME" \
      USER="${USER:-$(id -un)}" \
      PATH="$SAFE_PATH" \
      TMPDIR="$RUNTIME/cache/opencode/tmp" \
      XDG_CONFIG_HOME="$RUNTIME/config" \
      XDG_DATA_HOME="$RUNTIME/data" \
      XDG_STATE_HOME="$RUNTIME/state" \
      XDG_CACHE_HOME="$RUNTIME/cache" \
      OPENCODE_DISABLE_CLAUDE_CODE_PROMPT=1 \
      OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1 \
      AUTONOMOUS_WORKTREE="$WORKTREE" \
      AUTONOMOUS_REFERENCE_ROOT="$REFERENCE" \
      AUTONOMOUS_SHARED_DIR="$REFERENCE/.project-plans/autonomous-engineering/shared" \
      AUTONOMOUS_REPORTS_DIR="$REFERENCE/.project-plans/autonomous-engineering/reports" \
      AUTONOMOUS_REPORT_DIR="$REFERENCE/.project-plans/autonomous-engineering/reports/reliability/agent/auth-validation" \
      "$OPENCODE" --standalone "$@"
  )
}

isolated_opencode auth list --format json
```

Prefer one approved saved Copilot credential where practical. The owner first reviews **all** metadata from a known, already-running source service using its explicit URL and approved existing client-auth context, never implicit default-service startup or `service.json` discovery. Establish that every saved Copilot row is appropriate and the first row is the intended identity through owner/provider evidence. If this cannot be established, use fresh OAuth rather than guessing, filtering a row or switching accounts. Review the isolated destination independently; reject other integrations and all environment auth. Resolve generic owner security prerequisites before authenticated unattended execution.

Only when the owner has identified and approved **every** source Copilot row and the active identity, the supported transfer moves all saved Copilot rows through this direct pipe. Supply the known service URL; if it or a safe existing client-auth context is unavailable, stop. Disable tracing and output capture. Do not put credentials in argv, echo, reports or files.

```zsh
(
set -e
set +x
set -o pipefail
SOURCE_SERVER='http://127.0.0.1:REPLACE_WITH_KNOWN_SOURCE_PORT'
"$OPENCODE" --server "$SOURCE_SERVER" auth list --format json
"$OPENCODE" --server "$SOURCE_SERVER" auth export github-copilot | isolated_opencode auth import
isolated_opencode auth list --format json
"$OPENCODE" --server "$SOURCE_SERVER" auth list --format json
)
```

No automatic retry, switch, rollback, or logout is authorized by this pipe. If it fails, stop and review metadata through the owner process. The commands above are instructions for a later approved Phase C; setup ran CLI help only, not auth operations.

During fresh OAuth, the owner verifies GitHub identity in the provider flow:

```zsh
isolated_opencode auth login github-copilot
isolated_opencode auth list --format json
```

After transfer or OAuth, one or more attested saved Copilot rows are acceptable; multiple appropriate rows do not require fresh OAuth. Record the **complete** approved non-secret ID set and expected FIRST active ID. The set must have unique IDs and include the expected active ID. No environment auth, unexpected integration or active `needs_auth` is acceptable. IDs/labels are not cryptographic GitHub identity or whole-session pinning.

Only after that review, the owner may create the private marker below, replacing every placeholder and listing **all** approved IDs. This non-overwriting block is for later owner execution, not setup. Include no names, tokens or credential payloads. A pre-existing marker needs explicit owner review, not an overwrite to pass a gate.

```zsh
(
set -e
umask 077
set -o noclobber
cat > "$RUNTIME/state/opencode/owner-auth-validation.json" <<'JSON'
{
  "version": 1,
  "profile": "autonomous",
  "lane": "reliability",
  "status": "owner-validated",
  "ownerConfirmedIdentity": true,
  "ownerConfirmedAllRows": true,
  "expectedCredentialId": "cred_REPLACE_WITH_OWNER_VERIFIED_ID",
  "approvedCredentialIds": ["cred_REPLACE_WITH_OWNER_VERIFIED_ID"],
  "validatedAt": "REPLACE_WITH_CURRENT_ISO8601_UTC_TIMESTAMP"
}
JSON
chmod 600 "$RUNTIME/state/opencode/owner-auth-validation.json"
)
```

Each new/resumed launch validates exact set membership, unique integration/connection rows, valid metadata/status and expected active ID. Resume is also bound to the ORIGINAL approved active ID and set. The launcher never creates the marker or authenticates. Legitimate reauthentication with new IDs needs explicit owner reauthorization or a separately approved continuation; replacing today's marker cannot silently rebind an existing assignment.

Do not export credentials to a file, terminal, trace, log, or chat. Do not share the default session database. The only conditional transfer is native Copilot-only export stdout directly piped into native import stdin; all saved rows move together, with no account selector. Only the intended destination native credential DB may persist imported credentials. Disable shell tracing and output capture during that owner-authorized pipe. No transfer file, synchronization service, or new credential infrastructure is part of this setup.

Local logout removes a local entry and may select the next saved row; it does not remotely revoke OAuth. Owner GitHub OAuth revocation can affect both transferred copies. Recheck both profiles after owner reauthentication and obtain new/continuation authority when original IDs change. Account switching and credential lifecycle operations are not autonomous actions.

### Later owner validation commands and limits

After separate owner execution approval, check the Copilot catalog for `gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6.1-terra`, and `gpt-6-luna`, including requested medium/high variants. Missing entries fail visibly, without fallback:

```zsh
isolated_opencode models
```

Correction to the historical runbook: v2.4.3 **does honor** `OPENCODE_DISABLE_MODELS_FETCH=1` or `true`. In the [pinned source](https://github.com/anomalyco/opencode/tree/4e517ca4987fd57daffef1b47dd16c31c165b114), `cli/server-process.ts:117–121,229–231` maps it to `models.fetch=false`, consumed by `routes.ts:182–188`. This controls the public models catalog fetch **only**, not all network, authenticated provider traffic, paid inference, offline operation or sandboxing. Historical receipts are not retroactively offline proof. Startup/catalog/account checks can make network requests.

The owner may then authorize exactly one small inference smoke:

```zsh
isolated_opencode run --auto --agent autonomous \
  --model 'github-copilot/gpt-6.2-sol#high' --format json \
  'Owner-authorized Phase C identity/model smoke only. Return PROFILE_SMOKE_OK once. Do not use tools, delegate, edit files, or start another operation. Budget: one response, at most 500 output tokens and two minutes.'
```

Expected: the exact model resolves without fallback, one `PROFILE_SMOKE_OK` completion, finite native token/cost observations, and no tools/delegation. The owner rechecks destination auth metadata afterward and checks the source independently. Allow two minutes and a small Copilot quota charge; price is unknown until owner/account billing is checked. Set the acceptable account/quota ceiling before running and interrupt if exceeded. Prompt limits are cooperative, not enforced billing limits. Native cost is not provider billing. Do not print full assistant-message histories or credential material.

This smoke does not establish filesystem/process containment. The approved Phase B native scripted fixture now executes actual native read/write/edit/shell/delegation through a keyless canned loopback transport: `apiKey` is omitted, and the fixture asserts no Authorization header at its model endpoint. Fresh owned test state and hard denials for real providers prevent real model inference. Saved-approval seeding uses only its owned temporary native server. These checks are synthetic native execution, not authenticated Copilot behavior or an end-to-end real assignment. The earlier `settings.apiKey:false` blocker is historical, not the current result. No production API execution path or provider fallback has been added.

## Owner Git identity, separate from authentication (not provisioned)

No real commit identity has been selected or approved by setup or by earlier manual profile publication. Before ordinary autonomous commits, the owner must explicitly choose the intended name and email (including an approved noreply address if preferred). Do not copy host global config or mutate shared repository-local config, especially for linked worktrees. Missing identity blocks commits, not independent local work. No ambient SSH/token borrowing or credential provisioning is permitted; real push auth remains a separate later owner operation.

The optional `owner-git-identity.json` accepts **exactly four fields**: `version: 1`, `status: owner-approved`, `name`, `email`. It must be an owned, canonical, single-link regular `0600` file, at most 4096 bytes, with no duplicate decoded member keys, including escaped aliases. Names/emails must pass the loader's validation. Replace the placeholders only after the owner's explicit choice; do not overwrite existing approval:

```zsh
(
set -e
umask 077
set -o noclobber
cat > "$RUNTIME/state/opencode/owner-git-identity.json" <<'JSON'
{
  "version": 1,
  "status": "owner-approved",
  "name": "REPLACE_WITH_OWNER_APPROVED_NAME",
  "email": "REPLACE_WITH_OWNER_APPROVED_EMAIL_OR_NOREPLY"
}
JSON
chmod 600 "$RUNTIME/state/opencode/owner-git-identity.json"
)
```

Later owner-only validation uses the production loader and isolated environment, without a commit or credential lookup:

```zsh
node --input-type=module - "$PROFILE" "$RUNTIME" "$WORKTREE" "$SAFE_PATH" <<'JS'
import path from "node:path"
import { pathToFileURL } from "node:url"
import { execFileSync } from "node:child_process"
const [profile, runtime, worktree, safePath] = process.argv.slice(2)
const { loadGitIdentity } = await import(pathToFileURL(path.join(profile, "lib/git-identity.mjs")))
const identity = await loadGitIdentity(path.join(runtime, "state/opencode"))
if (identity.binding.status !== "owner-approved") throw new Error("Owner identity approval is missing")
const env = { ...identity.environment, PATH: safePath, HOME: path.join(runtime, "state/opencode/home"), TMPDIR: path.join(runtime, "cache/opencode/tmp") }
const expected = `${env.GIT_AUTHOR_NAME} <${env.GIT_AUTHOR_EMAIL}> `
for (const variable of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
  const resolved = execFileSync("git", ["var", variable], { cwd: worktree, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  if (!resolved.startsWith(expected)) throw new Error("Isolated identity resolution mismatch")
}
console.log("Approved isolated author/committer resolved; no commit or Git authentication tested.")
JS
```

The launcher loads this validated snapshot into both metadata and native execution environments: system/global Git configs are `/dev/null`, `user.useConfigOnly=true`, and explicit author/committer variables prevent borrowing a repository identity. Without approval those identity variables are empty. This is cooperative, not protection from deliberate shell overrides. Original raw-file/environment and helper fingerprints bind the assignment; later identity changes require new/continuation authority, not silent rebinding. Disposable ordinary/linked-worktree tests made actual local commits with **synthetic** author/committer identities; they prove neither real identity approval nor push authentication.

## Staged operational validation (future only)

Execute none of these stages during amendment setup:

1. Owner authentication, account/catalog validation and the small live smoke above.
2. Separately approved **LOCAL-ONLY** static recovery-test inventory.
3. Separately approved meaningful **LOCAL** implementation exercising useful delegation, tests, authorized local commits and guarded resume.
4. Separately authorized publication/CI assignment with the existing per-assignment safeguards.

The static inventory is not end-to-end implementation proof. No real defect or issue has been invented, and no stage, Git auth, live-provider or hardware validation is setup-verified. Keep the first pilot local-only. These prerequisites do not introduce a mandatory hierarchy or gratuitous review gates between stages.

## Create and run a separately approved assignment

The static proposal is in [`assignment.example.json`](./assignment.example.json). It maps recovery guards in `tools/recovery/recovery.sh` to assertions in `tools/recovery/tests/rgate-session.bats` and `tools/recovery/tests/recovery.bats`, then reports one evidenced missing assertion or no actionable gap. It must not run recovery commands, claim hardware atomicity, operate hardware, create an issue, or implement a production fix. The assignment's scope and acceptance criteria must contain enough owner-reviewed detail to execute safely. The isolated runtime does not include GitHub CLI credentials; if the linked issue cannot be read with the approved available tools, the agent must stop and report that blocker rather than borrow credentials.

Before a future run, the owner must approve a linked GitHub issue and a **new** assignment (`version: 1`, `executionVersion: 2`, unique ID, `status: approved`) with exact issue repository/number/URL, non-setup issue branch, base SHA ancestral to both local `main` and worktree `HEAD`, and a permitted model. `resources.maxNativeSteps` is a positive safe integer for cumulative primary steps and may exceed 512; `maxTokens` is a positive integer, `maxSubagents` a non-negative integer, and `maxMinutes` a finite positive active-time ceiling. `maxEstimatedCostUsd` is optional (absent/null = no ceiling; finite positive = explicitly authorized ceiling). Legacy approved `maxCostUsd` execution is incompatible and fails closed, without migrating/resetting state. Preserve the original unapproved v1 setup proposal; do not turn it into executable authority. Retain exclusions and acceptance criteria. The owner arranges the approved branch; the launcher never switches branches, invents an issue or grants publication.

Only after Phase C validation and separate authorization for model execution, invoke:

```zsh
"$PROFILE/launch.zsh" new \
  --lane reliability \
  --worktree "$WORKTREE" \
  --assignment "$HOME/path/to/owner-approved-assignment.json"
```

The launcher verifies the branch, base, runtime digests, effective config/agent, owner auth marker, and native credential metadata before starting the explicit `--standalone run --auto --agent autonomous` command. It writes a launcher checkpoint under the private runtime and a lane report under `cardputer-lab/.project-plans/autonomous-engineering/reports/reliability/`. It does not print model JSON event content.

The agent writes sanitized `progress.md` and optional `outcome.json` inside its assigned report directory. Outcome `version: 2` requires exact `assignmentId`, current `executionId`, `status` (`completed`, `checkpointed`, `no-independent-work`), `acceptanceCriteriaEvidence`, `verification.physicalValidation` (`not-required`, `verified`, `pending`), `authorizationFindings`, and `ownerApprovalRequests` (action, risk, intervention, dependencies, unmetAcceptanceCriteria). Optional `hardwareValidationQueue` contains strings. `workBinding` contains current trimmed `git rev-parse HEAD`, SHA256 of trimmed `git diff --binary HEAD --` output (`diffSha256`), and SHA256 of trimmed `git status --porcelain --untracked-files=all` output (`statusSha256`). The prompt supplies the current execution ID and exact contract.

Completion requires fresh relevant-work proof and one non-empty verified evidence string per criterion. Stale, missing, invalid or hardware-unverified evidence is not fully accepted. Any Git-visible untracked file conservatively refuses completed verification because status does not bind its content; the launcher does not read potentially private contents. Track/commit only eligible authorized public work, never protected or unrelated files merely to pass. Otherwise checkpoint partial work.

Reports keep `engineering`, `verification` (including `physical-pending` and `independentQA: not-established`), `accounting`, `authorization`, and `execution` independent; `status`/`stopReason` are derived summaries, not competing truth. Valid completion with unknown optional child steps can remain complete. Budget overruns retain the engineering result but grant no resume/push/retry. Authorization violations or invalid evidence prevent automatic acceptance/publication. Preserve partial failures. Agent evidence is not independent QA. Report owner-only actions and continue independent work; `no-independent-work` concludes blocked without an approval retry.

The setup worktree branch `chore/autonomous-reliability-setup` is setup-only and cannot run assignments. No real assignment was launched as part of this setup.

## Resume, cancellation, and recovery

The launcher records the native session ID and creation fingerprint. To resume, provide the same assignment file and exact session ID shown in the previous sanitized launcher result:

```zsh
"$PROFILE/launch.zsh" resume \
  --lane reliability \
  --worktree "$WORKTREE" \
  --assignment "$HOME/path/to/owner-approved-assignment.json" \
  --session-id ses_REPLACE_WITH_RECORDED_SESSION_ID
```

Resume never intentionally creates a replacement session. It checks original config/instructions/agreement, launcher/policy/helper and isolated identity fingerprints, effective native authority, original active credential and complete approved ID set, assignment/private snapshot and push digests, checkpoint/report paths, native session ID/project/location/parent/creation time, cumulative budgets and current owned lifecycle before prompting. Incompatible state, exhausted/applicable uncertain budgets, missing checkpoints/sessions or unsafe/unknown lifecycle stop without resetting counters. Unknown optional child steps or cost without a ceiling alone do not block. Completed or `no-independent-work` results, failed/abnormal execution and invalid/unsafe authority do not grant resume. Original bindings are immutable; use owner-approved continuation, not a migration or today's matching refresh to rebind old work. Late private-input rechecks reject tested snapshot races, but neither filesystem checks nor native lookup-to-launch are atomic. The accepted session-deletion race can be detected after execution; it is not prevented. No session-delete or alternate API execution path is added.

Request cancellation from another terminal:

```zsh
"$PROFILE/launch.zsh" cancel \
  --lane reliability \
  --worktree "$WORKTREE" \
  --assignment "$HOME/path/to/owner-approved-assignment.json"
```

All launcher paths targeting one canonical worktree share host `~/.opencode-autonomous-locks/<SHA256(canonical-worktree)>.json`, independent of runtime, assignment ID or launcher clone. The canonical directory is current-UID-owned `0700`; records are owned single-link regular `0600` files with assignment/runtime/worktree/UID/run-token/PID/operation bindings. Independent worktrees can run concurrently. Ownership spans consequential preflight, execution, checkpoint and finalization; it is not isolation from manually launched tools or overlapping agent writers.

Cancellation is cooperative and ownership-bound. Accepted cancellation during preflight is checked before spawn; positive no-process NEW results are prepared/cancelled or failed-before-start, never running, and prior RESUME state remains unchanged. Prepare/refresh cancellation is explicitly **refused**. CLI exit or a new process's empty active set never proves quiescence. Current terminal root/child execution metadata, complete available job observations and clean native drain can support only **no known owned work active**, not arbitrary OS-process absence. Last terminal outcomes alone are insufficient. Missing, abnormal or unknown owned lifecycle retains `RECOVERY` ownership for the owner, even when engineering work is useful. Lock/filesystem/native lookup checks retain non-atomic races. Never force-unlock, delete sessions/history, manipulate native DBs, reset counters, add a hard supervisor or erase recovery evidence.

## Verification status: implemented, reviewed and inert-verified

The December 7 D1–D6 amendment, corrective work and final private-discovery correction are implemented and independently reviewed. Source and actual deployment/effective-config post-audits returned **APPROVE**; the final deployment audit had **0 Must / 0 Should / 0 Unrelated** findings. Coordinator verification is complete. Operational readiness remains **AWAITING OWNER AUTHENTICATION/VALIDATION**.

On 2026-12-08, the latest full inert suite passed **206/206 test records**, with **0 failures, cancellations, skips or todos**, in **94.236 seconds** of Node-reported duration (**94.267 seconds** wall time). These are **163 top-level plus 43 nested records**, not 206 distinct top-level tests. The full run includes **12 actual-native fixture cases** and **one supplied-string `Permission.ask` evaluation case**. Those are case counts, not tool-call counts, and do not establish authenticated Copilot behavior or a real autonomous assignment.

Portable test command from the config repository:

```sh
node --test --test-reporter=tap profiles/autonomous/tests/*.test.mjs
```

The recorded invocation used an explicit four-key allowlist (`PATH`, `TMPDIR`, `LANG=C`, `OPENCODE_DISABLE_MODELS_FETCH=1`) and umask `077`, not the caller's default shell environment. The tested 25-file snapshot also passed **41 static checks** and a strict **source-directory-only Gitleaks scan with 0 findings**. This is not a staged-diff, all-outgoing-history or CI pass. Earlier targeted A/B/C1/C2 receipts remain historical evidence; they are not substituted for this full result.

Recorded model-free native checks confirmed only the reviewed config and explicit CLAUDE agreement, `/bin/sh`, depth one, the expected eight-agent roster, primary `github-copilot/gpt-6.2-sol#high`, and native/config caps of 512 for autonomous/general/build/plan and 128 for explore. All **170 ordered global policies**, including the terminal **15 privacy/glob denials**, matched the source, with no active push exception. All 14 configured primary permission rules remained unchanged and ordered within native metadata; two additional built-in BrowserPlugin denials are not a configured foreign plugin or authority expansion. Global hard denials remain independent of ordinary/saved permissions; no production verifier was relaxed. Effective-authority SHA256: `c3b1a169f9e13acd03dd6cde9bc7d250903f917578d8e4468fa221a366f42f02`.

The four model-free commands were two `debug config` / `debug agents` pairs using normal `--standalone` startup, not passive, zero-I/O or offline inspection. They prove neither full assembled prompt behavior nor owner authentication, account/catalog/model availability, real inference/prompt/assignment execution, browser actions, Git authentication, CI, hardware or OS containment. The source-consistent interpretation uses upstream `4e517ca4987fd57daffef1b47dd16c31c165b114`, not a cryptographic installed-binary/source mapping. Recorded verification versions were Node v24.15.0, Git 2.56.1, OpenCode 2.4.3, Zsh 5.9, macOS 26.7.3 and Darwin 25.6.0 arm64; version strings are not binary/source attestations.

The post-verification edits change only documentation status and the displayed TAP test command, not executable profile code, policies or runtime `AGENTS.md` instructions. No new full suite or scanner run was performed for these documentation edits. Owner command blocks and all D1–D6 features remain unchanged. No real identity/auth marker or credential was provisioned, and all four operational validation stages above remain unexecuted.

Manual setup review-branch publication is independent of the autonomous assignment's later D5 publication/CI stage. It remains subject to the existing tests, review, privacy, staged/all-outgoing-history and destination checks; no PR, merge or CI success is implied. GitHub branch history and the owner handoff identify the published revision. Earlier normal-owner-context baseline publication is not isolated-profile Git identity or authentication validation.

### Historical baseline proof, not amendment full-suite proof

Baseline `2c8ebcd4fbb6f3de0981d25d0a91010a4be91a3f` was implemented, reviewed and independently verified. On 2026-12-07, its runtime-core, safety and delivery reviews returned **APPROVE, 0 Must / 0 Should / 0 Unrelated**. Gandalf's baseline full suite passed **68/68, 0 failed/cancelled/skipped/todo, 52.031 seconds** (`duration_ms: 52031.239667`). The latest baseline writer receipt supplied by the coordinator was **50.258 seconds**, also historical, not a result for the amendment. Owner authentication/validation and any executable assignment remained separate.

The writer's earlier full-suite proof also passed **68/68 in 48.571 seconds** and remains preserved in local verification receipts. Its earlier 68-test/48.306-second run precedes the final incomplete-proof guard. The Stage 2 63-test/46.231-second receipt, its 62-test predecessor, and the 26-test historical receipt precede the baseline publication fix. Slice 1's 49 targeted checks and post-inspection snapshot tracer were covered by that baseline suite. Historical docs-only snapshots and coordinator receipts remain local.

The destination-proof tracer uses the full helper CLI and distinct owned HTTPS/SCP metadata for the same approved repository. One destination proves the assignment base while the other returns an older main tip: the old pooled state incorrectly validated a clean tail, confirming RED. The helper now retains verified per-destination state and excludes base history only when every actual push URL independently proves it published/reachable. Fresh all-history checks catch the introduced-then-deleted pre-base secret; both independent proofs may exclude published history, neither proof scans all HEAD history, and incomplete/unknown/legacy pooled state blocks. A second RED→GREEN check rejects sparse internal proof arrays instead of letting missing entries vacuously satisfy every-destination proof; the actual CLI constructs dense per-URL state. Existing feature-tip agreement and ancestry/empty-range guards remain fail-closed. Publication tests passed 16/16 before the final full suite. The actual native metadata-command compound check also denied all four inert protected operations under auto/overlay with no sentinel execution; the suspected bypass was not reproduced and no policy/config change was made. The safety re-audit and independent coordinator Verify are complete.

Historical coverage includes preparation/refresh integrity, atomic publication failures, overlays, stable binary pinning, auth/session metadata, report paths, usage/budgets, locking, interruptions and sanitized reports. The fake CLI performs a real scratch-file edit, Node test, docs write, authorized synthetic assignment-change Git commit, checkpoint and stop. That workflow is scripted simulation, not autonomous Copilot proof. Amendment regressions add independent outcome facts, permissive optional telemetry, active-time/resume preservation, current evidence/work binding, canonical-worktree ownership/lifecycle, complete auth binding, private guards, isolated identity and the unstarted agreement gate. These regressions are included in the current 206-record proof above, not a live-assignment proof.

The historical 68-test suite had 57 adapter/helper/launcher tests, one direct native `Permission.ask` test and ten actual native tool-execution tests. Supplied-string permission evaluation is not FileAccess/shell/delegation execution. Separate keyless canned-loopback tests executed actual native `/bin/sh`, own linked-worktree/report reads and edits, owner/shared/sibling read-only boundaries, protected command-prefix/metadata-compound and CI-dispatch denials under auto/overlay, `.env`/`.env.local` read/grep non-disclosure despite saved approval, child hard gates/depth one, and one canonical inert scoped push with unauthorized variants denied. Native execution uses isolated derived fixture config; fake CLI tests exercise the public launcher interface. Neither is authenticated end-to-end launcher/Copilot proof.

Owned history fixtures validate all outgoing commits, published/unpublished first-push bases, divergent/unknown history, introduced-then-deleted secrets, scoped auth/check digests and per-SHA CI expected/missing/not-triggered summaries. Real Git auth, remote URLs and CI remain untested. Production rejects overlays before launch. Lexical final/ancestor symlink mutations and shell-mediated external writes remain explicit gaps, not containment passes. Shell `cd`/workdir does not change SessionCWD; native `cd` is hard-denied. Public unauthenticated catalog GETs may occur; no offline claim follows from historical receipts or the catalog-fetch flag. No real provider inference, hardware or OS sandbox is involved. Baseline and amendment source/deployment verification are complete within these limits; operational readiness remains **AWAITING OWNER AUTHENTICATION/VALIDATION**.
