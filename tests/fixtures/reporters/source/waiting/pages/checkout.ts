import type { Page } from '@playwright/test'

export class Checkout {
  constructor(private readonly page: Page) {}

  async waitForOverview(): Promise<void> {
    await this.page.waitForURL(/overview/)
  }
}
