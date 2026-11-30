import { test, expect } from '@playwright/test'

test('idle, manual play, explicit stop, seeded replay and export', async ({
  page,
}, info) => {
  let calls = 0
  page.on('request', (r) => {
    if (r.url().includes('/functions/v1/')) calls++
  })
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: 'Run console.' }),
  ).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.getByLabel('Starting level').selectOption('3')
  const seed = await page.locator('.seed b').innerText()
  await page.getByRole('button', { name: 'Play yourself' }).click()
  if (info.project.name === 'mobile') await page.locator('.scene').tap()
  else await page.keyboard.press('Space')
  await page.waitForTimeout(150)
  await expect(page.locator('.distance b')).not.toHaveText('00000')
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Run summary' })).toBeVisible()
  const d = await page.locator('.distance b').innerText()
  await page.waitForTimeout(100)
  await expect(page.locator('.distance b')).toHaveText(d)
  await page
    .getByRole('button', { name: 'Run again on the same course' })
    .click()
  await expect(page.locator('.seed b')).toHaveText(seed)
  await expect(page.locator('.status')).toHaveText('Human control')
  await expect(page.getByRole('heading', { name: 'Run summary' })).toHaveCount(
    0,
  )
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export CSV' }).click()
  expect((await download).suggestedFilename()).toContain('.csv')
  expect(calls).toBe(0)
})
test('delayed adapter exposes timing, preserves pending history on Stop, and ignores manual input', async ({
  page,
}) => {
  let calls = 0
  await page.route('**/functions/v1/jev-decision', async (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ json: { unlocked: true } })
    const q = route.request().postDataJSON()
    calls++
    await new Promise((done) => setTimeout(done, q.seq === 1 ? 135 : 420))
    await route.fulfill({
      json: {
        runId: q.runId,
        seq: q.seq,
        obstacleId: q.obstacleId,
        action: 'WAIT',
        model: 'test-only',
        apiMs: 71,
      },
    })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Watch Jev play' }).click()
  const cap = page.getByLabel('Decisions per run')
  await expect(cap).toHaveValue('800')
  await cap.selectOption('4')
  await cap.selectOption('256')
  await page.getByLabel('Operator pass').fill('test-only')
  await page.getByRole('button', { name: 'Unlock and play' }).click()
  await page.keyboard.press('Space')
  await expect(
    page.locator('.history-scroll tr').filter({ hasText: 'applied' }).first(),
  ).toContainText('WAIT')
  const row = page
    .locator('.history-scroll tbody tr')
    .filter({ hasText: 'applied' })
    .first()
  // The briefing's own choice sits beside Jev's answer; far away it is WAIT.
  expect(await row.locator('td').nth(1).innerText()).toBe('WAIT')
  expect(await row.locator('td').nth(4).innerText()).toBe('71 ms')
  const browser = parseInt(await row.locator('td').nth(5).innerText())
  const acted = parseInt(await row.locator('td').nth(6).innerText())
  expect(browser).toBeGreaterThanOrEqual(130)
  expect(acted).toBeGreaterThanOrEqual(browser)
  await expect.poll(() => calls).toBe(2)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.locator('.history-scroll')).toContainText('discarded')
  expect(calls).toBe(2)
  await page
    .getByRole('button', { name: 'Run again on the same course' })
    .click()
  await expect(page.locator('.history-scroll tbody tr')).toHaveCount(1)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: true,
    })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.locator('.finish')).toHaveText('Page hidden')
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: false,
    })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const stopped = calls
  await page.waitForTimeout(600)
  expect(calls).toBe(stopped)
})
