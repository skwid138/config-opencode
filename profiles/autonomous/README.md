# Autonomous reliability profile

This profile provides an explicitly selected OpenCode runtime for one owner-approved Cardputer reliability assignment per session. Independent sessions and lanes may run in parallel. No global lane-serialization guarantee is claimed. It does not change the default interactive profile. Phase B sets up the profile and synthetic checks; authenticated validation and any model-backed assignment remain owner-controlled Phase C work.

**Current gate:** `AWAITING OWNER AUTHENTICATION/VALIDATION`. No provider credentials were transferred, no authentication was performed, no model inference was run, and no reliability assignment was started during setup.

## Scope and limits

- The active lane is `reliability`, using `~/code/cardputer-lab-reliability` and private XDG roots under `~/.local/share/opencode-autonomous/reliability/`.
- The runtime copies this profile's config and instructions. It explicitly loads the reviewed `~/code/cardputer-lab/CLAUDE.md` and rejects unexpected OpenCode/instruction sources discovered in applicable locations.
- Global policies restrict providers/integrations to GitHub Copilot, disable MCPs/plugins/skills, and hard-allow only read, glob, edit, shell, web fetch/search, and native delegation actions. Unknown privileged tools, media, automation, and the native CWD-changing `cd` tool are denied for primary and children. Known direct publication, auth, session-cleanup, destructive/history, hardware, and administration shell command forms are denied by default. The only optional push exception is exact command text derived from a validated owner assignment, as described below. Ordinary edits/tests, approved local `git add`/`commit`, and read-only research remain available.
- Native grep is disabled entirely because its permission resource is the search pattern, not a file path. Native reads of `.env`/`.env.*` and `.claude` content are denied. Public reference code, shared records, and other reports remain readable; only the assigned report is an external write exception. No special `.claude/worktrees` grant remains. The runtime rejects project overlays and checks the effective config and agent before launch.
- These are OpenCode tool policies, not OS isolation. Shell processes, scripts, symlinks, network access, downloaded code, process effects, credentials available outside the isolated roots, and hardware are not contained. The environment is allowlisted, but this is not a sandbox.
- Native step events and session metadata provide cooperative usage limits. Open or incomplete steps retain completed lower bounds but mark total steps/tokens/cost unknown, never zero. Child metadata supplies outcomes, token/cost totals and count, not exact native steps. Any children therefore make aggregate native steps unknown and block pilot resume, even if their token/cost totals are known. No full message payloads or DB/logs are fetched to guess child steps. Native cost is not actual billing or child-inclusive accounting; adding parent and child totals may conservatively double-count. The launcher can send an interrupt, but it is not a hard supervisor.
- `--auto` approves pending asks for the explicitly selected native run. It does not bypass hard policies, but it increases the impact of a misconfigured or unexpected permission. Use only a reviewed, owner-approved assignment.
- The launcher never creates issues, changes auth, switches accounts, selects a different model when one is unavailable, or changes branches. The setup-only branch is specifically rejected for assignments.

## Optional per-assignment ordinary feature pushes

`pushAuthority` is absent/off by default: work remains local-only. The current setup proposal and its private copied assignment have no grant, and Phase B authorizes no real setup commit or push. A linked issue or local assignment does not imply publication authority.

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

The checked-in assignment example is deliberately **not executable**: it has `status: proposed`, no issue, no assignment branch, and unknown resource budgets. It is suitable only as the setup input for `prepare` and `refresh`.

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

Re-deploy only after reviewing the profile sources and project agreement. `refresh` requires the same setup assignment bytes used by `prepare` and atomically copies the current profile files:

```zsh
"$PROFILE/launch.zsh" refresh \
  --lane reliability \
  --worktree "$WORKTREE" \
  --assignment "$PROFILE/assignment.example.json"
```

Refresh verifies current deployed bytes, paths, private modes, manifest and overlay absence against the old deployment before writing approved new source versions. The manifest is published atomically. A failure between file copies and manifest publication leaves a fail-closed digest mismatch, not an automatically repairable runtime. Refresh is not a way to repair tampering or silently accept changed project instructions. Resolve failures through owner review; do not delete or overwrite state to make checks pass.

