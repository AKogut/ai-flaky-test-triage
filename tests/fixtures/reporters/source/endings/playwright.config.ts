import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  reporter: [['json', { outputFile: 'report.json' }]],
  projects: [{ name: 'api' }, { testDir: './e2e' }],
})
