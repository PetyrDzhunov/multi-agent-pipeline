import { Annotation, Command, END, isNodeTimeoutError, NodeError, Send, START, StateGraph, type LangGraphRunnableConfig } from '@langchain/langgraph'
import { FatalError, REVIEWERS, REVIEWER_INFO, type AgentEvent, type AgentId, type Agents, type Finding, type JudgedFinding, type Plan, type Report, type ReviewerId, type Task, type Verdict } from './types.ts'

export type Options = {
  agents: Agents
  /** Off removes the retries, time limits, fallbacks and quote checks, to show what they are for. */
  safetyNet: boolean
  onEvent?: (event: AgentEvent) => void
  /** Longest a single attempt may take, in ms. */
  timeout?: number
  /** Wait before the first retry, in ms. It doubles each time. */
  retryDelay?: number
}

export const MAX_ATTEMPTS = 3
/** How many times the judge may send work back. */
export const MAX_REDOS = 1

const State = Annotation.Root({
  text: Annotation<string>,
  plan: Annotation<Plan>,
  // Reviewers finish in any order and write at the same time, so their reports are merged by name.
  reports: Annotation<Partial<Record<ReviewerId, Report>>>({ reducer: (a, b) => ({ ...a, ...b }), default: () => ({}) }),
  redo: Annotation<Task[]>({ reducer: (_, b) => b, default: () => [] }),
  round: Annotation<number>({ reducer: (_, b) => b, default: () => 0 }),
  verdict: Annotation<Verdict>,
})
type State = typeof State.State

const flat = (s: string) => s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase()
/** A finding only counts if the words it complains about are really in the text. */
export const isQuoted = (text: string, finding: Finding) => flat(finding.quote) !== '' && flat(text).includes(flat(finding.quote))

const messageOf = (e: unknown) => {
  const error = e instanceof NodeError ? e.error : e
  if (isNodeTimeoutError(error)) return 'No answer in time'
  return error instanceof Error ? error.message : String(error)
}
/** Agents can return anything, whatever their types promise. This keeps the damage inside the attempt that caused it. */
const isReport = (findings: unknown): findings is Finding[] => Array.isArray(findings) && findings.every((f) =>
  f && [f.quote, f.problem, f.fix].every((s) => typeof s === 'string') && (f.severity === 'high' || f.severity === 'low'))

/** Settles as soon as the signal says stop, even if the agent ignores it. */
const untilStopped = <T>(work: Promise<T>, signal: AbortSignal) => new Promise<T>((resolve, reject) => {
  const stop = () => reject(signal.reason ?? new Error('Stopped'))
  if (signal.aborted) stop()
  signal.addEventListener('abort', stop, { once: true })
  work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
})
const plural = (n: number, thing: string) => `${n} ${thing}${n === 1 ? '' : 's'}`

/** One Send per assignment: LangGraph runs them all at the same time and waits for the last one. */
const sendAll = (plan: Plan, text: string) => plan.assignments.map((a) => new Send('review', { ...a, text, round: 0 }))

