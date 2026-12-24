import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  workers: 2,
  use: {
    baseURL: 'http://localhost:4173',
    launchOptions: process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {},
  },
  projects: [
    { name: 'Android emulation', use: { ...devices['Pixel 7'], viewport: { width: 393, height: 852 } } },
    { name: 'Desktop Chrome', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1024 } } },
  ],
  webServer: { command: 'npm run build && npm run preview -- --host localhost --port 4173 --strictPort', url: 'http://localhost:4173', timeout: 30000 },
});
