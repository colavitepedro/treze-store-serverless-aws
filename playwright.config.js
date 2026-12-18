import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  expect: { timeout: 8000 },
  reporter: [
    ["list"],
    ["json", { outputFile: "test-results/e2e-results.json" }],
  ],
  use: {
    baseURL: "http://127.0.0.1:43101",
    channel: process.env.PW_CHANNEL ?? "chrome",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: "node scripts/dev-aws.mjs",
      url: "http://127.0.0.1:43101/api/health",
      env: { PORT: "43101" },
      reuseExistingServer: false,
      timeout: 20000,
    },
    // Segunda instância só para o chat: respostas prontas, sem Bedrock.
    {
      command: "node scripts/dev-aws.mjs",
      url: "http://127.0.0.1:43102/api/health",
      env: { PORT: "43102", TREZE_ASSISTANT: "demo" },
      reuseExistingServer: false,
      timeout: 20000,
    },
  ],
});
