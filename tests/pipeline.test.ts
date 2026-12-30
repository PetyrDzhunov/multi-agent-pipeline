import { describe, expect, it } from 'vitest'
import { withFault, type Fault } from '../src/pipeline/faults.ts'
import { isQuoted, MAX_ATTEMPTS, runPipeline } from '../src/pipeline/graph.ts'
import { ruleAgents } from '../src/pipeline/rules.ts'
import { FatalError, REVIEWERS, type AgentEvent, type Agents } from '../src/pipeline/types.ts'
import { SAMPLES } from '../src/samples.ts'

const [launch, notice, clean] = SAMPLES.map((s) => s.text)

async function run(text: string, fault: Fault | null = null, { safetyNet = true, agents = ruleAgents() }: { safetyNet?: boolean; agents?: Agents } = {}) {
  const events: AgentEvent[] = []
  const result = await runPipeline(text, { agents: withFault(agents, fault), safetyNet, onEvent: (e) => events.push(e), timeout: 60, retryDelay: 5 })
  const of = (agent: string, type: string) => events.filter((e) => e.agent === agent && e.type === type)
  return { ...result, events, of }
}

describe('when everything works', () => {
  it('plans, reviews and judges', async () => {
    const { plan, verdict } = await run(launch)
    expect(plan.assignments.map((a) => a.reviewer)).toEqual([...REVIEWERS])
    expect(verdict).toMatchObject({ status: 'complete', decision: 'needs work', unchecked: [], dropped: 0 })
    expect(new Set(verdict.findings.map((f) => f.reviewer)).size).toBe(5)
    expect(verdict.findings.every((f) => isQuoted(launch, f))).toBe(true)
  })

  it('only calls the reviewers a text needs', async () => {
    const { plan, verdict } = await run(clean)
    expect(plan.skipped.map((s) => s.reviewer)).toEqual(['evidence', 'consistency'])
    expect(verdict).toMatchObject({ status: 'complete', decision: 'ready', findings: [] })
  })

  it('runs the reviewers at the same time', async () => {
    let running = 0, peak = 0
    const rules = ruleAgents()
    const { verdict } = await run(launch, null, { agents: { ...rules, review: async (task, signal) => {
      peak = Math.max(peak, ++running)
      await new Promise((r) => setTimeout(r, 20))
      running--
      return rules.review(task, signal)
    } } })
    expect(verdict.status).toBe('complete')
    expect(peak).toBe(5)
  })
})

describe('when a reviewer fails', () => {
  it('retries one crash and delivers a complete verdict', async () => {
    const { verdict, of } = await run(launch, { agent: 'evidence', kind: 'crash-once' })
    expect(of('evidence', 'started').map((e) => e.attempt)).toEqual([1, 2])
    expect(verdict.status).toBe('complete')
  })

  it.each(['crash', 'hang'] as const)('gives up after three attempts (%s), keeps the others, and says what is missing', async (kind) => {
    const { verdict, reports, of } = await run(launch, { agent: 'evidence', kind })
    expect(of('evidence', 'failed')).toHaveLength(MAX_ATTEMPTS)
    expect(of('evidence', 'gave-up')).toHaveLength(1)
    expect(of('tone', 'started')).toHaveLength(1)
    expect(reports.evidence?.status).toBe('failed')
    expect(verdict).toMatchObject({ status: 'partial', unchecked: ['evidence'] })
    expect(verdict.findings.length).toBeGreaterThan(3)
  })

  it('never calls a text ready when a check is missing', async () => {
    const { verdict } = await run(clean, { agent: 'tone', kind: 'crash' })
    expect(verdict).toMatchObject({ status: 'partial', decision: 'undecided', findings: [] })
  })

  it('sends invented quotes back once and accepts the corrected report', async () => {
    const { verdict, of } = await run(launch, { agent: 'evidence', kind: 'bad-output' })
    expect(of('evidence', 'sent-back')).toHaveLength(1)
    expect(of('evidence', 'started').map((e) => e.round)).toEqual([0, 1])
    expect(of('tone', 'started')).toHaveLength(1)
    expect(verdict).toMatchObject({ status: 'complete', dropped: 0 })
  })

  it('drops invented quotes if the reviewer keeps making them up', async () => {
    const rules = ruleAgents()
    const stubborn: Agents = { ...rules, review: async (task, signal) => task.reviewer === 'tone'
      ? [{ quote: 'not in there', problem: 'x', fix: 'x', severity: 'high' }] : rules.review(task, signal) }
    const { verdict, of } = await run(clean, null, { agents: stubborn })
    expect(of('tone', 'started')).toHaveLength(2)
    expect(verdict).toMatchObject({ status: 'partial', decision: 'undecided', findings: [], dropped: 1 })
  })
})

