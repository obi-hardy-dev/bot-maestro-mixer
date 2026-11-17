module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  roots: ["<rootDir>/tests", "<rootDir>/src"],
  testMatch: ["<rootDir>/tests/**/*.test.ts"],
  // Network tests run separately via `npm run test:integration`
  testPathIgnorePatterns: ["/node_modules/", "<rootDir>/tests/integration/"],
  modulePathIgnorePatterns: ["<rootDir>/dist/"],
  setupFilesAfterEnv: ["<rootDir>/tests/setup.ts"],
};
