import { nap } from './nap.ts'
import type { AgentId, Agents, Finding, ReviewerId } from './types.ts'

export type FaultKind = 'crash-once' | 'crash' | 'hang' | 'bad-output'
export type Fault = { agent: AgentId; kind: FaultKind }

const INVENTED: Finding = {
  quote: 'Trusted by nine out of ten experts worldwide', problem: 'This claim has no source.',
  fix: 'Link to the study.', severity: 'high',
}

const hang = (signal: AbortSignal) => new Promise<never>((_, reject) => {
  const stop = () => reject(signal.reason ?? new Error('Stopped'))
  if (signal.aborted) stop()
  else signal.addEventListener('abort', stop, { once: true })
})

/**
 * Wraps the agents so that one of them misbehaves. The graph is not told, so it has to cope for real.
 * `crashAfter` is how long a crashing agent works before it fails, in ms.
 */
export function withFault(agents: Agents, fault: Fault | null, crashAfter = 0): Agents {
  if (!fault) return agents
  let calls = 0

  const breakable = async <T>(agent: AgentId, signal: AbortSignal, work: () => Promise<T>, spoil: (good: T) => T): Promise<T> => {
    if (agent !== fault.agent) return work()
    calls += 1
    if (fault.kind === 'hang') return hang(signal)
    if (fault.kind === 'crash' || (fault.kind === 'crash-once' && calls === 1)) {
      await nap(crashAfter, signal)
      throw new Error('Service unavailable (503)')
    }
    const result = await work()
    return fault.kind === 'bad-output' ? spoil(result) : result
  }

  return {
    plan: (text, signal) => breakable('planner', signal, () => agents.plan(text, signal),
      (plan) => ({ ...plan, assignments: [{ reviewer: 'astrology' as ReviewerId, focus: 'the stars' }] })),
    // A reviewer that is told what was wrong corrects itself, so only its first answer is spoiled.
    review: (task, signal) => breakable(task.reviewer, signal, () => agents.review(task, signal),
      (findings) => (task.feedback ? findings : [INVENTED, ...findings])),
    judge: (text, findings, unchecked, signal) => breakable('judge', signal, () => agents.judge(text, findings, unchecked, signal),
      (ruling) => ({ ...ruling, keep: [999] })),
  }
}
