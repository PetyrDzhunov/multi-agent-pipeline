/**
 * Agents made of plain rules, so the demo works without a model or an API key.
 * They really read the text: nothing here is a recorded answer.
 */
import { nap } from './nap.ts'
import { agentName, REVIEWERS, type Agents, type Finding, type ReviewerId } from './types.ts'

export const sentencesOf = (text: string) =>
  text.split(/\n+/).flatMap((line) => line.match(/[^.!?]+(?:[.!?]+(?=\s|$)|[.!?]+(?=\S)[^.!?]*)*[.!?]*/g) ?? []).map((s) => s.trim()).filter((s) => /[\p{L}\d]/u.test(s))
const wordsOf = (s: string) => s.match(/[\p{L}\d][\p{L}\d'’-]*/gu) ?? []
const matches = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[0])

const JARGON: Record<string, string> = {
  leverage: 'use', leverages: 'uses', leveraging: 'using', utilize: 'use', utilise: 'use', utilizing: 'using', facilitate: 'help', synergy: 'working together',
  synergies: 'shared benefits', holistic: 'complete', paradigm: 'approach', actionable: 'useful', operationalize: 'put into practice', granular: 'detailed', onboarding: 'getting started',
  stakeholders: 'the people involved', deliverables: 'results', 'best-in-class': 'very good', 'end-to-end': 'complete',
}
const JARGON_RE = new RegExp(`(?<![\\p{L}-])(?:${Object.keys(JARGON).join('|')})(?![\\p{L}-])`, 'giu')
const CLAIM_RE = /\d+(?:[.,]\d+)?\s?(?:%|percent\b|x\b|times\b)|\b(?:fastest|best|leading|proven|guaranteed?|everyone|always|never|number one|most (?:popular|advanced|trusted|secure))\b/iu
const SOURCE_RE = /https?:\/\/|\b(?:according to|source:|survey|study|benchmark|we measured|measured (?:in|on|with|over)|report by)\b/iu
const HYPE_RE = /(?<![\p{L}-])(?:revolutionary|game[- ]chang(?:er|ing)|amazing|incredible|unbelievable|world-class|cutting-edge|insane|mind-blowing)(?![\p{L}-])/giu
const DOWN_RE = /\b(?:obviously|of course|everyone knows|as you should know|simply|just)\b/giu
const NEXT_STEP_RE = /\b(?:sign up|try|start|contact|email|reply|call|visit|download|register|join|book|apply|update|read|open|ask|send|let us know|get in touch)\b/iu
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DATE_RE = new RegExp(`\\b(${DAYS.join('|')}),? (\\d{1,2}) (${MONTHS.join('|')}) (\\d{4})\\b`, 'g')

/** Names written with different capitals, such as PayFlow and Payflow. */
const nameVariants = (text: string) => {
  const spellings = new Map<string, Set<string>>()
  for (const word of matches(text, /\b\p{Lu}[\p{L}\d]{2,}\b/gu)) {
    const key = word.toLowerCase()
    spellings.set(key, (spellings.get(key) ?? new Set()).add(word))
  }
  // Only names with a capital in the middle: "Free" and "FREE" is shouting, which is Tone's job.
  return [...spellings.values()].map((s) => [...s]).filter((s) => s.length > 1 && s.some((w) => /\p{Ll}\p{Lu}/u.test(w)))
}

const unique = (words: string[]) => [...new Map(words.map((w) => [w.toLowerCase(), w])).values()]

const check: Record<ReviewerId, (text: string) => Finding[]> = {
  clarity: (text) => [
    ...sentencesOf(text).filter((s) => wordsOf(s).length > 28).map((quote): Finding => ({
      quote, severity: 'high', problem: `This sentence has ${wordsOf(quote).length} words, so readers lose the thread.`, fix: 'Split it into two or three sentences.',
    })),
    ...unique(matches(text, JARGON_RE)).map((quote): Finding => ({
      quote, severity: 'low', problem: 'This is jargon.', fix: `Try “${JARGON[quote.toLowerCase()]}”.`,
    })),
  ],
  evidence: (text) => sentencesOf(text).filter((s) => CLAIM_RE.test(s) && !SOURCE_RE.test(s)).map((quote) => ({
    quote, severity: /\d/.test(quote.match(CLAIM_RE)![0]) ? 'high' : 'low', problem: `“${quote.match(CLAIM_RE)![0]}” is a claim, and nothing backs it up.`, fix: 'Say where it comes from, or take it out.',
  })),
  structure: (text) => {
    const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
    const long = paragraphs.filter((p) => wordsOf(p).length > 70).map((p): Finding => ({
      quote: sentencesOf(p)[0], severity: 'low', problem: `The paragraph that starts here has ${wordsOf(p).length} words.`, fix: 'Break it where the topic changes.',
    }))
    const ending = sentencesOf(text).slice(-2)
    const last = ending.at(-1)
    return last && !NEXT_STEP_RE.test(ending.join(' '))
      ? [...long, { quote: last, severity: 'high', problem: 'The text ends without telling readers what to do next.', fix: 'End with one clear action.' }]
      : long
  },
  tone: (text) => [
    ...sentencesOf(text).filter((s) => /!{2,}/.test(s) || /(?<!\p{L})(?:\p{Lu}{4,})(?!\p{L})/u.test(s)).map((quote): Finding => ({
      quote, severity: 'high', problem: 'This reads as shouting.', fix: 'Use normal capitals and one full stop.',
    })),
    ...unique(matches(text, HYPE_RE)).map((quote): Finding => ({ quote, severity: 'low', problem: 'This is hype. It tells readers how to feel.', fix: 'Say what the thing does instead.' })),
    ...unique(matches(text, DOWN_RE)).map((quote): Finding => ({ quote, severity: 'low', problem: 'This can sound like talking down to the reader.', fix: 'Leave the word out.' })),
  ],
  consistency: (text) => [
    ...nameVariants(text).map(([first, ...rest]): Finding => ({
      quote: rest[0], severity: 'high', problem: `The same name is also written “${first}”.`, fix: 'Pick one spelling and use it everywhere.',
    })),
    ...[...text.matchAll(DATE_RE)].flatMap(([quote, day, date, month, year]): Finding[] => {
      const real = DAYS[new Date(Date.UTC(Number(year), MONTHS.indexOf(month), Number(date))).getUTCDay()]
      return real === day ? [] : [{ quote, severity: 'high', problem: `That date is a ${real}, not a ${day}.`, fix: 'Correct the day or the date.' }]
    }),
  ],
}

/** Rules answer in under a millisecond, so the page slows them down to make the order visible. */
const PACE: Record<string, number> = { planner: 700, clarity: 1000, evidence: 1500, structure: 800, tone: 1250, consistency: 600, judge: 900 }

export function ruleAgents(speed = 0): Agents {
  return {
    async plan(text, signal) {
      await nap(PACE.planner * speed, signal)
      const needed: Record<ReviewerId, [boolean, string, string]> = {
        clarity: [true, 'Every text needs to be easy to follow.', ''],
        evidence: [CLAIM_RE.test(text), 'The text makes claims. Check that each one has a source.', 'It makes no claims that need a source.'],
        structure: [sentencesOf(text).length > 2, 'Check that it flows and ends with a next step.', 'It’s too short to have a structure.'],
        tone: [true, 'Check how it sounds to someone new.', ''],
        consistency: [new RegExp(DATE_RE.source).test(text) || /\p{Ll}\p{Lu}/u.test(text), 'It has names or dates. Check that they agree.', 'It has no product names or full dates to compare.'],
      }
      return {
        assignments: REVIEWERS.filter((r) => needed[r][0]).map((reviewer) => ({ reviewer, focus: needed[reviewer][1] })),
        skipped: REVIEWERS.filter((r) => !needed[r][0]).map((reviewer) => ({ reviewer, reason: needed[reviewer][2] })),
      }
    },
    async review(task, signal) {
      await nap(PACE[task.reviewer] * speed, signal)
      return check[task.reviewer](task.text)
    },
    async judge(_text, findings, unchecked, signal) {
      await nap(PACE.judge * speed, signal)
      // Two reviewers can complain about the same words. The first, more serious one is enough.
      const keep = findings.map((_, i) => i).filter((i) => {
        const twin = findings.findIndex((f) => f.quote === findings[i].quote && f.severity === 'high')
        return twin === -1 || twin === i
      })
      const serious = keep.filter((i) => findings[i].severity === 'high').length
      const missing = unchecked.length ? ` Nobody checked ${unchecked.map((r) => agentName(r).toLowerCase()).join(' or ')}, so there may be more.` : ''
      const summary = !keep.length ? (unchecked.length ? 'The reviewers that answered found nothing to fix.' : 'No reviewer found anything to fix.')
        : serious ? `Fix the ${serious === 1 ? 'serious problem' : `${serious} serious problems`} first. ${keep.length > serious ? 'The rest is polish.' : ''}`.trim()
          : 'Nothing serious. These are small improvements.'
      return { keep, summary: summary + missing }
    },
  }
}
