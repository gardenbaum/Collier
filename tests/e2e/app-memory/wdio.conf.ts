/**
 * WebdriverIO config for the app memory run (Collier-8jw): the e2e
 * config with only memory.spec.ts and a mocha timeout that covers the
 * requested minutes.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { config as e2e } from '../wdio.conf'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const minutes = Number(process.env.COLLIER_APP_MEMORY_MINUTES ?? '5')

export const config: WebdriverIO.Config = {
  ...e2e,
  specs: [path.join(__dirname, 'memory.spec.ts')],
  mochaOpts: { ui: 'bdd', timeout: (minutes + 10) * 60_000 },
}
