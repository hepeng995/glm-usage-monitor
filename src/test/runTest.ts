/**
 * VSCode 集成测试入口（@vscode/test-electron）
 *
 * 下载一个独立的 VSCode 实例，加载本扩展，运行 suite/index.ts 收集的测试。
 * 由 `npm run test:integration`（即 `node ./out/test/runTest.js`）调用。
 *
 * 注意：首次运行会下载 VSCode（约 200MB 到 .vscode-test/），离线/D 盘满会失败。
 */

import * as path from 'path';
import { runTests } from '@vscode/test-electron';

async function main(): Promise<void> {
    try {
        // 扩展开发目录（仓库根，包含 package.json 的 out/extension.js）
        const extensionDevelopmentPath = path.resolve(__dirname, '../../');
        // 测试套件入口（编译后为 out/test/suite/index.js）
        const extensionTestsPath = path.resolve(__dirname, './suite/index');

        await runTests({
            extensionDevelopmentPath,
            extensionTestsPath,
        });
    } catch (err) {
        console.error('Failed to run integration tests:', err);
        process.exit(1);
    }
}

main();
