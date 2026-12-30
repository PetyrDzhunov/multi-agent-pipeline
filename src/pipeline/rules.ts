/**
 * Agents made of plain rules, so the demo works without a model or an API key.
 * They really read the text: nothing here is a recorded answer.
 */
import { nap } from './nap.ts'
import { agentName, FatalError, REVIEWERS, type Agents, type Finding, type ReviewerId } from './types.ts'

const ABBREVIATION_RE = /\b(?:(?:Dr|Mr|Mrs|Ms|Prof|St|vs|approx|e\.g|i\.e)\.|(?:a\.m|p\.m|Inc|Ltd|Co|etc)\.(?=\s+\p{Ll}))/gu
const DOT = '\u0001'
/** Email text is often wrapped: a long line without a full stop, carried on by a small letter. */
const unwrap = (text: string) => text.split(/\n\s*\n/).flatMap((block) => block.split('\n').reduce<string[]>((lines, line) => {
  const last = lines.at(-1)
  const wrapped = last !== undefined && last.split('\n').at(-1)!.trim().length >= 45 && !/[.!?:;]["”’')]*\s*$/.test(last) && /^\s*\p{Ll}/u.test(line)
  return wrapped ? [...lines.slice(0, -1), `${last}\n${line}`] : [...lines, line]
}, []))
export const sentencesOf = (text: string) => unwrap(text).flatMap((line) =>
  line.replace(ABBREVIATION_RE, (m) => m.replaceAll('.', DOT)).match(/.+?(?:[.!?]+["”’')]*(?=\s|$)|$)/gsu) ?? [])
  .map((s) => s.replaceAll(DOT, '.').trim()).filter((s) => /[\p{L}\d]/u.test(s))
const wordsOf = (s: string) => s.match(/[\p{L}\d][\p{L}\d'’-]*/gu) ?? []
const matches = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[0])

const JARGON: Record<string, string> = {
  leverage: 'use', leverages: 'uses', leveraging: 'using', utilize: 'use', utilise: 'use', utilizing: 'using', facilitate: 'help', synergy: 'working together',
  synergies: 'shared benefits', holistic: 'complete', paradigm: 'approach', actionable: 'useful', operationalize: 'put into practice', granular: 'detailed', onboarding: 'getting started',
  stakeholders: 'the people involved', deliverables: 'results', 'best-in-class': 'very good', 'end-to-end': 'complete',
}
const JARGON_RE = new RegExp(`(?<![\\p{L}-])(?:${Object.keys(JARGON).join('|')})(?![\\p{L}-])`, 'giu')
const CLAIM_RE = /\d+(?:[.,]\d+)?(?:\s?%|\s?percent\b|x\b|\s?times (?:as|more|less|faster|better|cheaper|quicker|easier|higher|lower|bigger|smaller)\b)|\b(?:fastest|best(?! regards| wishes)|leading|proven|guaranteed?|everyone|always|never|number one|most (?:popular|advanced|trusted|secure))\b/iu
const SOURCE_RE = /https?:\/\/|\b(?:according to|source:|survey|study|benchmark|we measured|measured (?:in|on|with|over)|report by)\b/iu
const HYPE_RE = /(?<![\p{L}-])(?:revolutionary|game[- ]chang(?:er|ing)|amazing|incredible|unbelievable|world-class|cutting-edge|insane|mind-blowing)(?![\p{L}-])/giu
const DOWN_RE = /\b(?:obviously|of course|everyone knows|as you should know|simply|just)\b/giu
/** Words that tell the reader what to do. It would rather miss a missing next step than nag about one that's there. */
const NEXT_STEP_RE = /\b(?:e-?mail|contact|call|reply|visit|register|sign up|get in touch|let (?:us|me) know)\b|(?:^|[,;:–-]\s*|\b(?:please|kindly|and|then|or|to|must|should|can|could|now|just)\s+)(?:sign|try|start|download|join|book|apply|update|read|open|ask|send|get|pay|click|tap|choose|pick|bring|check|see|tell|order|buy|use|follow|talk|write|share|go|come|find|learn|vote|subscribe|add|create|make|take|meet|watch|look|install|log|fill|save|request|donate|enter|renew|confirm|submit)\b/iu
const SIGN_OFF_RE = /^(?:(?:best|kind|warm|many) )?(?:regards|wishes|sincerely|thanks|thank you|cheers|best)[,.!]?$/i
/** "Best regards" and the few short lines after it are not part of the message. */
function withoutSignature(text: string) {
  const lines = text.trimEnd().split('\n').map((line) => line.trim())
  const at = lines.findLastIndex((line) => SIGN_OFF_RE.test(line))
  const rest = lines.slice(at + 1).filter(Boolean)
  return at < 1 || rest.length > 5 || rest.some((line) => wordsOf(line).length > 5) ? text : lines.slice(0, at).join('\n')
}
/** Long words in capitals, or common sales words. Short ones are usually abbreviations, such as NASA or GDPR. */
const SHOUT_RE = /!{2,}|(?<!\p{L})(?:(?!CONFIDENTIAL|DISCLAIMER)\p{Lu}{9,}|FREE|SALE|BEST|AMAZING|HURRY|ONLY|TODAY|NEVER|ALWAYS|EVERY|HUGE)(?!\p{L})|(?<!\p{L})(?=(?:\p{Lu}+\s+)*(?:THE|YOU|YOUR|THIS|NOT|NOW|AND|BUY|GET|ALL|NEW|ARE|TO|FOR)(?!\p{L}))\p{Lu}{2,}(?:\s+\p{Lu}{2,}){2,}(?!\p{L})/u
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const day = `\\b(?<day>${DAYS.join('|')}),? `, month = `(?<month>${MONTHS.join('|')})`, date = '(?<date>\\d{1,2})(?:st|nd|rd|th)?'
/** "Monday, 18 January 2027" and "Monday, January 18, 2027". */
const DATE_RES = [`${day}${date} ${month},? (?<year>\\d{4})\\b`, `${day}${month} ${date},? (?<year>\\d{4})\\b`]
const datesIn = (text: string) => DATE_RES.flatMap((re) => [...text.matchAll(new RegExp(re, 'g'))])

/** Names written with different capitals, such as PayFlow and Payflow. */
const nameVariants = (text: string) => {
  const spellings = new Map<string, Set<string>>()
  for (const word of matches(text, /[\p{L}\d]{3,}/gu).filter((w) => /\p{Lu}/u.test(w))) {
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
      // Lines that were joined might be a list, so that is only a hint.
      quote, severity: quote.includes('\n') ? 'low' : 'high', problem: `This sentence has ${wordsOf(quote).length} words, so readers lose the thread.`, fix: 'Split it into two or three sentences.',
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
    const ending = sentencesOf(withoutSignature(text)).slice(-2)
    const last = ending.at(-1)
    return last && !ending.some((s) => NEXT_STEP_RE.test(s))
      ? [...long, { quote: last, severity: 'low', problem: 'The text ends without telling readers what to do next.', fix: 'End with one clear action.' }]
      : long
  },
  tone: (text) => [
    ...sentencesOf(text).filter((s) => SHOUT_RE.test(s)).map((quote): Finding => ({
      quote, severity: 'high', problem: 'This reads as shouting.', fix: 'Use normal capitals and one full stop.',
    })),
    ...unique(matches(text, HYPE_RE)).map((quote): Finding => ({ quote, severity: 'low', problem: 'This is hype. It tells readers how to feel.', fix: 'Say what the thing does instead.' })),
    ...unique(matches(text, DOWN_RE)).map((quote): Finding => ({ quote, severity: 'low', problem: 'This can sound like talking down to the reader.', fix: 'Leave the word out.' })),
  ],
  consistency: (text) => [
    ...nameVariants(text).map(([first, ...rest]): Finding => ({
      quote: rest[0], severity: 'high', problem: `The same name is also written “${first}”.`, fix: 'Pick one spelling and use it everywhere.',
    })),
    ...datesIn(text).flatMap(({ 0: quote, groups }): Finding[] => {
      const { day, date, month, year } = groups!
      const real = new Date(Date.UTC(Number(year), MONTHS.indexOf(month), Number(date)))
      if (real.getUTCDate() !== Number(date)) return [{ quote, severity: 'high', problem: 'That date doesn’t exist.', fix: 'Correct the date.' }]
      const weekday = DAYS[real.getUTCDay()]
      return weekday === day ? [] : [{ quote, severity: 'high', problem: `That date is a ${weekday}, not a ${day}.`, fix: 'Correct the day or the date.' }]
    }),
  ],
}

const ENGLISH_RE = /\b(?:the|a|is|are|was|to|of|and|you|your|we|our|for|in|it|with|be|this|that|at|by|not|from|will|have|has|as|i)\b/gi
const OTHER_RE = /(?<!\p{L})(?:der|das|und|ist|nicht|eine|wir|sie|für|le|les|des|est|une|et|pour|nous|el|una|para|con|por|il|che|di|sono|não|uma|het|een|och|är|nie|jest|bir|ve)(?!\p{L})/gu
/** Without this, a text the rules can't read would pass every check and be called ready. */
function mustBeEnglish(text: string) {
  const latin = matches(text, /\p{Script=Latin}/gu).length, other = matches(text, /[^\p{Script=Latin}\P{L}]/gu).length
  const foreign = unique(matches(text, OTHER_RE)).length, english = unique(matches(text, ENGLISH_RE)).length
  // Only words in small letters count, because names such as El Paso and Des Moines are fine.
  if (latin < 2 || other > latin || (foreign > 1 && foreign > english)) {
    throw new FatalError('The built-in rules only read English, and this doesn’t look like English text.')
  }
}

/** Rules answer in under a millisecond, so the page slows them down to make the order visible. */
const PACE: Record<string, number> = { planner: 700, clarity: 1000, evidence: 1500, structure: 800, tone: 1250, consistency: 600, judge: 900 }

export function ruleAgents(speed = 0): Agents {
  return {
    async plan(text, signal) {
      await nap(PACE.planner * speed, signal)
      mustBeEnglish(text)
      const needed: Record<ReviewerId, [boolean, string, string]> = {
        clarity: [true, 'Every text needs to be easy to follow.', ''],
        evidence: [CLAIM_RE.test(text), 'The text makes claims. Check that each one has a source.', 'It makes no claims that need a source.'],
        structure: [sentencesOf(text).length > 2, 'Check that it flows and ends with a next step.', 'It’s too short to have a structure.'],
        tone: [true, 'Check how it sounds to someone new.', ''],
        consistency: [datesIn(text).length > 0 || /\p{Ll}\p{Lu}/u.test(text), 'It has names or dates. Check that they agree.', 'It has no product names or full dates to compare.'],
      }
      return {
        assignments: REVIEWERS.filter((r) => needed[r][0]).map((reviewer) => ({ reviewer, focus: needed[reviewer][1] })),
        skipped: REVIEWERS.filter((r) => !needed[r][0]).map((reviewer) => ({ reviewer, reason: needed[reviewer][2] })),
      }
    },
    async review(task, signal) {
      await nap(PACE[task.reviewer] * speed, signal)
      // The planner checks this too, but it may have been replaced by the standard plan.
      mustBeEnglish(task.text)
      return check[task.reviewer](task.text)
    },
    async judge(_text, findings, unchecked, signal) {
      await nap(PACE.judge * speed, signal)
      // The same words can have two different problems. Only an exact repeat is dropped.
      const keep = findings.map((_, i) => i).filter((i) => {
        return findings.findIndex((f) => f.quote === findings[i].quote && f.problem === findings[i].problem) === i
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