describe('when every reviewer fails', () => {
  it('still reaches a verdict, and doesn’t pretend the text was checked', async () => {
    const agents = { ...ruleAgents(), review: async () => { throw new Error('down') } }
    const { verdict } = await run(launch, null, { agents })
    expect(verdict).toMatchObject({ status: 'partial', decision: 'undecided', findings: [], unchecked: [...REVIEWERS] })
  })
})

describe('when the visitor presses Stop', () => {
  it('ends the run instead of treating it as a failed agent', async () => {
    const stop = new AbortController()
    const events: AgentEvent[] = []
    const agents = withFault(ruleAgents(), { agent: 'tone', kind: 'hang' })
    setTimeout(() => stop.abort(), 50)
    await expect(runPipeline(launch, { agents, safetyNet: true, timeout: 5000, onEvent: (e) => events.push(e) }, stop.signal)).rejects.toThrow()
    await new Promise((r) => setTimeout(r, 50))
    expect(events.some((e) => e.type === 'gave-up')).toBe(false)
  })
})

describe('when the planner or the judge fails', () => {
  it.each(['crash', 'hang', 'bad-output'] as const)('falls back to the standard plan (%s)', async (kind) => {
    const { plan, verdict } = await run(clean, { agent: 'planner', kind })
    expect(plan).toMatchObject({ isDefault: true })
    expect(plan.assignments).toHaveLength(5)
    expect(verdict.decision).toBe('ready')
  })

  it.each(['crash', 'hang', 'bad-output'] as const)('shows the findings without a ruling (%s)', async (kind) => {
    const { verdict } = await run(launch, { agent: 'judge', kind })
    expect(verdict).toMatchObject({ status: 'unjudged', decision: 'undecided' })
    expect(verdict.findings.length).toBeGreaterThan(5)
  })
})

describe('without the safety net', () => {
  it('one crash ends the whole run', async () => {
    await expect(run(launch, { agent: 'evidence', kind: 'crash-once' }, { safetyNet: false })).rejects.toThrow('503')
  })

  it('an invented quote reaches the verdict', async () => {
    const { verdict } = await run(launch, { agent: 'evidence', kind: 'bad-output' }, { safetyNet: false })
    expect(verdict.status).toBe('complete')
    expect(verdict.findings.filter((f) => !isQuoted(launch, f))).toHaveLength(1)
  })

  it('a hanging agent blocks the run until someone stops it', async () => {
    const stop = new AbortController()
    const agents = withFault(ruleAgents(), { agent: 'tone', kind: 'hang' })
    setTimeout(() => stop.abort(), 150)
    await expect(runPipeline(launch, { agents, safetyNet: false, timeout: 20 }, stop.signal)).rejects.toThrow()
  })
})

describe('errors that affect every agent', () => {
  it.each(['plan', 'review', 'judge'] as const)('stop the run without retrying (%s)', async (role) => {
    let calls = 0
    const agents = { ...ruleAgents(), [role]: async () => { calls++; throw new FatalError('That key was not accepted.') } }
    await expect(run(launch, null, { agents })).rejects.toThrow('key was not accepted')
    expect(calls).toBe(role === 'review' ? 5 : 1)
  })
})

describe('the rules', () => {
  const review = (reviewer: (typeof REVIEWERS)[number], text: string) => ruleAgents().review({ reviewer, text, focus: '', round: 0 }, new AbortController().signal)

  it('accepts a claim that names its source', async () => {
    expect(await review('evidence', 'It is 40% faster, measured on 200 invoices.')).toEqual([])
    expect(await review('evidence', 'It is 40% faster.')).toHaveLength(1)
  })

  it('checks weekdays against the calendar', async () => {
    expect(await review('consistency', 'See you on Tuesday, 8 December 2026.')).toEqual([])
    expect((await review('consistency', 'See you on Monday, 8 December 2026.'))[0].problem).toContain('Tuesday')
  })

  it('keeps decimals and web addresses in one sentence', async () => {
    expect(await review('evidence', 'It is 2.5x faster. See https://example.com/a.b for more.')).toMatchObject([{ quote: 'It is 2.5x faster.' }])
  })

  it('finds little to say about an honest notice', async () => {
    expect((await run(notice)).verdict.findings).toMatchObject([{ reviewer: 'evidence', severity: 'low' }])
  })
})