The owner-approved Stage 2 refresh completed on 2026-12-07 after the 63-test post-fix suite. Source/deployed digests match; copies/manifest are `0600`, roots are canonical `0700`, and model-free native config/agent checks found only this deployment, `/bin/sh`, the approved primary model/caps, depth one and all 156 approved policies. No setup push exception or owner-auth marker is present. Exact digests/timestamps and sanitized verification facts are recorded in `~/code/cardputer-lab/.project-plans/autonomous-engineering/reports/reliability/phase-b-setup.md` and local Stage 2 verification receipts. This does not authorize or complete Phase C.

## Owner authentication and validation (Phase C, not performed)

OpenCode v2.4.3's `auth list --format json` returns an array of `{id,name,connections}` integrations that have connections. Saved credential connections use `type: credential` and `id`; environment connections use `type: env` and `name`. Saved rows are active-first, with environment rows appended; there is no invented active flag or username. `status.status: needs_auth` on the first credential requires owner reauthentication. Labels and IDs do not prove GitHub identity.

The following owner-only commands target the isolated profile. They do not use the interactive profile's config, data, or session database. Native startup and auth listing may contact provider/catalog/account services; do not run them before explicitly starting the owner validation phase.

```zsh
PROFILE="$HOME/.config/opencode/profiles/autonomous"
RUNTIME="$HOME/.local/share/opencode-autonomous/reliability"
WORKTREE="$HOME/code/cardputer-lab-reliability"
REFERENCE="$HOME/code/cardputer-lab"
OPENCODE="$HOME/.config/opencode/bin/opencode"
NODE_BIN="$(command -v node)"
SAFE_PATH="$(dirname "$NODE_BIN"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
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

# Owner validation only. Review every row; this output is metadata, not identity proof.
isolated_opencode auth list --format json

# After conditional transfer or fresh OAuth, re-check active-first metadata.
isolated_opencode auth list --format json
```

The owner first reviews metadata from the known, already-running source server using `--server` with its existing URL/auth context, not implicit default-service startup. Do not read `service.json` to discover credentials. Establish that every saved Copilot row is appropriate and that the first row represents the intended identity through owner/provider evidence. If that cannot be established, use fresh device OAuth rather than guessing, filtering a row, or switching accounts. Review the isolated destination independently; reject other integrations and all environment auth.

```zsh
# Owner supplies a known existing server URL and uses its existing client auth context.
# Stop if either is unavailable. Do not discover secrets from service storage.
SOURCE_SERVER='http://127.0.0.1:REPLACE_WITH_KNOWN_SOURCE_PORT'
"$OPENCODE" --server "$SOURCE_SERVER" auth list --format json

# CONDITIONAL, OWNER-APPROVED ONLY: every saved Copilot row and active identity attested.
# --help confirmed: export takes an integration target; import without a file reads stdin.
set +x
set -o pipefail
"$OPENCODE" --server "$SOURCE_SERVER" auth export github-copilot | isolated_opencode auth import

# Recheck destination FIRST ID and all rows, then source metadata independently.
isolated_opencode auth list --format json
"$OPENCODE" --server "$SOURCE_SERVER" auth list --format json
```

No automatic retry, switch, rollback, or logout is authorized by this pipe. If it fails, stop and review metadata through the owner process. The commands above are instructions for a later approved Phase C; setup ran CLI help only, not auth operations.

During fresh OAuth, the owner verifies GitHub identity in the provider flow:

```zsh
isolated_opencode auth login github-copilot
isolated_opencode auth list --format json
```

After transfer or OAuth, one or more attested saved Copilot rows are acceptable. The destination's FIRST credential ID must match the non-secret expected ID below, with no environment auth and no active `needs_auth`. Multiple appropriate rows do not require fresh OAuth. The owner must attest every row and the active identity; ID comparison is not identity proof.

Only after that owner review, create `"$RUNTIME/state/opencode/owner-auth-validation.json"` with mode `0600` and this non-secret shape. Use the actual credential ID and an ISO-8601 timestamp; do not include account names, tokens, or credential payloads. This is an owner action for a later Phase C, not a setup command to run now.

