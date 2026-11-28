import { defineConfig } from "@playwright/test"

/** Ports the browser test uses, so it can run beside `pnpm backend dev` and `pnpm web dev`. */
export const WEB_PORT = 14000
export const BACKEND_PORT = 18420

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  workers: 1,
  reporter: "list",
  // The shell test writes version 0 of the shared core document. Run it before every other spec,
  // regardless of filename or worker-fixture grouping (including test.use overrides).
  projects: [
    { name: "shell-first", testMatch: /(?:^|\/)shell\.spec\.ts$/ },
    { name: "e2e", testIgnore: /(?:^|\/)shell\.spec\.ts$/, dependencies: ["shell-first"] },
  ],
  globalSetup: "./e2e/global-setup.ts",
  use: { baseURL: `http://localhost:${WEB_PORT}`, trace: "retain-on-failure" },
  webServer: {
    command: `next dev --port ${WEB_PORT}`,
    url: `http://localhost:${WEB_PORT}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { NEXT_PUBLIC_BACKEND_URL: `http://localhost:${BACKEND_PORT}`, NEXT_DIST_DIR: ".next-e2e" },
  },
})
