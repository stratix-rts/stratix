/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  moduleNameMapper: {
    '^@stratix/contracts$': '<rootDir>/src/index.ts',
    // why 映射到 task-engine 源码：与根 jest.config.js 同一口径，测试不依赖 dist 构建产物。
    '^@stratix-rts/task-engine$': '<rootDir>/../task-engine/src/index.ts',
  },
  maxWorkers: 2,
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.test.json', useESM: false }],
  },
  verbose: true,
};
