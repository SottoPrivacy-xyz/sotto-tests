/** Shared Playwright setup: loads dist/ as an unpacked extension in a fresh profile. */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { BrowserContext, Page } from 'playwright'

// browsers installed into the app folder (PLAYWRIGHT_BROWSERS_PATH=.playwright-browsers npx playwright install chromium)
// are used when present; otherwise Playwright's default cache
const localBrowsers = resolve(import.meta.dirname, '../../.playwright-browsers')
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync(localBrowsers)) process.env.PLAYWRIGHT_BROWSERS_PATH = localBrowsers
const { chromium } = await import('playwright')

export const DIST = resolve(import.meta.dirname, '../../dist')
export const TEST_PHRASE = 'test test test test test test test test test test test junk' // public anvil phrase
export const ACCOUNT0 = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
export const PASSWORD = 'e2e-password-123'

export interface Ext {
  ctx: BrowserContext
  id: string
  url: (path: string) => string
  close: () => Promise<void>
}

export async function launch(): Promise<Ext> {
  const profile = mkdtempSync(join(resolve(import.meta.dirname, '../..'), '.e2e-profile-'))
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', // full Chromium ("new headless") runs extensions; the headless shell does not
    headless: !process.env.HEADED,
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  })
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
  ;(sw as any).on?.('console', (m: any) => { if (m.type() === 'error' || m.type() === 'warning') console.log('[worker]', m.text()) })
  const id = new URL(sw.url()).host
  return {
    ctx, id,
    url: (path) => `chrome-extension://${id}/${path}`,
    close: async () => {
      await ctx.close()
      rmSync(profile, { recursive: true, force: true })
    },
  }
}

export async function importPhrase(ext: Ext, phrase = TEST_PHRASE, password = PASSWORD) {
  const p = await ext.ctx.newPage()
  await p.goto(ext.url('popup.html#onboarding'))
  await p.getByTestId('import').click()
  await p.getByTestId('mnemonic').fill(phrase)
  await p.getByRole('button', { name: 'Continue' }).click()
  await p.getByTestId('password').fill(password)
  await p.getByTestId('password2').fill(password)
  await p.getByTestId('finish').click()
  await p.getByTestId('ready').waitFor({ timeout: 30_000 })
  await p.close()
}

/** text of the page, for assertion messages */
export const pageText = (p: Page) => p.evaluate(() => document.body.innerText)
