# OpenCode Personal Configuration

Personal OpenCode configuration defining the agent roster, skill library, and orchestration workflow for AI-assisted development.

## Language

### Agents

**Agent**:
A named persona with a model, mode, and permission set that fills one role in the orchestration workflow.
_Avoid_: bot, assistant

**Gandalf**:
In the default interactive profile, the primary orchestrator agent and single entry point for user intent.

**Legolas**:
The read-only codebase exploration agent.

**Radagast**:
The read-only external research agent.

**Aragorn**:
The sole write-capable agent in the default interactive roster.

**Saruman**:
The adversarial reviewer agent and mandatory gate before and after non-trivial implementation in the default interactive profile.

**Autonomous profile**:
An explicitly selected engineering environment for owner-approved assignments, separate from the default interactive workflow. It is not an OS sandbox.

**Autonomous execution**:
Authority to plan, prioritize, implement, and validate work within an owner-approved assignment.

**Autonomous scope selection**:
Authority to choose or redefine objectives and priorities. This is not granted to the initial autonomous profile.

**Bounded assignment**:
Work defined by objectives, authorized scope, acceptance criteria, and resource constraints, rather than by size or duration. It may be substantial and span several hours.

**Cooperative restriction**:
A rule the agent must follow that the runtime does not fully enforce.

### Workflow Concepts

**Skill**:
An on-demand workflow package loaded only when its trigger conditions match.
_Avoid_: template, runbook

**Command**:
A user-facing slash-command that invokes exactly one skill or script.
_Avoid_: alias

**Instruction**:
An always-loaded policy document that applies to all agents unconditionally.

**DCP**:
Dynamic Context Pruning — the autonomous context-compression subsystem.
_Avoid_: compaction

### Process Terms

**Triage**:
The classification of incoming work as trivial or non-trivial, determining whether the full plan cycle applies.

**Post-implementation audit**:
Saruman's mandatory review of Aragorn's changes against the approved plan.
_Avoid_: post-mortem, retrospective

**Render envelope**:
A local preview artifact containing formatted output for review before any remote mutation occurs.

**Steel-man**:
Arguing the strongest honest case for each viable option of a decision, then re-ranking — may overturn prior recommendations. Generative, not adversarial; distinct from **Saruman** review, which attacks one chosen artifact.
_Avoid_: devil's advocate (manufactured dissent, banned by the honest-disagreement default)

**Disqualifier**:
Cited evidence permitting a **Steel-man** to dismiss an alternative in one line: a user-stated constraint, a verified fact (file:line, doc, test output), or a quoted prior user decision — and showing how it excludes the alternative. Best practice, conventions, simplicity, and prior recommendations are arguments, not disqualifiers.

### GitHub Scope

**Repository Scope Gate**:
A guard in the personal-GitHub skills (to-issues, triage) that proceeds only when the target repository's owner is the user's own account (skwid138). It refuses repositories owned by Wpromote — routing that work to Jira tooling — and fails closed when ownership cannot be determined.
_Avoid_: owner allowlist (that is the mechanism, not the guard), Wpromote denylist

## Relationships

These relationships describe the default interactive profile. The autonomous profile does not inherit its mandatory Gandalf/Aragorn/Saruman hierarchy.

- **Gandalf** delegates to **Legolas**, **Radagast**, **Aragorn**, and **Saruman**.
- **Saruman** gates **Aragorn** — reviews before writes (plan review) and after writes (post-implementation audit).
- A **Command** invokes exactly one **Skill** or script.
- **Gandalf** may dispatch multiple **Agents** while executing a **Skill**.
- **Instructions** are always loaded; **Skills** are loaded on demand.
- The **Repository Scope Gate** policy is enforced in three places: the `gh-label-sync` script via a typed-slug owner allowlist in bash, and the **to-issues** and **triage** skills via runtime `gh repo view` owner discovery. The allowlist is the mechanism; the gate is the shared policy. The two skills share identical gate policy, differing only where triage gates before reads (not just mutations) and refuses Wpromote work without a skill handoff.

## Example dialogue

> **Dev:** "I want to implement this Jira ticket."
> **Gandalf:** "I'll load the **jira-plan** skill, dispatch **Legolas** for exploration, and synthesize a plan for **Saruman** to review."
> **Dev:** "Saruman approved. Go ahead."
> **Gandalf:** "Dispatching **Aragorn**. Once done, **Saruman** runs the **post-implementation audit** before I verify."

## Flagged ambiguities

- "config" — in this repo refers to the OpenCode configuration itself (`~/.config/opencode/`), not application configuration in target projects. Use "project config" for the latter.
- "wrapper" — refers to the OpenCode launcher wrapper that enables conditional context injection, not a code wrapper/decorator pattern.

### Council Review

**Council:**
A parallel multi-model adversarial review where 3-4 frontier models independently review the same artifact, then an aggregator synthesizes findings.
_Avoid_: ensemble, swarm

**Councillor:**
One reviewer session in a council — the existing reviewer agent (default: Saruman) prompted with a specific model override.
_Avoid_: reviewer instance, agent clone

**Aggregator**:
The council aggregator — either the bundled `council-plugin-aggregator` (default) or a user-specified agent. Performs lightweight structural synthesis (dedup, agreement counting, grouping) without making judgment calls. Final verdict authority stays with Gandalf.
_Avoid_: council master, synthesizer, arbiter

**Council Fallback:**
When fewer than 2 councillors return valid responses, the council fails and Gandalf falls back to solo Saruman review.
_Avoid_: degraded council

### Permission Philosophy

**Read-allow by default**:
All read-only commands and safe external directories are allowed globally so every agent (including council child sessions) can access them. Council sessions treat `ask` as effectively `deny` due to the upstream permission-prompt bug (opencode#28037), so any command an agent legitimately needs must be explicitly allowed.

**Deny rules serve three purposes**:
1. Block destructive operations (rm, force-push, sudo, sed -i)
2. Guard against hallucinated paths that would hang council sessions
3. Prevent council/plugin-spawned agents from getting stuck on prompts (requires full terminal close to recover — can't even exit the TUI)

**Last-match-wins ordering**:
`"*": "ask"` must be first (lowest priority). Specific allow/deny rules after it override. Agent-level permissions layer on top of global rules additively.
