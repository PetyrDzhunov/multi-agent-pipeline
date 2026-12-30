import { describe, expect, it } from 'vitest'
import { withFault, type Fault } from '../src/pipeline/faults.ts'
import { isQuoted, MAX_ATTEMPTS, runPipeline } from '../src/pipeline/graph.ts'
import { ruleAgents, sentencesOf } from '../src/pipeline/rules.ts'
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
    expect(of('evidence', 'gave-up')).toMatchObject([{ error: kind === 'hang' ? 'No answer in time' : 'Service unavailable (503)' }])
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

describe('when the corrected report never comes', () => {
  it('keeps the part of the first report that holds up', async () => {
    const rules = ruleAgents()
    const agents: Agents = { ...rules, review: async (task, signal) => {
      if (task.reviewer !== 'tone') return rules.review(task, signal)
      if (task.round) throw new Error('down')
      return [{ quote: 'not in there', problem: 'x', fix: 'x', severity: 'high' }, ...await rules.review(task, signal)]
    } }
    const { verdict, of } = await run(launch, null, { agents })
    expect(of('tone', 'gave-up')).toHaveLength(1)
    expect(verdict).toMatchObject({ status: 'partial', unchecked: [], dropped: 1 })
    expect(verdict.findings.filter((f) => f.reviewer === 'tone')).toHaveLength(3)
  })
})

describe('when an agent returns something unreadable', () => {
  it.each([['plan', null], ['review', [{}]], ['review', 'text'], ['judge', { keep: 'all' }]] as const)('treats it as a failed attempt (%s: %j)', async (role, junk) => {
    const { verdict, events } = await run(launch, null, { agents: { ...ruleAgents(), [role]: async () => junk } })
    expect(events.filter((e) => e.type === 'failed').length).toBeGreaterThanOrEqual(MAX_ATTEMPTS)
    expect(verdict).toBeDefined()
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
    expect(events.some((e) => e.type === 'gave-up' || e.type === 'failed')).toBe(false)
    expect(events.filter((e) => e.type === 'cancelled').map((e) => e.agent)).toEqual(['tone'])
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
  it('one crash ends the whole run and cancels the healthy agents', async () => {
    const events: AgentEvent[] = []
    const agents = withFault(ruleAgents(0.1), { agent: 'evidence', kind: 'crash-once' })
    await expect(runPipeline(launch, { agents, safetyNet: false, onEvent: (e) => events.push(e) })).rejects.toThrow('503')
    expect(events.filter((e) => e.type === 'failed').map((e) => e.agent)).toEqual(['evidence'])
    expect(events.filter((e) => e.type === 'cancelled')).toHaveLength(4)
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

  it.each([
    ['tone', 'We store it as JSON, and NASA and GDPR rules apply.'],
    ['evidence', 'Take it 2 times a day. The photo is 1920 x 1080.'],
    ['structure', 'The invoice is attached. Please pay by Friday.'],
    ['structure', 'The form is attached. You must sign it by Friday.\n\nBest regards,\nSam Lee\nOffice Manager'],
    ['structure', 'The shop is closed on Friday. Don’t hesitate to call.'],
    ['evidence', 'The form is attached.\n\nBest regards,\nSam'],
    ['tone', 'It has an HTTP REST API. Marked CONFIDENTIAL. See the IT HR FAQ PDF.'],
    ['structure', 'The course starts in June.\n\nThanks!\n\nPlease sign the form by Friday.'],
    ['clarity', ['Monday', 'Tuesday', 'Wednesday'].map((d) => `${d}: the reading room is open from nine until five`).join('\n')],
    ['clarity', '09:00 to 10:00 registration and coffee in the main hall\n10:00 to 11:00 a talk about the new building and its garden\n11:00 to 12:30 workshops in the rooms on the second floor'],
    ['clarity', `Bring these:\n${'a red pen\na blue pen\n'.repeat(6)}`],
    ['consistency', 'Open iPhone settings. The iPhone restarts on Monday, January 18, 2027.'],
  ] as const)('%s leaves a fine text alone: %s', async (reviewer, text) => {
    expect(await review(reviewer, text)).toEqual([])
  })

  it.each([
    ['structure', 'The library has new hours. The doors open at eight.'],
    ['consistency', 'Buy an iPhone. The Iphone is new.'],
    ['consistency', 'See you on Tuesday, January 18, 2027.'],
    ['consistency', 'See you on Wednesday, 31 February 2027.'],
    ['tone', 'BUY IT NOW before it ends.'],
  ] as const)('%s catches: %s', async (reviewer, text) => {
    expect(await review(reviewer, text)).toHaveLength(1)
  })

  it('splits sentences where a reader would', () => {
    expect(sentencesOf('Ask Dr. Lee, e.g. by email.\nShe said “yes.” We left at 9 a.m. and drove home through the whole city\nto see her.')).toEqual(['Ask Dr. Lee, e.g. by email.', 'She said “yes.”', 'We left at 9 a.m. and drove home through the whole city\nto see her.'])
  })

  it('stays fast on odd texts of the longest allowed size', async () => {
    const fill = (s: string) => s.repeat(4000).slice(0, 3980)
    for (const filler of [' ', '\n', 'a', 'A ', '1', '.', '!', 'to ', 'thanks\n', '- ', '“']) {
      const start = performance.now()
      for (const r of REVIEWERS) await review(r, `The offer.\nthanks${fill(filler)}x`).catch(() => {})
      expect(performance.now() - start, JSON.stringify(filler)).toBeLessThan(500)
    }
  })

  it('reports two different problems in the same sentence', async () => {
    const long = `It is 40% faster because ${'very '.repeat(30)}good.`
    expect((await run(long)).verdict.findings.map((f) => f.reviewer)).toEqual(expect.arrayContaining(['clarity', 'evidence']))
  })

  it.each(['', '!!!', 'Това е кратък текст на български език.', '今天天气很好。', 'Das Büro ist am Freitag nicht offen.', 'Unser Büro ist in Berlin und nicht in Bonn.'])('refuses text it can’t read: %j', async (text) => {
    await expect(run(text)).rejects.toThrow('only read English')
    await expect(run(text, { agent: 'planner', kind: 'crash' })).rejects.toThrow('only read English')
  })

  it.each(['Buy now.', 'Dr. Sofia Di Marco joins El Paso clinic Monday. Call reception.', 'Los Angeles office closed Friday. Contact reception.', 'Breakfast costs 9 dollars per person. Pay online.', 'Office closed Monday 5 May, reopening Tuesday 6 May. Parking garage closed too. Contact reception.'])('reads terse English: %s', async (text) => {
    expect((await run(text)).verdict.decision).toBe('ready')
  })

  it('finds little to say about an honest notice', async () => {
    expect((await run(notice)).verdict.findings).toMatchObject([{ reviewer: 'evidence', severity: 'low' }])
  })
})