export function buildGraph({ agents, safetyNet, onEvent = () => {}, timeout = 2000, retryDelay = 600 }: Options) {
  const t0 = performance.now()
  type Detail = AgentEvent extends infer E ? E extends AgentEvent ? Omit<E, 'agent' | 'round' | 'attempt' | 'at'> : never : never
  const emit = (agent: AgentId, round: number, attempt: number, detail: Detail) =>
    onEvent({ agent, round, attempt, at: performance.now() - t0, ...detail } as AgentEvent)

  /** Runs one attempt of an agent and reports how it went. */
  const attemptOf = async <T>(agent: AgentId, round: number, config: LangGraphRunnableConfig, work: (signal: AbortSignal) => Promise<T>, summarise: (result: T) => { note: string; plan?: Plan }): Promise<T> => {
    const attempt = config.executionInfo?.nodeAttempt ?? 1
    // LangGraph aborts this signal when the time limit passes or the visitor presses Stop.
    const signal = config.signal ?? new AbortController().signal
    const startedAt = performance.now()
    emit(agent, round, attempt, { type: 'started' })
    try {
      const result = await untilStopped(work(signal), signal)
      emit(agent, round, attempt, { type: 'finished', ...summarise(result) })
      return result
    } catch (e) {
      // The signal gives the same reason for a time limit and for a run that ended, so the clock has to tell them apart.
      const timedOut = safetyNet && performance.now() - startedAt >= timeout - 5
      emit(agent, round, attempt, signal.aborted && !timedOut ? { type: 'cancelled' } : { type: 'failed', error: signal.aborted ? 'No answer in time' : messageOf(e) })
      throw e
    }
  }

  /** Called once every attempt has failed. Problems that affect every agent still stop the run. */
  const giveUp = (agent: AgentId, round: number, error: NodeError, note: string) => {
    // A new error, because LangGraph treats the original one as handled and would carry on.
    if (error.error instanceof FatalError) throw new FatalError(error.error.message)
    emit(agent, round, MAX_ATTEMPTS, { type: 'gave-up', error: messageOf(error), note })
  }

  const policy = safetyNet
    ? { timeout, retryPolicy: { maxAttempts: MAX_ATTEMPTS, initialInterval: retryDelay, backoffFactor: 2, jitter: false, logWarning: false, retryOn: (e: unknown) => !(e instanceof FatalError) } }
    : {}

  const planner = async (state: State, config: LangGraphRunnableConfig) => {
    const plan = await attemptOf('planner', 0, config, async (signal) => {
      const plan = await agents.plan(state.text, signal)
      if (!Array.isArray(plan?.assignments) || !Array.isArray(plan.skipped)) throw new Error('Returned a plan that can’t be used')
      const chosen = plan.assignments.map((a) => a.reviewer)
      const unknown = chosen.find((id) => !REVIEWERS.includes(id))
      if (unknown) throw new Error(`Planned a reviewer that doesn’t exist: “${unknown}”`)
      if (!chosen.length || new Set(chosen).size !== chosen.length) throw new Error('Returned a plan that can’t be used')
      return { ...plan, isDefault: false }
    }, (plan) => ({ note: `Chose ${plural(plan.assignments.length, 'reviewer')}`, plan }))
    return { plan }
  }
  // An error handler doesn't inherit the edges of the node it stands in for, so each one names the next step.
  const plannerFailed = (state: State, error: NodeError) => {
    giveUp('planner', 0, error, 'Using the standard plan: every reviewer')
    const assignments = REVIEWERS.map((reviewer) => ({ reviewer, focus: `Look for ${REVIEWER_INFO[reviewer].looksFor}.` }))
    const plan: Plan = { assignments, skipped: [], isDefault: true }
    return new Command({ update: { plan }, goto: sendAll(plan, state.text) })
  }

  const review = async (task: Task, config: LangGraphRunnableConfig) => {
    const findings = await attemptOf(task.reviewer, task.round, config, async (signal) => {
      const findings = await agents.review(task, signal)
      if (!isReport(findings)) throw new Error('Returned a report that can’t be read')
      return findings
    }, (f) => ({ note: f.length ? `Found ${plural(f.length, 'problem')}` : 'Found nothing to fix' }))
    return { reports: { [task.reviewer]: { reviewer: task.reviewer, status: 'ok', findings } satisfies Report } }
  }
  const reviewFailed = (task: Task, error: NodeError) => {
    if (task.round > 0) {
      // The first report stays, and the judge throws out only the part that was invented.
      giveUp(task.reviewer, task.round, error, 'Keeping what holds up from its first report')
      return new Command({ goto: 'judge' })
    }
    giveUp(task.reviewer, task.round, error, 'Left out, and the verdict will say so')
    const report: Report = { reviewer: task.reviewer, status: 'failed', error: messageOf(error) }
    return new Command({ update: { reports: { [task.reviewer]: report } }, goto: 'judge' })
  }

  /** Sorts the reports into findings that hold up, reviewers that invented something, and reviewers that never answered. */
  const sift = (state: State) => {
    const findings: JudgedFinding[] = []
    const invented: { assignment: Plan['assignments'][number]; quotes: string[] }[] = []
    const unchecked: ReviewerId[] = []
    for (const assignment of state.plan.assignments) {
      const { reviewer } = assignment
      const report = state.reports[reviewer]
      if (report?.status !== 'ok') { unchecked.push(reviewer); continue }
      const bad = safetyNet ? report.findings.filter((f) => !isQuoted(state.text, f)) : []
      if (bad.length) invented.push({ assignment, quotes: bad.map((f) => f.quote) })
      findings.push(...report.findings.filter((f) => !bad.includes(f)).map((f) => ({ ...f, reviewer })))
    }
    return { findings, invented, unchecked }
  }

  const judge = async (state: State, config: LangGraphRunnableConfig) => {
    const { findings, invented, unchecked } = sift(state)
    let redo: Task[] = []
    const ruling = await attemptOf('judge', state.round, config, async (signal) => {
      if (invented.length && state.round < MAX_REDOS) {
        redo = invented.map(({ assignment, quotes }) => ({
          ...assignment, text: state.text, round: state.round + 1,
          feedback: `These quotes are not in the text: ${quotes.map((q) => `“${q}”`).join(', ')}. Quote the text exactly.`,
        }))
        return null
      }
      const ruling = await agents.judge(state.text, findings, unchecked, signal)
      if (!Array.isArray(ruling?.keep) || typeof ruling.summary !== 'string') throw new Error('Returned a ruling that can’t be read')
      if (ruling.keep.some((i) => !findings[i])) throw new Error('Ruled on a finding that doesn’t exist')
      return { summary: ruling.summary, keep: [...new Set(ruling.keep)] }
    }, (r) => ({ note: r ? `Kept ${r.keep.length} of ${plural(findings.length, 'finding')}` : `Sent ${plural(redo.length, 'report')} back` }))

    if (!ruling) {
      for (const task of redo) emit(task.reviewer, task.round, 1, { type: 'sent-back', note: 'Quoted words that aren’t in the text' })
      return { redo, round: state.round + 1 }
    }
    const kept = ruling.keep.map((i) => findings[i]).sort((a, b) => Number(b.severity === 'high') - Number(a.severity === 'high'))
    const dropped = invented.reduce((n, i) => n + i.quotes.length, 0)
    // Decided in code, not by the model: a text is never "ready" if part of the check is missing.
    const partial = unchecked.length > 0 || dropped > 0
    const decision = kept.length ? 'needs work' : partial ? 'undecided' : 'ready'
    return { redo: [], verdict: { status: partial ? 'partial' : 'complete', decision, summary: ruling.summary, findings: kept, unchecked, dropped } satisfies Verdict }
  }
  const judgeFailed = (state: State, error: NodeError) => {
    giveUp('judge', state.round, error, 'Showing the reviewers’ findings without a ruling')
    const { findings, invented, unchecked } = sift(state)
    const summary = findings.length
      ? 'The judge failed, so nobody has weighed these findings against each other. They are listed as the reviewers wrote them.'
      : 'The judge failed, and the reviewers left no findings to show.'
    const verdict: Verdict = { status: 'unjudged', decision: 'undecided', summary, findings, unchecked, dropped: invented.reduce((n, i) => n + i.quotes.length, 0) }
    return new Command({ update: { redo: [], verdict }, goto: END })
  }

  return new StateGraph(State)
    .addNode('planner', planner, { ...policy, ...(safetyNet && { errorHandler: plannerFailed }) })
    .addNode('review', review, { ...policy, input: Annotation.Root({ reviewer: Annotation<ReviewerId>, focus: Annotation<string>, text: Annotation<string>, round: Annotation<number>, feedback: Annotation<string | undefined> }), ...(safetyNet && { errorHandler: reviewFailed }) })
    .addNode('judge', judge, { ...policy, ...(safetyNet && { errorHandler: judgeFailed }) })
    .addEdge(START, 'planner')
    .addConditionalEdges('planner', (s) => sendAll(s.plan, s.text), ['review'])
    .addEdge('review', 'judge')
    .addConditionalEdges('judge', (s) => (s.redo.length ? s.redo.map((task) => new Send('review', task)) : END), ['review', END])
    .compile()
}

export type RunResult = { plan: Plan; verdict: Verdict; reports: Partial<Record<ReviewerId, Report>> }

export async function runPipeline(text: string, options: Options, signal?: AbortSignal): Promise<RunResult> {
  try {
    const { plan, verdict, reports } = await buildGraph(options).invoke({ text }, { signal })
    return { plan, verdict, reports }
  } catch (e) {
    // Reviewers run together, so they can fail together. One message is enough.
    throw e instanceof AggregateError ? e.errors[0] : e
  }
}
