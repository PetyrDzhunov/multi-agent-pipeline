import type { Run } from '../App.tsx'
import { isQuoted } from '../pipeline/graph.ts'
import { agentName, type AgentId } from '../pipeline/types.ts'

const list = (ids: AgentId[]) => new Intl.ListFormat('en').format(ids.map(agentName))
const agentsWith = ({ events }: Run, type: Run['events'][number]['type']) => [...new Set(events.filter((e) => e.type === type).map((e) => e.agent))]

/** Says in a sentence or two what happened. It goes by the events of the run, not by the fault that was chosen. */
export function story(run: Run): string {
  const { status, fault, safetyNet, error, fatal, result } = run
  if (status === 'stopped') return 'You stopped the run.'
  if (status === 'running') return fault?.kind === 'hang' && !safetyNet ? 'Without a time limit, a silent agent holds up everyone after it. Press Stop when you’ve seen enough.' : ''
  if (status === 'failed') {
    const [culprit] = agentsWith(run, 'failed')
    if (fatal || !culprit) return error ?? ''
    const lost = agentsWith(run, 'finished').some((a) => a !== 'planner') ? ' The work of the others is lost.' : ''
    return `${agentName(culprit)} failed (${error}), and the whole run went down with it.${lost}`
  }
  if (!result) return ''

  const { verdict } = result
  const gaveUp = agentsWith(run, 'gave-up'), sentBack = agentsWith(run, 'sent-back'), stumbled = agentsWith(run, 'failed')
  if (gaveUp.length > 1) return `${list(gaveUp)} gave up after three tries each. The verdict says what that leaves out.`
  if (gaveUp.length === 1) {
    const [agent] = gaveUp
    if (agent === 'planner') return 'The planner never delivered a usable plan, so the pipeline used its standard one: ask every reviewer.'
    if (agent === 'judge') return 'The judge never delivered a usable ruling, so nothing has been weighed or decided.'
    if (sentBack.includes(agent)) return `${agentName(agent)} quoted words that aren’t in the text and never corrected them. The judge threw those findings out.`
    return `${agentName(agent)} failed three times. The others carried on, and the verdict names the missing check.`
  }
  if (sentBack.length) {
    return verdict.dropped ? `${list(sentBack)} quoted words that aren’t in the text, and did it again when asked to correct them. The judge threw those findings out.`
      : `${list(sentBack)} quoted words that aren’t in the text. The judge noticed, sent the report back, and got a corrected one.`
  }
  if (stumbled.length) return `${list(stumbled)} failed at first and recovered on a later try. The verdict is complete.`
  if (fault && !run.events.some((e) => e.agent === fault.agent)) return `The planner didn’t need ${agentName(fault.agent)} for this text, so breaking it changed nothing. Try the product launch.`
  if (fault && verdict.findings.some((f) => !isQuoted(run.text, f))) return `${agentName(fault.agent)} made something up, and it went straight into the verdict.`
  return fault ? 'Every agent got through this time, so the fault did no harm.' : 'Every agent did its job. Now break one and run it again.'
}
