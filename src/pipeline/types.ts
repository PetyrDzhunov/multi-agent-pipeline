export const REVIEWERS = ['clarity', 'evidence', 'structure', 'tone', 'consistency'] as const
export type ReviewerId = (typeof REVIEWERS)[number]
export type AgentId = 'planner' | ReviewerId | 'judge'

export const REVIEWER_INFO: Record<ReviewerId, { name: string; looksFor: string }> = {
  clarity: { name: 'Clarity', looksFor: 'long sentences and jargon' },
  evidence: { name: 'Evidence', looksFor: 'claims without a source' },
  structure: { name: 'Structure', looksFor: 'long paragraphs and a missing next step' },
  tone: { name: 'Tone', looksFor: 'hype, shouting and talking down' },
  consistency: { name: 'Consistency', looksFor: 'names and dates that disagree' },
}

export const agentName = (id: AgentId) => id === 'planner' ? 'Planner' : id === 'judge' ? 'Judge' : REVIEWER_INFO[id].name

export type Finding = { quote: string; problem: string; fix: string; severity: 'high' | 'low' }

export type Assignment = { reviewer: ReviewerId; focus: string }
export type Plan = { assignments: Assignment[]; skipped: { reviewer: ReviewerId; reason: string }[]; isDefault: boolean }

export type Task = Assignment & { text: string; round: number; feedback?: string }

export type Report =
  | { reviewer: ReviewerId; status: 'ok'; findings: Finding[] }
  | { reviewer: ReviewerId; status: 'failed'; error: string }

export type JudgedFinding = Finding & { reviewer: ReviewerId }

/** What the judge agent returns. `keep` holds positions in the list of findings it was given. */
export type Ruling = { keep: number[]; summary: string }

export type Verdict = {
  /** `unjudged` means the judge itself failed, so the findings are shown as the reviewers wrote them. */
  status: 'complete' | 'partial' | 'unjudged'
  decision: 'ready' | 'needs work' | 'undecided'
  summary: string
  findings: JudgedFinding[]
  /** Reviewers that were asked for and never delivered usable work. */
  unchecked: ReviewerId[]
  /** Findings thrown away because they quote words that are not in the text. */
  dropped: number
}

/** The three roles. The built-in rules and Claude both implement this, and the graph cannot tell them apart. */
export type Agents = {
  plan(text: string, signal: AbortSignal): Promise<Omit<Plan, 'isDefault'>>
  review(task: Task, signal: AbortSignal): Promise<Finding[]>
  judge(text: string, findings: JudgedFinding[], unchecked: ReviewerId[], signal: AbortSignal): Promise<Ruling>
}

export type AgentEvent = { agent: AgentId; round: number; attempt: number; at: number } & (
  | { type: 'started' }
  | { type: 'finished'; note: string; plan?: Plan }
  | { type: 'failed'; error: string }
  /** Cut short because the run ended, through no fault of this agent. */
  | { type: 'cancelled' }
  | { type: 'gave-up'; error: string; note: string }
  | { type: 'sent-back'; note: string }
)

/** An error that trying again cannot fix, such as a rejected API key. It ends the run. */
export class FatalError extends Error {}
