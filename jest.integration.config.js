// Network tests: hit YouTube/Spotify and download real audio (~30s)
const base = require("./jest.config");

module.exports = {
  ...base,
  testMatch: ["<rootDir>/tests/integration/**/*.test.ts"],
  testPathIgnorePatterns: ["/node_modules/"],
};
