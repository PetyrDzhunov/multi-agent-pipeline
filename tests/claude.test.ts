import { afterEach, describe, expect, it, vi } from 'vitest'
import { claudeAgents } from '../src/pipeline/claude.ts'
import { FatalError } from '../src/pipeline/types.ts'

const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })))
const message = (text: string, stop_reason = 'end_turn') => ({ id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text }], stop_reason, usage: { input_tokens: 1, output_tokens: 1 } })
const plan = () => claudeAgents('sk-test').plan('Hello', new AbortController().signal)

afterEach(() => vi.unstubAllGlobals())

describe('Claude agents, with the API replaced by a stub', () => {
  it('reads a structured answer', async () => {
    answer(200, message('{"assignments":[{"reviewer":"tone","focus":"x"}],"skipped":[]}'))
    expect((await plan()).assignments).toEqual([{ reviewer: 'tone', focus: 'x' }])
  })

  it.each([401, 402, 403, 404, 413])('ends the run on %i, because every agent would get the same answer', async (status) => {
    answer(status, { type: 'error', error: { type: 'x', message: 'no' } })
    await expect(plan()).rejects.toBeInstanceOf(FatalError)
  })

  it('passes on the reason the API gives', async () => {
    answer(400, { type: 'error', error: { type: 'x', message: 'Your credit balance is too low.' } })
    await expect(plan()).rejects.toThrow('Your credit balance is too low.')
  })

  it.each([429, 500, 529])('lets the graph retry on %i, without retrying itself', async (status) => {
    answer(status, { type: 'error', error: { type: 'x', message: 'no' } })
    const error = await plan().catch((e) => e)
    expect(error).not.toBeInstanceOf(FatalError)
    expect(error.message).toContain(String(status))
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each([['{"assign', 'max_tokens', 'cut short'], ['', 'refusal', 'declined'], ['{}', 'end_turn', 'agreed format']])('explains an unusable answer (%s, %s)', async (text, reason, expected) => {
    answer(200, message(text, reason))
    await expect(plan()).rejects.toThrow(expected)
  })

  it('rejects a key that can’t be a key', () => {
    expect(() => claudeAgents('sk-ant…abc')).toThrow(FatalError)
  })
})
