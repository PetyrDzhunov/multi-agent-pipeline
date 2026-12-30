import { agentName, REVIEWERS, REVIEWER_INFO, type AgentEvent, type AgentId, type Plan } from '../pipeline/types.ts'
import { laneOf, type Bar } from './lanes.ts'

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
const OUTCOME = { running: 'working', ok: 'finished', failed: 'failed', 'sent-back': 'sent back by the judge', stopped: 'stopped' }

function labelOf(bar: Bar, only: boolean) {
  if (bar.outcome === 'sent-back') return 'Sent back'
  if (bar.outcome === 'failed') return `✕ Try ${bar.attempt}`
  if (bar.attempt > 1) return `Try ${bar.attempt}`
  return only || bar.to === null ? '' : 'Again'
}

export function Timeline({ events, now, over, broken, plan }: { events: AgentEvent[]; now: number; over: boolean; broken: AgentId | null; plan?: Plan }) {
  const span = Math.max(5000, now * 1.02)
  const step = span > 60_000 ? 20_000 : span > 24_000 ? 5000 : span > 12_000 ? 2000 : 1000
  const ticks = Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => i * step)

  const row = (agent: AgentId, job: string) => {
    const lane = laneOf(agent, events, over ? now : null)
    const skipped = plan?.skipped.find((s) => s.reviewer === agent)
    return (
      <li key={agent} className={`lane ${lane.state}`}>
        <div className="who"><b>{agentName(agent)}</b>{broken === agent && <em>broken by you</em>}<span>{job}</span></div>
        <div className="track">
          {lane.bars.map((bar, i) => {
            const to = bar.to ?? now
            return (
              <i key={i} className={`bar ${bar.outcome}`} style={{ left: `${(bar.from / span) * 100}%`, width: `${(Math.max(to - bar.from, 0) / span) * 100}%` }}
                title={`${agentName(agent)}, try ${bar.attempt}: ${OUTCOME[bar.outcome]}, ${seconds(to - bar.from)}`}>{labelOf(bar, i === 0 || lane.bars.length === 1)}</i>
            )
          })}
        </div>
        <p className="note">{lane.note || (skipped && `Not needed. ${skipped.reason}`) || (over ? 'Not reached' : 'Waiting')}</p>
      </li>
    )
  }

  return (
    <figure className="timeline" aria-label="Timeline of the run">
      <ol className="lanes">{row('planner', 'chooses the reviewers')}</ol>
      <p className="stage">At the same time</p>
      <ol className="lanes parallel">{REVIEWERS.map((r) => row(r, REVIEWER_INFO[r].looksFor))}</ol>
      <p className="stage">When all have answered</p>
      <ol className="lanes">{row('judge', 'checks the reports and decides')}</ol>
      <div className="axis" aria-hidden="true"><div>{ticks.map((t) => <span key={t} style={{ left: `${(t / span) * 100}%` }}>{t / 1000} s</span>)}</div></div>
    </figure>
  )
}
