import { devices } from '@playwright/test';
import { defineConfig } from 'testable-playwright-test';

export default defineConfig({
  testDir: './tests',
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
}, {
  serverUrl: 'wss://playwright.testable.io/',
  key: 'ovmygevlbbekdkvfpbtupeipawpueeqfalrdan', // Replace with your real API key
  user: 'demo', // Replace with your Testable username
  region: 'aws-us-east-1',
  screenshot: 'afterFailed',
});