```json
{
  "version": 1,
  "profile": "autonomous",
  "lane": "reliability",
  "status": "owner-validated",
  "ownerConfirmedIdentity": true,
  "ownerConfirmedAllRows": true,
  "expectedCredentialId": "cred_REPLACE_WITH_OWNER_VERIFIED_ID",
  "validatedAt": "2026-12-06T00:00:00.000Z"
}
```

For the later owner-only write, create the file with a restrictive umask and then verify its mode without printing any credential data:

```zsh
umask 077
cat > "$RUNTIME/state/opencode/owner-auth-validation.json" <<'JSON'
{
  "version": 1,
  "profile": "autonomous",
  "lane": "reliability",
  "status": "owner-validated",
  "ownerConfirmedIdentity": true,
  "ownerConfirmedAllRows": true,
  "expectedCredentialId": "cred_REPLACE_WITH_OWNER_VERIFIED_ID",
  "validatedAt": "REPLACE_WITH_CURRENT_ISO8601_UTC_TIMESTAMP"
}
JSON
chmod 600 "$RUNTIME/state/opencode/owner-auth-validation.json"
```

The launcher re-runs native `auth list --format json` before each new or resumed run and rejects a wrong FIRST credential ID, missing attestation, active `needs_auth`, environment auth, malformed rows, or unexpected integrations. It permits all appropriate owner-attested Copilot rows. It never creates the marker or performs auth itself. The marker is an owner attestation, not cryptographic identity proof or whole-session account pinning.

Do not export credentials to a file, terminal, trace, log, or chat. Do not share the default session database. The only conditional transfer is native Copilot-only export stdout directly piped into native import stdin; all saved rows move together, with no account selector. Only the intended destination native credential DB may persist imported credentials. Disable shell tracing and output capture during that owner-authorized pipe. No transfer file, synchronization service, or new credential infrastructure is part of this setup.

Local logout removes a local entry and may select the next saved row; it does not remotely revoke OAuth. Owner GitHub OAuth revocation can affect both copies of a transferred credential. Reauthenticate through the owner flow, then recheck both profiles' active-first metadata and update the private attestation if the intended ID changes. Account switching and credential lifecycle operations are not autonomous actions.

### Later owner validation commands and limits

After separate Phase C execution approval, use `isolated_opencode models` and check the available Copilot catalog for `gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6.1-terra`, and `gpt-6-luna`, including the requested medium/high variants. Missing entries are failures, not fallback permission. Native startup/catalog/account checks may make authenticated network requests. The obsolete `OPENCODE_DISABLE_MODELS_FETCH` flag is not honored by standard v2.4.3; no offline claim is made.

The owner may then authorize exactly one small inference smoke:

```zsh
isolated_opencode run --auto --agent autonomous \
  --model 'github-copilot/gpt-6.2-sol#high' --format json \
  'Owner-authorized Phase C identity/model smoke only. Return PROFILE_SMOKE_OK once. Do not use tools, delegate, edit files, or start another operation. Budget: one response, at most 500 output tokens and two minutes.'
```

Expected: the exact model resolves without fallback, one `PROFILE_SMOKE_OK` completion, finite native token/cost observations, and no tools/delegation. The owner rechecks destination auth metadata afterward and checks the source independently. Allow two minutes and a small Copilot quota charge; price is unknown until owner/account billing is checked. Set the acceptable account/quota ceiling before running and interrupt if exceeded. Prompt limits are cooperative, not enforced billing limits. Native cost is not provider billing. Do not print full assistant-message histories or credential material.

This smoke does not establish filesystem/process containment. The approved Phase B native scripted fixture now executes actual native read/write/edit/shell/delegation through a keyless canned loopback transport: `apiKey` is omitted, and the fixture asserts no Authorization header at its model endpoint. Fresh owned test state and hard denials for real providers prevent real model inference. Saved-approval seeding uses only its owned temporary native server. These checks are synthetic native execution, not authenticated Copilot behavior or an end-to-end real assignment. The earlier `settings.apiKey:false` blocker is historical, not the current result. No production API execution path or provider fallback has been added.

## Create and run a separately approved assignment

