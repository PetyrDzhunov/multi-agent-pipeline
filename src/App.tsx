import { useEffect, useRef, useState } from 'react'
import { withFault, type Fault, type FaultKind } from './pipeline/faults.ts'
import { runPipeline, type RunResult } from './pipeline/graph.ts'
import { ruleAgents } from './pipeline/rules.ts'
import { agentName, FatalError, REVIEWERS, type AgentEvent, type AgentId } from './pipeline/types.ts'
import { SAMPLES } from './samples.ts'
import { story } from './ui/story.ts'
import { Timeline } from './ui/Timeline.tsx'
import { VerdictView } from './ui/VerdictView.tsx'

const REPO = 'https://github.com/PetyrDzhunov/multi-agent-pipeline'
const MAX_TEXT = 4000
const AGENTS: AgentId[] = ['planner', ...REVIEWERS, 'judge']
const KINDS: { kind: FaultKind; name: string }[] = [
  { kind: 'crash-once', name: 'Crashes once' },
  { kind: 'crash', name: 'Keeps crashing' },
  { kind: 'hang', name: 'Never answers' },
  { kind: 'bad-output', name: 'Makes things up' },
]

export type Run = {
  status: 'idle' | 'running' | 'done' | 'failed' | 'stopped'
  text: string; fault: Fault | null; safetyNet: boolean
  events: AgentEvent[]; startedAt: number; now: number
  result?: RunResult; error?: string; fatal?: boolean
}
const IDLE: Run = { status: 'idle', text: '', fault: null, safetyNet: true, events: [], startedAt: 0, now: 0 }

