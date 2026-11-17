// Global test setup
// This file is run before each test file

// Increase timeout for async tests
jest.setTimeout(10000);

// Mock the logger globally
jest.mock('../src/utils/logger', () => ({
    __esModule: true,
    default: {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    },
}));

// Suppress console output during tests
global.console = {
    ...console,
    log: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
};