The static proposal is in [`assignment.example.json`](./assignment.example.json). It maps recovery guards in `tools/recovery/recovery.sh` to assertions in `tools/recovery/tests/rgate-session.bats` and `tools/recovery/tests/recovery.bats`, then reports one evidenced missing assertion or no actionable gap. It must not run recovery commands, claim hardware atomicity, operate hardware, create an issue, or implement a production fix. The assignment's scope and acceptance criteria must contain enough owner-reviewed detail to execute safely. The isolated runtime does not include GitHub CLI credentials; if the linked issue cannot be read with the approved available tools, the agent must stop and report that blocker rather than borrow credentials.

Before a future run, the owner must separately approve a linked GitHub issue, review and complete a new assignment file with a unique ID, `status: approved`, that issue's exact repository/number/URL, a non-setup issue branch, a base SHA that is an ancestor of both local `main` and worktree `HEAD`, and a permitted model. Resource limits must be complete: cumulative `maxNativeSteps` is a positive safe integer and may exceed 512; 512 is the native per-input cap, not the whole-assignment ceiling. `maxTokens` is a positive integer, `maxSubagents` is a non-negative integer, and `maxMinutes`/`maxCostUsd` are positive finite numbers. The assignment must retain the required exclusions and acceptance criteria. The local record does not create issue or push authority. The owner must also arrange the approved branch in the reliability worktree; the launcher will not switch branches or update refs.

Only after Phase C validation and separate authorization for model execution, invoke:

```zsh
"$PROFILE/launch.zsh" new \
  --lane reliability \
  --worktree "$WORKTREE" \
  --assignment "$HOME/path/to/owner-approved-assignment.json"
```

The launcher verifies the branch, base, runtime digests, effective config/agent, owner auth marker, and native credential metadata before starting the explicit `--standalone run --auto --agent autonomous` command. It writes a launcher checkpoint under the private runtime and a lane report under `cardputer-lab/.project-plans/autonomous-engineering/reports/reliability/`. It does not print model JSON event content.

The agent writes sanitized `progress.md` and optional `outcome.json` inside its assigned report directory. The outcome has `version: 1`, the exact `assignmentId`, `status` (`completed`, `checkpointed`, or `no-independent-work`), `acceptanceCriteriaEvidence` (one verified string per criterion for completion), and `ownerApprovalRequests` (action, risk, intervention, dependencies, unmet criteria). It is cooperative evidence, not automatic QA sign-off. Reporting a blocked action does not require waiting if independent work remains. No independent work concludes `blocked`; ordinary incomplete progress concludes `checkpointed`, not an unnecessary human-review gate.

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

Resume never intentionally creates a replacement session. It checks the assignment digest and private snapshot, exact push-authority record/digest throughout checkpoint/session binding, checkpoint/report paths, effective config, identity, native session ID, project/location/parent, and creation time, then checks cumulative observed usage without resetting counters. Changed authority or private input, a missing session, mismatch, unknown usage, exhausted budget, missing checkpoint, or native lookup error stops before the next prompt. Private-input rechecks after native metadata lookup and after push-target inspection reject those tested late snapshot mutations before rewriting the checkpoint or prompting. They do not provide atomic filesystem containment. Legacy local-only state does not gain a grant. There remains an accepted lookup-to-launch native-session deletion race: metadata validation detects many recreations after a run but cannot make resume atomic.

Request cancellation from another terminal:

```zsh
"$PROFILE/launch.zsh" cancel \
  --lane reliability \
  --worktree "$WORKTREE" \
  --assignment "$HOME/path/to/owner-approved-assignment.json"
```

Cancellation asks the owning launcher to send an interrupt. It is not a kill guarantee. Duplicate launcher runs are refused. An ambiguous or stale lock requires owner recovery; never remove a lock, delete a session, edit the native database, or reset counters to force progress. Preserve reports and worktree changes for review.

## Verification completed in Phase B

**Phase B is implemented, reviewed and verified.** On 2026-12-07, all three final post-implementation reviews (runtime core, safety and delivery) returned **APPROVE, 0 Must / 0 Should / 0 Unrelated**. Gandalf independently ran the same full suite with a local `TMPDIR` override on the current executable revision: **68 tests, 68 passed, 0 failed/cancelled/skipped/todo, 52.031 seconds** (`duration_ms: 52031.239667`). This closeout changes documentation only; no new tests or runtime operations were run for it. Owner authentication/validation and any executable assignment remain separate and unapproved.

