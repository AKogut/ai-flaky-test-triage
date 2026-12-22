import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './stopped',
  reporter: [['json', { outputFile: 'report.json' }]],
  workers: 2,
  maxFailures: 1,
})
