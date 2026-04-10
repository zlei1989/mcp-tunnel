import type { JSONRPCMessage } from "@modelcontextprotocol/client";
import { ChildProcess, spawn } from "node:child_process";
import { createLogger } from "../shared";
import type { McpConfig } from "../types";

// 日志对象
const log = createLogger("McpRunner");

/**
 * 消息处理器类型定义
 * @param mcpName - MCP 服务名称
 * @param message - JSON-RPC 消息内容
 */
type MessageHandler = (mcpName: string, message: JSONRPCMessage) => void;

/**
 * MCP 进程退出回调类型定义
 * @param mcpName - MCP 服务名称
 * @param code - 进程退出码
 * @param signal - 退出信号
 */
type ExitHandler = (
  mcpName: string,
  code: number | null,
  signal: string,
) => void;

/**
 * MCP 进程管理器
 * 负责启动、停止 MCP 子进程，并处理进程间的消息通信
 * 采用按需启动策略：只有在收到消息时才启动 MCP 进程
 */
export class McpRunner {
  /** 存储所有 MCP 子进程的映射表 */
  private processes: Map<string, ChildProcess> = new Map();
  /** MCP 服务配置映射 */
  private mcpConfigs: Record<string, McpConfig>;
  /** 消息回调函数，用于处理 MCP 进程发送的消息 */
  private onMessage: MessageHandler;
  /** 进程退出回调函数 */
  private onExit: ExitHandler | null = null;
  /** 正在启动的 MCP 进程集合，用于防止并发启动 */
  private startingProcesses: Set<string> = new Set();
  /** 是否正在关闭，用于阻止关闭过程中的重启操作 */
  private isShuttingDown = false;
  /** stdout 缓冲区，用于累积跨多个 data 事件的 JSON 消息 */
  private stdoutBuffers: Map<string, string> = new Map();

  /**
   * 构造函数
   * @param mcpConfigs - MCP 服务配置映射
   * @param onMessage - 消息回调函数，用于处理 MCP 进程返回的消息
   */
  constructor(
    mcpConfigs: Record<string, McpConfig>,
    onMessage: MessageHandler,
  ) {
    this.mcpConfigs = mcpConfigs;
    this.onMessage = onMessage;
  }

  /**
   * 设置进程退出回调
   * @param handler - 退出回调函数
   */
  setExitHandler(handler: ExitHandler): void {
    this.onExit = handler;
  }

  /**
   * 启动所有配置的 MCP 进程
   */
  startAll(): void {
    for (const key in this.mcpConfigs) {
      this.startMcp(key, this.mcpConfigs[key]);
    }
  }

  /**
   * 启动单个 MCP 进程
   * @param key - MCP 服务名称
   * @param config - MCP 服务配置
   */
  private startMcp(key: string, config: McpConfig): void {
    if (this.isShuttingDown) return;

    const childLog = log.child(key);
    childLog.info(
      `Starting MCP process: ${config.command} ${config.args?.join(" ") || ""}`,
    );

    // 标记为正在启动
    this.startingProcesses.add(key);

    const child = spawn(config.command, config.args, {
      stdio: "pipe",
    });

    this.processes.set(key, child);
    childLog.info(`Process spawned with PID ${child.pid}`);

    child.stdout?.on("data", (data: Buffer) => {
      // 累积数据到缓冲区
      const buffer = this.stdoutBuffers.get(key) || "";
      const newBuffer = buffer + data.toString();
      this.stdoutBuffers.set(key, newBuffer);

      // 按行分割处理完整的 JSON 消息
      const lines = newBuffer.split("\n");
      // 最后一部分可能是不完整的JSON，保留在缓冲区中
      const lastLine = lines.pop() || "";

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const message = JSON.parse(line) as JSONRPCMessage;
          childLog.info(`RECEIVED from MCP stdout: ${JSON.stringify(message)}`);
          this.onMessage(key, message);
        } catch (err) {
          childLog.error(`Failed to parse MCP message:`, err);
        }
      }

      // 更新缓冲区，保留未完成的行
      this.stdoutBuffers.set(key, lastLine);
    });

    child.stderr?.on("data", (data: Buffer) => {
      childLog.warn(`STDERR: ${data.toString()}`);
    });

    child.on("exit", (code, signal) => {
      childLog.info(`Process EXITED with code ${code}, signal ${signal}`);
      this.processes.delete(key);
      this.startingProcesses.delete(key);
      this.stdoutBuffers.delete(key);

      // 通知退出回调
      if (this.onExit) {
        childLog.info(`Calling exit handler...`);
        this.onExit(key, code, signal ?? "unknown");
      }

      // 不再自动重启 - 按需启动策略
    });

    child.on("error", (err) => {
      childLog.error(`Process ERROR:`, err);
      this.processes.delete(key);
      this.startingProcesses.delete(key);
      this.stdoutBuffers.delete(key);

      // 不再自动重启 - 按需启动策略
    });

    childLog.info(`MCP process started successfully`);
  }

  /**
   * 发送消息到 MCP 进程
   * 如果进程不存在，则按需启动它
   * @param mcpName - MCP 服务名称
   * @param message - JSON-RPC 消息内容
   */
  send(mcpName: string, message: JSONRPCMessage): void {
    const childLog = log.child(mcpName);
    let child = this.processes.get(mcpName);

    // 如果进程不存在，按需启动
    if (!child || !child.stdin) {
      const config = this.mcpConfigs[mcpName];
      if (!config) {
        childLog.error(`SEND FAILED: MCP "${mcpName}" not configured`);
        return;
      }

      // 如果正在启动中，先等待一下再试
      if (this.startingProcesses.has(mcpName)) {
        childLog.info(`MCP "${mcpName}" is starting, retrying in 500ms...`);
        setTimeout(() => this.send(mcpName, message), 500);
        return;
      }

      childLog.info(`MCP "${mcpName}" not running, starting on demand...`);
      this.startMcp(mcpName, config);

      // 等待进程启动后再发送
      const retrySend = () => {
        const runningChild = this.processes.get(mcpName);
        if (runningChild && runningChild.stdin) {
          const line = JSON.stringify(message) + "\n";
          childLog.info(`SENDING to MCP stdin: ${JSON.stringify(message)}`);
          runningChild.stdin.write(line);
        } else {
          childLog.error(`SEND FAILED: MCP "${mcpName}" failed to start`);
        }
        this.startingProcesses.delete(mcpName);
      };

      // 延迟发送，等待进程启动
      setTimeout(retrySend, 1000);
      return;
    }

    const line = JSON.stringify(message) + "\n";
    childLog.info(`SENDING to MCP stdin: ${JSON.stringify(message)}`);
    child.stdin.write(line);
  }

  /**
   * 获取正在运行的 MCP 列表
   * @returns MCP 服务名称数组
   */
  getRunningMcps(): string[] {
    return Array.from(this.processes.keys());
  }

  /**
   * 停止所有 MCP 进程
   * 终止所有子进程
   */
  stopAll(): void {
    this.isShuttingDown = true;
    log.info(`Stopping all MCP processes...`);

    for (const [name, child] of this.processes) {
      log.child(name).info(`Stopping MCP process (PID ${child.pid})...`);
      // 关闭 stdin 以确保进程能立即响应 SIGTERM
      child.stdin?.end();
      child.kill("SIGTERM");
    }

    this.processes.clear();
    this.startingProcesses.clear();
    log.info(`All MCP processes stopped`);
  }
}
