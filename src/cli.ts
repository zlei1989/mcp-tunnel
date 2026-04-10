import { cac } from "cac";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Local, Remote, Server } from "./sdk";
import { createLogger } from "./shared";
import type { LocalClientConfig } from "./types";

/**
 * MCP Tunnel - 入口文件
 * 支持三种运行模式：
 * - server: 服务端模式，监听端口接收客户端连接
 * - local: 本地客户端模式，连接服务器并处理本地MCP请求
 * - remote: 远程客户端模式，通过服务器中转处理远程MCP请求
 */

// 日志对象
const log = createLogger("CLI");

// 默认配置
const DEFAULT_CONFIG = {
  // 连接主机
  serverUrl: "wss://ordojs-dev.jd.com/mcp-tunnel/",
  // 支持能力
  mcpServers: {
    playwright: {
      command: "npx",
      args: ["-y", "@playwright/mcp@latest"],
    },
  },
};

// 初始化命令行工具
const cli = cac("mcp-tunnel");

/**
 * server 命令
 * 作为服务器运行，接受客户端连接
 */
cli
  .command("server", "Run as server mode")
  .option("--port <port>", "Port to listen on", { default: 8080 })
  .option("--host <host>", "Host to bind to", { default: "0.0.0.0" })
  .action((options) => {
    const server = new Server(options);
    setupSignalHandlers(server);
  });

/**
 * local 命令
 * 作为本地客户端运行，连接远程服务器
 */
cli
  .command("", "Run as local client mode")
  .alias("local")
  .option("--workspace-id <id>", "Workspace ID (required)")
  .option("--server-url <url>", "Server URL", {
    default: DEFAULT_CONFIG.serverUrl,
  })
  .option("--config <path>", "Config file path")
  .action((options) => {
    if (!options.workspaceId) {
      log.error("Error: --workspace-id is required in local mode");
      process.exit(1);
    }
    let cfg: Partial<LocalClientConfig> = {
      workspaceId: options.workspaceId,
      serverUrl: options.serverUrl,
      mcpServers: undefined,
    };
    const filename = "settings.json";
    let path = options.config || filename;
    if (!existsSync(path)) {
      path = join(homedir(), ".mcp-tunnel", filename);
    }
    if (existsSync(path)) {
      try {
        log.info(`Loading config from ${path}`);
        const content = readFileSync(path, "utf-8");
        cfg = JSON.parse(content) as any;
      } catch (err) {
        log.error(`Failed to read config file: ${path}`);
        process.exit(1);
      }
    }
    const client = new Local({
      workspaceId: options.workspaceId || cfg?.workspaceId,
      serverUrl:
        options.serverUrl || cfg?.serverUrl || DEFAULT_CONFIG.serverUrl,
      mcpServers: cfg?.mcpServers || DEFAULT_CONFIG.mcpServers,
    });
    client.run();
    setupSignalHandlers(client);
  });

/**
 * remote 命令
 * 作为远程客户端运行，与远程服务器通信
 */
cli
  .command("remote", "Run as remote client mode")
  .option("--server-url <url>", "Server URL", {
    default: DEFAULT_CONFIG.serverUrl,
  })
  .option("--workspace-id <id>", "Workspace ID (required)")
  .option("--target-mcp <name>", "Target MCP (required)")
  .action((options) => {
    if (!options.workspaceId) {
      log.error("Error: --workspace-id is required in remote mode");
      process.exit(1);
    }
    if (!options.targetMcp) {
      log.error("Error: --target-mcp is required in remote mode");
      process.exit(1);
    }
    const client = new Remote(options);
    setupSignalHandlers(client);
    client.run();
  });

cli.help();

// 解析命令行参数
cli.parse();

/**
 * 为服务设置信号处理器，捕获进程终止信号并优雅关闭服务
 * @param service - Remote 或 Server 实例
 */
function setupSignalHandlers(service: Local | Remote | Server) {
  const shutdown = async () => {
    log.info("Shutting down...");
    await service.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("SIGHUP", shutdown);
  process.on("SIGQUIT", shutdown);
  process.on("SIGABRT", shutdown);

  process.on("uncaughtException", (err) => {
    log.error("Uncaught exception:", err);
    shutdown();
  });

  process.on("unhandledRejection", (reason) => {
    log.error("Unhandled rejection:", reason);
    shutdown();
  });
}
