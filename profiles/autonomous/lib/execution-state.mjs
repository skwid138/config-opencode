// Native observations are not provider billing or guaranteed child-inclusive
// totals. Missing optional child steps/cost are not, by themselves, blockers.
export function combineNativeEstimate(current, parent, primaryObserved, children) {
  if (!Number.isFinite(current) || !Number.isFinite(children)) return null
  // The completed event ledger survives missing optional Session.Info totals.
  // Parent + child totals can conservatively overlap; never add a cumulative
  // child estimate to an earlier aggregate a second time.
  return Math.max(current, (parent ?? primaryObserved) + children)
}

export function retainChildIdentities(usage, children) {
  const prior = usage.childSessionIds ?? []
  const ids = [...new Set([...prior, ...children.ids])]
  const missing = prior.some((id) => !children.ids.includes(id))
  return {
    ...children,
    ids,
    count: children.count === null ? null : ids.length,
    tokens: missing ? null : children.tokens,
    costUsd: missing ? null : children.costUsd,
    status: missing ? "unknown" : children.status,
  }
}

export function evaluateBudget(resources, usage) {
  const blockers = []
  const overruns = []
  const check = (name, value, ceiling, lowerBound = value, allowEqual = false) => {
    const observed = Math.max(Number.isFinite(value) ? value : 0, Number.isFinite(lowerBound) ? lowerBound : 0)
    if (observed > ceiling) overruns.push(name)
    if (allowEqual ? observed > ceiling : observed >= ceiling) blockers.push(`${name}-budget-exhausted`)
    else if (!Number.isFinite(value) || value < 0) blockers.push(`${name}-usage-unknown`)
  }
  check("primary-step", usage.nativeSteps, resources.maxNativeSteps, usage.primaryObservedSteps)
  check("active-time", usage.elapsedSeconds, resources.maxMinutes * 60)
  if (usage.activeTimeUncertain) blockers.push("active-time-interval-unknown")
  check("child-session", usage.children, resources.maxSubagents, usage.childSessionIds?.length, true)
  check("token", usage.tokens, resources.maxTokens, usage.observedTokensLowerBound + (usage.observedChildTokensLowerBound ?? 0))
  if (resources.maxEstimatedCostUsd != null)
    check("estimated-cost", usage.estimatedCostUsd, resources.maxEstimatedCostUsd, usage.observedCostUsdLowerBound + (usage.observedChildCostUsdLowerBound ?? 0))
  return {
    budgetStatus: blockers.some((reason) => reason.endsWith("exhausted")) ? "exhausted" : blockers.length ? "uncertain" : "within-limits",
    blockers,
    overruns,
  }
}

export function concludeExecution(record, assignment, run, outcome, evidenceStatus) {
  const budget = evaluateBudget(assignment.resources, record.usage)
  const complete = evidenceStatus === "current" && outcome?.status === "completed"
  record.engineering = {
    result: complete ? "complete" : record.usage.primaryObservedSteps > 0 ? "partial" : "not-established",
    evidenceStatus,
    acceptanceCriteriaEvidence: outcome?.acceptanceCriteriaEvidence ?? [],
  }
  let verificationStatus = "incomplete"
  if (evidenceStatus === "invalid") verificationStatus = "invalid-evidence"
  else if (complete) verificationStatus = outcome.verification.physicalValidation === "pending" ? "physical-pending" : "agent-reported-verified"
  record.verification = {
    status: verificationStatus,
    independentQA: "not-established",
  }
  record.accounting = {
    measurementStatus: record.usage.accountingStatus,
    childSteps: record.usage.childNativeSteps === null ? "unknown" : "observed",
    ...budget,
  }
  record.authorization = { status: outcome?.authorizationFindings.length ? "violation" : "preflight-validated", findings: outcome?.authorizationFindings ?? [] }
  record.execution = {
    ...record.execution,
    phase: "concluded", // Invocation accounting, not child/process quiescence proof.
    finishedAt: new Date().toISOString(),
    nativeStopReason: run.stopReason,
    agentOutcome: outcome?.status ?? null,
    exitCode: run.exitCode,
    signal: run.signal,
    resumeEligible: !complete && outcome?.status !== "no-independent-work" && evidenceStatus !== "invalid" &&
      record.authorization.status !== "violation" && budget.blockers.length === 0 && run.exitCode === 0 && record.execution.lifecycle?.status === "quiescent",
    automaticAcceptanceEligible: false,
  }
  if (record.pushAuthority && (evidenceStatus === "invalid" || record.authorization.status === "violation"))
    record.publicationAvailability = "blocked"
  return executionSummary(record)
}

export function executionSummary(record) {
  if (record.execution.phase === "running") return { status: "running", stopReason: null }
  if (record.execution.bindingFailure) return { status: "error", stopReason: record.execution.bindingFailure }
  if (record.execution.lifecycle?.status === "RECOVERY") return { status: "blocked", stopReason: "RECOVERY: owned execution lifecycle not established; preserve worktree ownership" }
  if (record.authorization.status === "violation") return { status: "error", stopReason: "authorization-violation; preserve engineering result" }
  if (record.engineering.evidenceStatus === "invalid")
    return { status: "error", stopReason: "assignment-outcome-invalid; preserve work and reports" }
  if (record.verification.status === "physical-pending") return { status: "verification-pending", stopReason: "physical-validation-pending" }
  if (record.engineering.result === "complete") return { status: "completed", stopReason: "completion" }
  const reason = record.execution.nativeStopReason
  if (reason === "interrupted") return { status: "interrupted", stopReason: reason }
  if (reason !== "completed") return { status: ["native-step-limit", "resource-limit"].includes(reason) ? "blocked" : "failed", stopReason: reason }
  if (record.accounting.blockers.length) return { status: "blocked", stopReason: record.accounting.blockers.join(", ") }
  if (record.execution.agentOutcome === "no-independent-work") return { status: "blocked", stopReason: record.execution.agentOutcome }
  return { status: "checkpointed", stopReason: record.execution.agentOutcome ?? (record.usage.lastRunPrimarySteps >= 512 ? "native-input-step-cap-reached" : "run-finished-checkpointed") }
}
