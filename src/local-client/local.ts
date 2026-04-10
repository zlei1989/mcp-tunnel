import type { JSONRPCMessage } from "@modelcontextprotocol/client";
import { WebSocket } from "ws";
import { createLogger } from "../shared";
import type { LocalClientConfig } from "../types";
import { McpRunner } from "./mcp-runner";
import {} from "../server/protocol";

// 日志对象
const log = createLogger("Local");

/**
 * 服务端消息类型定义
 * @property type - 消息类型：request(请求), response(响应), error(错误), ping(心跳检测), pong(心跳响应), mcp(MCP协议消息)
 * @property targetMcp - 目标MCP服务名称
 * @property message - JSON-RPC消息内容
 * @property payload - 负载数据
 */
type ServerMessage =
  | {
      type: "request" | "response" | "ping" | "pong" | "mcp";
      targetMcp?: string;
      message?: JSONRPCMessage;
      payload?: JSONRPCMessage;
    }
  | {
      type: "error";
      message: string;
      level?: string;
    };

/**
 * Local 客户端类
 * 负责管理 WebSocket 连接和 MCP 进程生命周期
 * 与远程服务器建立WebSocket连接，并管理本地MCP进程的启动、消息转发和退出处理
 */
export class Local {
  /** WebSocket 连接实例 */
  private ws: WebSocket | null = null;
  /** MCP 进程运行器，管理多个MCP服务的生命周期 */
  private mcpRunner: McpRunner | null = null;
  /** 重连定时器，用于实现自动重连机制 */
  private reconnectTimeout: NodeJS.Timeout | null = null;
  /** 客户端配置信息 */
  private config: LocalClientConfig;
  /** 是否正在关闭，用于防止关闭过程中触发重连 */
  private isShuttingDown = false;

  /**
   * 构造函数
   * @param config - 客户端配置，包含服务器URL、工作区ID和MCP服务配置
   */
  constructor(config: LocalClientConfig) {
    this.config = {
      serverUrl: config.serverUrl + config.workspaceId,
      workspaceId: config.workspaceId,
      mcpServers: config.mcpServers,
    };
  }

  /**
   * 连接到远程服务器
   * 建立WebSocket连接，处理消息收发、自动重连等逻辑
   */
  private connect(): void {
    log.info(`Connecting to ${this.config.serverUrl}...`);

    // 创建WebSocket连接
    this.ws = new WebSocket(this.config.serverUrl);
    log.info(`WebSocket created, waiting for connection...`);

    // 连接成功后的处理
    this.ws.on("open", () => {
      log.info(`WebSocket CONNECTED to server`);

      const registerMsg = {
        type: "register",
        workspaceId: this.config.workspaceId,
        mcps: Object.keys(this.config.mcpServers),
      };
      log.info(`SENDING register message: ${JSON.stringify(registerMsg)}`);
      // 发送注册消息，包含工作区ID和MCP服务列表
      this.ws?.send(JSON.stringify(registerMsg));
    });

    // 处理接收到的服务器消息
    this.ws.on("message", (data) => {
      log.info(`RECEIVED from server: ${data.toString()}`);
      try {
        const parsed = JSON.parse(data.toString()) as ServerMessage;
        log.info(`Parsed message type: ${parsed.type}`);

        // 处理MCP协议消息，转发给MCP进程
        if (parsed.type === "mcp" && parsed.payload) {
          const payload = parsed.payload as JSONRPCMessage & { method: string };
          log.info(`MCP payload: ${JSON.stringify(parsed.payload)}`);
          if (payload.method) {
            // 默认使用第一个MCP服务
            const mcpName = this.config.mcpServers
              ? Object.keys(this.config.mcpServers)[0]
              : "playwright";
            log.info(`Forwarding MCP message to "${mcpName}"`);
            this.mcpRunner?.send(mcpName, payload);
          } else {
            // 响应消息（没有 method 字段），暂时忽略但打印日志
            log.info(
              `Ignored MCP response (no method): ${JSON.stringify(
                parsed.payload,
              )}`,
            );
          }
        }
        // 处理目标MCP的请求消息
        else if (
          parsed.type === "request" &&
          parsed.targetMcp &&
          parsed.message
        ) {
          log.info(
            `Forwarding request to "${parsed.targetMcp}": ${JSON.stringify(
              parsed.message,
            )}`,
          );
          this.mcpRunner?.send(parsed.targetMcp, parsed.message);
        }
        // 处理心跳检测 ping，返回 pong
        else if (parsed.type === "ping") {
          log.info(`Received PING, sending PONG`);
          this.ws?.send(JSON.stringify({ type: "pong" }));
        } else if (parsed.type === "error") {
          parsed?.message && log.error(parsed.message);
          if (parsed.level === "high") {
            process.exit(1);
          }
        } else {
          log.info(`Unhandled message type: ${parsed.type}`);
        }
      } catch (err) {
        log.error(`Message parse error: ${err}`);
      }
    });

    // 连接断开后的自动重连处理
    this.ws.on("close", () => {
      log.info(`WebSocket DISCONNECTED from server`);

      // 如果不是正在关闭状态，则5秒后尝试重连
      if (!this.reconnectTimeout && !this.isShuttingDown) {
        log.info(`Scheduling reconnect in 5000ms...`);
        this.reconnectTimeout = setTimeout(() => {
          this.reconnectTimeout = null;
          this.connect();
        }, 5000);
      }
    });

    // WebSocket 错误处理
    this.ws.on("error", (err) => {
      log.error(`WebSocket ERROR: ${err}`);
    });
  }

