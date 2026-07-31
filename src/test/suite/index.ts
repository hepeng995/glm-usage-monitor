/**
 * 集成测试套件收集器
 *
 * 由 @vscode/test-electron 在 VSCode 扩展宿主进程中加载。
 * 遍历 out/test/suite 下所有 *.test.js，注入 Mocha 运行。
 */

import * as path from 'path';
import Mocha from 'mocha';
import { glob } from 'glob';

export function run(): Promise<void> {
    const mocha = new Mocha({
        ui: 'tdd',
        color: true,
        timeout: 60000,
    });

    const testsRoot = path.resolve(__dirname);

    return glob('**/*.test.js', { cwd: testsRoot }).then((files: string[]) => {
        for (const f of files) {
            mocha.addFile(path.resolve(testsRoot, f));
        }

        return new Promise<void>((resolve, reject) => {
            mocha.run((failures: number) => {
                if (failures > 0) {
                    reject(new Error(`${failures} integration tests failed`));
                } else {
                    resolve();
                }
            });
        });
    });
}
