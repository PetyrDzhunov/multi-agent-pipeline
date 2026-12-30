/**
 * Opens the built page in a real browser, breaks agents, and checks what a visitor sees.
 * Usage: npm run build && npm run test:e2e [-- https://deployed.example]
 * Set SHOTS=folder to save a screenshot of each scenario.
 */
import { chromium } from 'playwright'
import { preview } from 'vite'

const server = process.argv[2] ? null : await preview({ preview: { port: 4199 } })
const url = process.argv[2] ?? 'http://localhost:4199/'
const proxy = process.env.HTTPS_PROXY
const browser = await chromium.launch({ proxy: proxy ? { server: proxy, bypass: 'localhost' } : undefined })
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const check = (ok, what) => { console.log(ok ? 'ok  ' : 'FAIL', what); if (!ok) process.exitCode = 1 }
const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true })
const lane = (name) => page.locator('.lane').filter({ has: page.locator('b', { hasText: name }) })

async function run({ agent = '', kind = 'Keeps crashing', net = true, sample = 'Product launch' }, until = '.verdict, .story.failed') {
  page.setDefaultTimeout(5000)
  await page.getByRole('button', { name: sample }).click()
  await page.getByLabel('Agent to break').selectOption(agent)
  if (agent) await page.getByLabel(kind).check()
  await page.getByRole('switch').setChecked(net)
  await page.getByRole('button', { name: 'Run the pipeline' }).click()
  await page.waitForTimeout(100)
  await page.locator(until).first().waitFor({ timeout: 20_000 })
}

try {
  await page.goto(url)
  await shot('idle')

  await run({})
  const boxes = await Promise.all(['Clarity', 'Evidence', 'Tone'].map((n) => lane(n).locator('.bar').boundingBox()))
  check(boxes.every((b) => Math.abs(b.x - boxes[0].x) < 8), 'reviewers start at the same time')
  check(await page.getByRole('heading', { name: 'Needs work' }).isVisible(), 'a normal run reaches a verdict')
  await shot('normal')

  await run({ agent: 'evidence', kind: 'Keeps crashing' })
  check((await lane('Evidence').locator('.bar.failed').count()) === 3, 'a crashing reviewer is tried three times')
  check(await page.getByText('Not checked: Evidence.').isVisible(), 'the verdict names the missing check')
  await shot('crash')

  await run({ agent: 'tone', kind: 'Makes things up' })
  check((await lane('Tone').locator('.bar').count()) === 2 && (await lane('Judge').locator('.bar').count()) === 2, 'an invented quote is sent back and judged again')
  await shot('invented')

  await run({ agent: 'clarity', kind: 'Never answers', net: false }, '.lane.running')
  await page.waitForTimeout(3000)
  check(await page.getByText('a silent agent holds up everyone').isVisible(), 'without a time limit the run hangs')
  await page.getByRole('button', { name: 'Stop' }).click()
  await page.waitForTimeout(300)
  check(await page.getByText('You stopped the run.').isVisible(), 'and Stop ends it')
  check((await lane('Clarity').innerText()).includes('Cancelled'), 'a stopped agent is not shown as failed')
  check(await page.getByRole('button', { name: 'Run the pipeline' }).evaluate((b) => b === document.activeElement), 'the keyboard focus moves from Stop to Run')

  await run({ agent: 'evidence', kind: 'Crashes once', net: false })
  check(await page.getByText('the whole run went down with it').isVisible(), 'without the safety net one crash ends the run')
  await shot('no-net')

  await run({ agent: 'evidence', kind: 'Makes things up', net: false })
  check(await page.getByText('One of these findings is made up.').isVisible(), 'without the safety net an invented finding gets through')

  // Claude, with the API replaced by a stub that is always busy.
  await page.route('https://api.anthropic.com/**', (route) => route.fulfill({ status: 429, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '{"type":"error","error":{"type":"rate_limit_error","message":"busy"}}' }))
  await page.getByText('Agents: built-in rules').click()
  await page.getByLabel('Claude API key').fill('sk-test')
  await run({})
  check(await page.getByText('gave up after three tries each').isVisible(), 'when every agent fails, the page says so')
  check((await lane('Planner').innerText()).includes('Too many requests'), 'and gives the reason')
  await page.getByLabel('Claude API key').fill('')

  await page.setViewportSize({ width: 390, height: 844 })
  check((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'no sideways scrolling on a phone')
  await shot('phone')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 1280, height: 900 })
  await shot('dark')
  check(errors.length === 0, `no script errors ${errors.join('; ')}`)
} catch (e) {
  console.error(e.message, errors); process.exitCode = 1
} finally {
  await browser.close()
  await server?.close()
}
process.exit()