  /**
   * 处理 MCP 消息
   * 将MCP进程返回的消息通过WebSocket发送给服务器
   * @param mcpName - MCP服务名称
   * @param message - JSON-RPC消息内容
   */
  private handleMcpMessage = (
    mcpName: string,
    message: JSONRPCMessage,
  ): void => {
    const childLog = log.child(mcpName);
    childLog.info(`handleMcpMessage called with: ${JSON.stringify(message)}`);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const payload = JSON.stringify({
        type: "mcp",
        originMcp: mcpName,
        payload: message,
      });
      childLog.info(`SENDING to server: ${payload}`);
      this.ws.send(payload);
    } else {
      childLog.error(
        `Cannot send - WebSocket not OPEN (state: ${this.ws?.readyState})`,
      );
    }
  };

  /**
   * 处理 MCP 进程退出
   * 当MCP进程退出时，通知服务器该MCP进程的状态
   * @param mcpName - MCP服务名称
   * @param code - 进程退出码
   * @param signal - 退出信号
   */
  private handleMcpExit = (
    mcpName: string,
    code: number | null,
    signal: string,
  ): void => {
    const childLog = log.child(mcpName);
    childLog.info(`handleMcpExit called - code: ${code}, signal: ${signal}`);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const payload = JSON.stringify({
        type: "mcp_exit",
        mcpName,
        code,
        signal,
      });
      childLog.info(`SENDING mcp_exit to server: ${payload}`);
      this.ws.send(payload);
    } else {
      childLog.error(
        `Cannot send mcp_exit - WebSocket not OPEN (state: ${this.ws?.readyState})`,
      );
    }
  };

  /**
   * 关闭所有连接和进程
   * 清理定时器、停止MCP进程、关闭WebSocket连接
   */
  public close(): void {
    log.info(`close() called - shutting down...`);

    // 清除重连定时器
    if (this.reconnectTimeout) {
      log.info(`Clearing reconnect timeout`);
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    // 停止所有MCP进程
    log.info(`Stopping all MCP runners...`);
    this.mcpRunner?.stopAll();

    // 关闭WebSocket连接
    if (this.ws) {
      log.info(`Closing WebSocket connection...`);
      this.ws.close();
      this.ws = null;
      log.info(`WebSocket closed`);
    }
    log.info(`close() completed`);
  }

  /**
   * 运行 Local 客户端
   * 启动MCP进程、建立WebSocket连接、注册进程事件
   */
  public run(): void {
    log.info(`============================================`);
    log.info(`Starting Local Client`);
    log.info(`Workspace ID: ${this.config.workspaceId}`);
    log.info(`Server URL: ${this.config.serverUrl}`);
    log.info(`MCP Servers: ${Object.keys(this.config.mcpServers).join(", ")}`);
    log.info(`============================================`);

    log.info(`Creating McpRunner...`);
    this.mcpRunner = new McpRunner(
      this.config.mcpServers,
      this.handleMcpMessage,
    );
    log.info(`Setting exit handler...`);
    this.mcpRunner.setExitHandler(this.handleMcpExit);
    log.info(`Starting all MCP processes...`);
    this.mcpRunner.startAll();

    log.info(`Establishing WebSocket connection...`);
    this.connect();
    log.info(`run() completed - Local Client is running`);
  }
}
