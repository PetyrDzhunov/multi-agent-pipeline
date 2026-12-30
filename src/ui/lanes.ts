import type { AgentEvent, AgentId } from '../pipeline/types.ts'

export type Bar = { round: number; attempt: number; from: number; to: number | null; outcome: 'running' | 'ok' | 'failed' | 'sent-back' | 'stopped' }
export type Lane = { bars: Bar[]; note: string; state: 'idle' | 'running' | 'ok' | 'failed' }

/** Turns the events of one agent into the bars and the status line of its row. `endedAt` is set once the run is over. */
export function laneOf(agent: AgentId, events: AgentEvent[], endedAt: number | null): Lane {
  const lane: Lane = { bars: [], note: '', state: 'idle' }
  for (const e of events) {
    if (e.agent !== agent) continue
    const last = lane.bars.at(-1)
    if (e.type === 'started') {
      lane.bars.push({ round: e.round, attempt: e.attempt, from: e.at, to: null, outcome: 'running' })
      lane.state = 'running'
      lane.note = e.attempt > 1 ? `Trying again (${e.attempt} of 3)` : e.round ? (agent === 'judge' ? 'Judging again' : 'Correcting its report') : 'Working'
    } else if (e.type === 'gave-up') {
      lane.state = 'failed'
      lane.note = `Gave up after ${e.attempt} tries: ${e.error}. ${e.note}.`
    } else if (last) {
      if (e.type === 'cancelled') { last.to = e.at; last.outcome = 'stopped'; lane.state = 'idle'; lane.note = 'Cancelled when the run ended' }
      else if (e.type === 'sent-back') { last.outcome = 'sent-back'; lane.note = `Sent back. ${e.note}.` }
      else {
        last.to = e.at
        last.outcome = e.type === 'finished' ? 'ok' : 'failed'
        lane.state = e.type === 'finished' ? 'ok' : 'failed'
        const recovered = e.type === 'finished' && last.attempt > 1 ? ` on try ${last.attempt}` : ''
        lane.note = e.type === 'finished' ? `${e.note}${recovered}` : `Failed: ${e.error}`
      }
    }
  }
  const last = lane.bars.at(-1)
  if (last?.outcome === 'running' && endedAt !== null) {
    last.outcome = 'stopped'; last.to = endedAt
    lane.state = 'idle'; lane.note = 'Cancelled when the run ended'
  }
  return lane
}