export function App() {
  const [text, setText] = useState(SAMPLES[0].text)
  const [agent, setAgent] = useState<AgentId | ''>('evidence')
  const [kind, setKind] = useState<FaultKind>('crash')
  const [safetyNet, setSafetyNet] = useState(true)
  const [key, setKey] = useState('')
  const [run, setRun] = useState<Run>(IDLE)
  const stop = useRef<AbortController>(null)
  const button = useRef<HTMLButtonElement>(null)
  const running = run.status === 'running'
  const plan = run.events.flatMap((e) => (e.type === 'finished' && e.plan) || []).at(-1)

  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setRun((r) => (r.status === 'running' ? { ...r, now: performance.now() - r.startedAt } : r)), 50)
    return () => clearInterval(timer)
  }, [running])
  // Run and Stop replace each other, which would otherwise drop the keyboard focus.
  useEffect(() => { if (run.startedAt && document.activeElement === document.body) button.current?.focus({ preventScroll: true }) }, [running])
  useEffect(() => () => stop.current?.abort(), [])

  async function start() {
    const controller = new AbortController()
    stop.current = controller
    const fault = agent ? { agent, kind } : null
    const startedAt = performance.now()
    setRun({ ...IDLE, status: 'running', text, fault, safetyNet, startedAt })
    const end = (change: Partial<Run>) => setRun((r) => (r.startedAt === startedAt ? { ...r, now: performance.now() - startedAt, ...change } : r))
    try {
      // The Claude SDK is only downloaded by visitors who use it.
      const agents = key.trim() ? (await import('./pipeline/claude.ts')).claudeAgents(key.trim()) : ruleAgents(1)
      const result = await runPipeline(text, {
        agents: withFault(agents, fault, 600), safetyNet, timeout: key.trim() && fault?.kind !== 'hang' ? 60_000 : key.trim() ? 20_000 : 2000,
        // Late answers from agents that outlived a failed run are ignored.
        onEvent: (e) => setRun((r) => (r.startedAt === startedAt && r.status === 'running' ? { ...r, events: [...r.events, { ...e, at: performance.now() - startedAt }] } : r)),
      }, controller.signal)
      end({ status: 'done', result })
    } catch (e) {
      end(controller.signal.aborted ? { status: 'stopped' } : { status: 'failed', error: e instanceof Error ? e.message : String(e), fatal: e instanceof FatalError })
    }
  }

  return (
    <>
      <header>
        <h1>A multi-agent pipeline you can break</h1>
        <p>A planner picks the reviewers your text needs, they work at the same time, and a judge checks what they say. Break any of them and see what the others do.</p>
      </header>
      <main>
        <form className="setup" onSubmit={(e) => { e.preventDefault(); void start() }}>
          <div className="text">
            <label htmlFor="text">Text to review</label>
            <div className="samples">
              {SAMPLES.map((s) => <button type="button" key={s.name} aria-pressed={text === s.text} disabled={running} onClick={() => setText(s.text)}>{s.name}</button>)}
            </div>
            <textarea id="text" rows={9} maxLength={MAX_TEXT} value={text} disabled={running} onChange={(e) => setText(e.target.value)} />
          </div>
          <fieldset disabled={running}>
            <legend>What goes wrong</legend>
            <label htmlFor="agent">Agent to break</label>
            <select id="agent" value={agent} onChange={(e) => setAgent(e.target.value as AgentId | '')}>
              <option value="">None, let it work</option>
              {AGENTS.map((a) => <option key={a} value={a}>{agentName(a)}</option>)}
            </select>
            <div className="kinds" role="radiogroup" aria-label="How it breaks">
              {KINDS.map((k) => (
                <label key={k.kind}><input type="radio" name="kind" checked={kind === k.kind} disabled={!agent} onChange={() => setKind(k.kind)} />{k.name}</label>
              ))}
            </div>
            <label className="net"><input type="checkbox" role="switch" checked={safetyNet} onChange={(e) => setSafetyNet(e.target.checked)} />
              <span>Safety net<small>Retries, time limits, fallbacks and quote checks. Turn it off to see why they’re there.</small></span></label>
          </fieldset>
          <div className="go">
            {/* Keys keep these two separate buttons. Sharing one, a click on Stop would also submit the form. */}
            {running ? <button ref={button} key="stop" type="button" className="run" onClick={() => stop.current?.abort()}>Stop</button>
              : <button ref={button} key="run" className="run" disabled={!text.trim()}>Run the pipeline</button>}
            <details>
              <summary>{key.trim() ? 'Agents: Claude' : 'Agents: built-in rules'}</summary>
              <p>Without a key, the agents are simple rules that really read your text, slowed down so you can follow them. Add a Claude API key and Claude Haiku 5.5 plays the same roles.</p>
              <label htmlFor="key">Claude API key</label>
              <input id="key" type="password" autoComplete="off" value={key} disabled={running} onChange={(e) => setKey(e.target.value)} />
              <p>The key goes from your browser to the Claude API. It’s never stored, and you pay for what you use.</p>
            </details>
          </div>
        </form>

        <p className={`story ${run.status}`} role="status">{story(run)}</p>
        <Timeline events={run.events} now={run.now} over={run.status !== 'running' && run.status !== 'idle'} broken={run.status === 'idle' ? null : run.fault?.agent ?? null} plan={plan} />
        {run.result && <VerdictView result={run.result} text={run.text} />}

        <section className="how">
          <h2>What the pipeline does about each failure</h2>
          <table>
            <thead><tr><th>What fails</th><th>With the safety net</th><th>Without it</th></tr></thead>
            <tbody>
              <tr><th>An agent crashes once</th><td>It gets up to two more tries.</td><td>The whole run ends.</td></tr>
              <tr><th>An agent never answers</th><td>Each try has a time limit, then counts as a crash.</td><td>The run waits forever.</td></tr>
              <tr><th>A reviewer is down</th><td>The others finish. The verdict names the missing check.</td><td>The whole run ends.</td></tr>
              <tr><th>A reviewer makes things up</th><td>Every quote is compared with the text. The report goes back once, then the finding is thrown out.</td><td>The invented finding is in the verdict.</td></tr>
              <tr><th>The planner is down</th><td>A standard plan calls every reviewer.</td><td>The whole run ends.</td></tr>
              <tr><th>The judge is down</th><td>You see the findings, marked as not judged.</td><td>The whole run ends.</td></tr>
            </tbody>
          </table>
          <p>Retries, time limits and fallbacks are LangGraph’s own <code>retryPolicy</code>, <code>timeout</code> and <code>errorHandler</code>. The graph isn’t told which agent you broke. The code is on <a href={REPO}>GitHub</a>, with a <a href={`${REPO}/blob/main/docs/architecture.md`}>short tour of how it works</a>.</p>
        </section>
      </main>
    </>
  )
}
