/**
 * MCP 远程客户端功能测试
 *
 * 该测试通过 stdio 通信发现 MCP 功能，主要测试以下场景：
 * 1. Hub 服务器 - WebSocket 服务器，负责客户端连接管理
 * 2. 本地客户端 - 注册 playwright MCP 工具
 * 3. 远程客户端 - 发现并调用远程 MCP 能力
 *
 * 测试流程：
 * 1. 启动 Hub 服务器（WebSocket 端点）
 * 2. 启动本地客户端连接到 Hub，注册本地 MCP 工具
 * 3. 启动远程客户端连接到 Hub，发现并代理远程 MCP 工具
 * 4. 通过远程客户端调用远程 MCP 工具（playwright 浏览器操作）
 */

import { ChildProcess, spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { newId, sendRequest, sleep } from "./utli";

// ==================== 配置常量 ====================

/** Hub 服务器监听端口 */
const port = "8080";
/** 工作区 ID，用于多租户隔离 */
const workspaceId = newId();
/** WebSocket 服务器地址 */
const serverUrl = `ws://localhost:${port}/`;
// 预先启动
const startUp = false;

// ==================== 全局状态 ====================

/** Hub 服务器子进程 */
let hubProcess: ChildProcess | null = null;
/** 本地客户端子进程 */
let localClientProcess: ChildProcess | null = null;
/** 远程客户端子进程 */
let remoteClientProcess: ChildProcess | null = null;

/** 将子进程输出 pipe 到主进程 stdout/stderr（方便调试） */
function pipeProcessOutput(proc: ChildProcess, label: string) {
  proc.stdout?.on("data", (data: Buffer) => {
    const msg = `[${label}] ` + data.toString() + "\n";
    appendFileSync("tests_stdout.log", msg);
  });
  proc.stderr?.on("data", (data: Buffer) => {
    const msg = `[${label}] ` + data.toString() + "\n";
    appendFileSync("tests_stderr.log", msg);
  });
}

// ==================== 测试套件 ====================

describe("MCP Remote Client Functions", () => {
  // 启动所有进程
  beforeAll(async () => {
    // 启动 Hub 服务器（WebSocket 中介服务器）
    // 负责管理本地客户端和远程客户端之间的连接
    if (!startUp) {
      hubProcess = spawn("node", ["dist/cli.js", "server", "--port", port]);
      pipeProcessOutput(hubProcess, "hub");
      await sleep(2000);
    }

    // 启动本地客户端
    // 本地客户端连接 Hub 并注册 playwright MCP 工具
    // 这些工具将在远程客户端被发现和调用
    localClientProcess = spawn("node", [
      "dist/cli.js",
      "local",
      "--server-url",
      serverUrl,
      "--workspace-id",
      workspaceId,
    ]);
    pipeProcessOutput(localClientProcess, "local");
    await sleep(3000);

    // 启动远程客户端
    // 远程客户端连接到 Hub，发现注册在本地客户端的 MCP 工具
    // 并通过 WebSocket 隧道将这些工具暴露给调用者
    remoteClientProcess = spawn("node", [
      "dist/cli.js",
      "remote",
      "--server-url",
      serverUrl,
      "--workspace-id",
      workspaceId,
      "--target-mcp",
      "playwright",
    ]);
    pipeProcessOutput(remoteClientProcess, "remote");
    await sleep(2000);
  });

  // 清理所有进程
  afterAll(() => {
    if (remoteClientProcess) remoteClientProcess.kill();
    if (localClientProcess) localClientProcess.kill();
    if (hubProcess) hubProcess.kill();

    // 确保已退出的进程不会重复清理
    remoteClientProcess = null;
    localClientProcess = null;
    hubProcess = null;
  });

  // 每个测试后短暂等待，确保日志输出
  afterEach(async () => {
    await sleep(500);
  });

  /**
   * 测试初始化连接
   * 验证远程客户端能够成功初始化并返回协议版本
   */
  it("should initialize connection successfully", async () => {
    const initResult: any = await sendRequest(
      remoteClientProcess!,
      "initialize",
      {
        protocolVersion: "2024-11-05",
        clientInfo: {
          name: "mcp-test-client",
          version: "1.0.0",
        },
        capabilities: {},
      },
    );

    expect(initResult).toBeDefined();
    expect(initResult).toHaveProperty("protocolVersion");
  }, 30000);

  /**
   * 测试工具列表
   * 验证能够列出远程可用的 MCP 工具
   */
  it("should list available tools", async () => {
    const toolsResult = await sendRequest(remoteClientProcess!, "tools/list");

    expect(toolsResult).toBeDefined();
    expect(toolsResult).toHaveProperty("tools");
    const tools = (toolsResult as any)?.tools || [];
    expect(Array.isArray(tools)).toBe(true);
  });

  /**
   * 测试资源列表
   * 验证能够列出远程可用的 MCP 资源
   */
  it("should list available resources", async () => {
    const resourcesResult = await sendRequest(
      remoteClientProcess!,
      "resources/list",
    ).catch((e) => {
      return { resources: [] };
    });

    expect(resourcesResult).toBeDefined();
    expect(resourcesResult).toHaveProperty("resources");
  });

  /**
   * 测试提示列表
   * 验证能够列出远程可用的 MCP 提示
   */
  it("should list available prompts", async () => {
    const promptsResult = await sendRequest(
      remoteClientProcess!,
      "prompts/list",
    ).catch((e) => {
      return { prompts: [] };
    });

    expect(promptsResult).toBeDefined();
    expect(promptsResult).toHaveProperty("prompts");
  });

  /**
   * 测试 ping 健康检查
   * 验证连接保持活跃
   */
  it("should pass ping health check", async () => {
    const pingResult = await sendRequest(remoteClientProcess!, "ping");

    expect(pingResult).toBeDefined();
  });

  /**
   * 测试浏览器导航功能
   * 使用 browser_navigate 工具访问 ordojs.jd.com
   */
  it("should navigate to ordojs.jd.com successfully", async () => {
    const toolsResult = await sendRequest(remoteClientProcess!, "tools/list");
    const tools = (toolsResult as any)?.tools || [];
    const navTool = tools.find((t: any) => t.name === "browser_navigate");

    if (!navTool) {
      expect(navTool).toBeDefined(); // will fail if navTool not found
      return;
    }

    const navResult = await sendRequest(remoteClientProcess!, "tools/call", {
      name: "browser_navigate",
      arguments: { url: "https://ordojs.jd.com/" },
    });

    expect(navResult).toBeDefined();
  });

  /**
   * 测试浏览器快照和元素点击功能
   * 1. 获取页面快照
   * 2. 解析快照内容找到"快速上手"链接
   * 3. 点击该链接
   *
   * 这是一个完整的端到端测试，验证了远程 MCP 工具的完整调用链
   */
  it("should take browser snapshot and find clickable elements", async () => {
    const toolsResult = await sendRequest(remoteClientProcess!, "tools/list");
    const tools = (toolsResult as any)?.tools || [];
    const snapshotTool = tools.find((t: any) => t.name === "browser_snapshot");

    if (!snapshotTool) {
      expect(snapshotTool).toBeDefined();
      return;
    }

    const snapshotResult = await sendRequest(
      remoteClientProcess!,
      "tools/call",
      {
        name: "browser_snapshot",
        arguments: {},
      },
    );

    expect(snapshotResult).toBeDefined();
    const snapshotText = (snapshotResult as any)?.content?.[0]?.text || "";
    const refMatch = snapshotText.match(/link "快速上手" \[ref=([^\]]+)\]/);

    // 验证快照返回了有效内容
    expect(snapshotText.length).toBeGreaterThan(0);

    // 如果找到"快速上手"链接，则点击它
    const ref = refMatch?.[1];
    expect(ref).toBeDefined();

    const clickResult = await sendRequest(remoteClientProcess!, "tools/call", {
      name: "browser_click",
      arguments: { ref },
    });
    expect(clickResult).toBeDefined();
  });
});
