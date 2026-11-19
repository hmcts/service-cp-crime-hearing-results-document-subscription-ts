// Vitest setup file, run before every test file (vitest.config.ts). Code under test that builds its
// logger from the configuration (LOG_LEVEL) logs nothing unless a test asks for a level.
process.env.LOG_LEVEL ??= 'silent';
