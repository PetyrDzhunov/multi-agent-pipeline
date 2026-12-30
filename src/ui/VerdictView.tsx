import { isQuoted, type RunResult } from '../pipeline/graph.ts'
import { REVIEWER_INFO, type ReviewerId } from '../pipeline/types.ts'

const HEADLINE = { ready: 'Ready to publish', 'needs work': 'Needs work', undecided: 'Can’t say yet' }
const names = (ids: ReviewerId[]) => new Intl.ListFormat('en').format(ids.map((r) => REVIEWER_INFO[r].name))

export function VerdictView({ result, text }: { result: RunResult; text: string }) {
  const { verdict, plan } = result
  const slippedThrough = verdict.findings.some((f) => !isQuoted(text, f))
  return (
    <section className="verdict" aria-label="Verdict">
      <div className="ruling">
        <h2>{verdict.status === 'unjudged' ? 'No ruling' : HEADLINE[verdict.decision]}</h2>
        <p>{verdict.summary}</p>
        {(verdict.unchecked.length > 0 || verdict.dropped > 0 || plan.isDefault) && (
          <ul className="gaps">
            {verdict.unchecked.length > 0 && <li><b>Not checked: {names(verdict.unchecked)}.</b> A verdict with a gap says so, and never calls a text ready.</li>}
            {verdict.dropped > 0 && <li><b>{verdict.dropped} finding{verdict.dropped > 1 ? 's' : ''} thrown out.</b> The quoted words aren’t in the text.</li>}
            {plan.isDefault && <li><b>Standard plan used.</b> The planner failed, so every reviewer was called.</li>}
          </ul>
        )}
        {slippedThrough && <p className="alarm"><b>One of these findings is made up.</b> Without the safety net, nobody compared the quotes with the text.</p>}
      </div>
      {verdict.findings.length > 0 && (
        <ol className="findings">
          {verdict.findings.map((f, i) => (
            <li key={i} className={isQuoted(text, f) ? '' : 'fake'}>
              <p className="from">{REVIEWER_INFO[f.reviewer].name} · {f.severity === 'high' ? <b>Fix first</b> : 'Polish'}{!isQuoted(text, f) && <strong> · Not in the text</strong>}</p>
              <blockquote>{f.quote}</blockquote>
              <p>{f.problem} {f.fix}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
