import { defineConfig } from '@playwright/test'

/** The settings most projects have: specs in a directory of their own, and two browser projects. */
export default defineConfig({
  testDir: './tests',
  reporter: [
    ['json', { outputFile: process.env.NO_SERVER ? 'no-server.json' : 'two-projects.json' }],
  ],
  projects: [{ name: 'desktop' }, { name: 'mobile' }],
  ...(process.env.NO_SERVER && {
    webServer: { command: 'node -e "process.exit(1)"', url: 'http://127.0.0.1:59999' },
  }),
})
