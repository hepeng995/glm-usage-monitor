import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        include: ['src/**/*.test.ts'],
        // 排除 test-electron 集成测试套件（mocha/tdd 风格，由 npm run test:integration 触发）
        exclude: ['node_modules/**', 'dist/**', '.vscode-test/**', 'src/test/**'],
    },
});