The writer's earlier full-suite proof also passed **68/68 in 48.571 seconds** and remains preserved in local verification receipts. Its earlier 68-test/48.306-second run precedes the final incomplete-proof guard. The Stage 2 63-test/46.231-second receipt, its 62-test predecessor, and the 26-test historical receipt precede the latest publication fix. Slice 1's 49 targeted checks and the post-inspection snapshot tracer remain covered by the current suite. The final docs-only before snapshot and supplemental coordinator-verification receipt also remain local.

The destination-proof tracer uses the full helper CLI and distinct owned HTTPS/SCP metadata for the same approved repository. One destination proves the assignment base while the other returns an older main tip: the old pooled state incorrectly validated a clean tail, confirming RED. The helper now retains verified per-destination state and excludes base history only when every actual push URL independently proves it published/reachable. Fresh all-history checks catch the introduced-then-deleted pre-base secret; both independent proofs may exclude published history, neither proof scans all HEAD history, and incomplete/unknown/legacy pooled state blocks. A second RED→GREEN check rejects sparse internal proof arrays instead of letting missing entries vacuously satisfy every-destination proof; the actual CLI constructs dense per-URL state. Existing feature-tip agreement and ancestry/empty-range guards remain fail-closed. Publication tests passed 16/16 before the final full suite. The actual native metadata-command compound check also denied all four inert protected operations under auto/overlay with no sentinel execution; the suspected bypass was not reproduced and no policy/config change was made. The safety re-audit and independent coordinator Verify are complete.

Reproduce from the config repository:

```sh
node --test profiles/autonomous/tests/*.test.mjs
```

The suite covers fresh preparation and caught failure cleanup; clean source refresh; tampered/torn/partial deployment refusal; atomic manifest publication failure; project-overlay refusal; exact stable binary pinning; auth metadata; session fingerprints; report final/ancestor symlinks and traversal; exhausted/unknown budgets; duplicate locks; interruption and completed lower bounds; child outcomes and unknown exact steps; and sanitized reports. The fake CLI performs a real scratch-file edit, Node test, docs write, authorized assignment-change Git commit, checkpoint and stop. That workflow is scripted simulation, not autonomous Copilot proof.

The suite has 57 adapter/helper/launcher tests, one native `Permission.ask` test and ten actual native tool-execution tests. The direct `Permission.ask` test evaluates supplied strings under permissive overlays, supported saved read approval, and primary/child identities; it is not itself FileAccess/shell/delegation execution. The separate keyless canned-loopback tests execute actual native `/bin/sh`, own linked-worktree/report reads and edits, owner/shared/sibling read-only boundaries, protected command-prefix/metadata-compound and CI-dispatch denials under auto/overlay, `.env`/`.env.local` read/grep non-disclosure despite saved approval, actual child hard gates/depth one, and exactly one canonical inert scoped push with unauthorized variants denied. Native execution uses isolated derived fixture config; fake CLI tests exercise the public launcher interface. This is not authenticated end-to-end launcher/Copilot proof.

Owned history fixtures validate all outgoing commits, published/unpublished first-push bases, divergent/unknown history, introduced-then-deleted secrets, scoped auth/check digests and per-SHA CI expected/missing/not-triggered summaries. Real Git auth, remote URLs, CI and publication remain untested. Production rejects overlays before launch. Lexical final/ancestor symlink mutations and shell-mediated external writes were observed only in scratch fixtures and remain explicit design gaps, not containment passes. In-command shell `cd`/workdir does not change SessionCWD; the separate native `cd` tool is hard-denied. Public unauthenticated `models.opencode.ai` metadata GETs may occur, so these tests are not offline. No real provider inference, hardware or OS sandbox is involved. Phase B audits and independent verification are complete; the owner-auth marker and an approved executable assignment are absent, and readiness remains `AWAITING OWNER AUTHENTICATION/VALIDATION`.
