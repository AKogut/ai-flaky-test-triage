import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests',
  retries: 1,
  timeout: 5_000,
  expect: { timeout: 1_500 },
  reporter: [['json', { outputFile: 'report.json' }]],
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
})
