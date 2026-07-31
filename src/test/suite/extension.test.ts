/**
 * 智谱用量监控扩展 Smoke 测试
 *
 * 仅验证最基础的契约：
 * 1. 扩展能成功激活（activate 不抛错）
 * 2. package.json 声明的 4 个命令全部注册到 VSCode 命令系统
 *
 * 不触及网络/API（避免真实 Key 依赖），更深的业务逻辑由 vitest 单测覆盖。
 */

import * as assert from 'assert';
import * as vscode from 'vscode';

suite('智谱用量监控 - 扩展激活 Smoke 测试', () => {
    // 触发提示横幅（仅作 UI 信号，非业务断言）
    vscode.window.showInformationMessage('开始运行智谱扩展 Smoke 测试。');

    test('扩展应能成功激活', async () => {
        // publisher.name 与 package.json 对应：zhipu-dev.zhipu-usage-monitor
        const ext = vscode.extensions.getExtension('zhipu-dev.zhipu-usage-monitor');
        assert.ok(ext, '未找到扩展 zhipu-dev.zhipu-usage-monitor');
        if (!ext!.isActive) {
            await ext!.activate();
        }
        assert.strictEqual(ext!.isActive, true, '扩展未能激活');
    });

    test('命令 zhipu.refreshUsage 应已注册', async () => {
        const cmds = await vscode.commands.getCommands(true);
        assert.ok(
            cmds.includes('zhipu.refreshUsage'),
            'zhipu.refreshUsage 未在命令系统中注册',
        );
    });

    test('命令 zhipu.showDetails 应已注册', async () => {
        const cmds = await vscode.commands.getCommands(true);
        assert.ok(
            cmds.includes('zhipu.showDetails'),
            'zhipu.showDetails 未在命令系统中注册',
        );
    });

    test('命令 zhipu.manageKeys 应已注册', async () => {
        const cmds = await vscode.commands.getCommands(true);
        assert.ok(
            cmds.includes('zhipu.manageKeys'),
            'zhipu.manageKeys 未在命令系统中注册',
        );
    });

    test('命令 zhipu.showPlan 应已注册', async () => {
        const cmds = await vscode.commands.getCommands(true);
        assert.ok(
            cmds.includes('zhipu.showPlan'),
            'zhipu.showPlan 未在命令系统中注册',
        );
    });
});
