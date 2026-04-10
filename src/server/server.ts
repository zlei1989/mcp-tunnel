import type { WebSocket } from "ws";
import type { ClientSession, ServerConfig } from "../types";
import type {
  BaseMessage,
  ConnectMessage,
  McpExitMessage,
  McpMessage,
  RegisterMessage,
} from "./protocol";
import { BaseServer } from "./base-server";
import { ServerHandlers } from "./handlers";
import { MonitorManager } from "./monitor";

/**
 * Server - 消息转发中心（Hub）
 *
 * 架构说明：
 * 本服务器作为本地客户端和远程客户端之间的消息转发中枢，
 * 采用 WebSocket 协议进行双向通信。
 *
 * 继承自 BaseServer，业务逻辑委托给 ServerHandlers 处理。
 *
 * 工作流程：
 * 1. 本地客户端（local-client）连接到服务器，注册其工作区ID和提供的MCP服务
 * 2. 远程客户端（remote-client）连接到服务器，请求连接到特定工作区的特定MCP
 * 3. 服务器将远程客户端的MCP请求转发给对应的本地客户端
 * 4. 本地客户端处理请求后，将响应返回给服务器
 * 5. 服务器根据请求ID将响应路由回发送请求的远程客户端
 *
 * 消息类型：
 * - register: 本地客户端注册消息
 * - connect: 远程客户端连接消息
 * - ping/pong: 心跳检测
 * - mcp: MCP协议消息
 * - ack: 确认消息
 * - error: 错误消息
 * - stat: 连接状态监控
 */
export class Server extends BaseServer {
  private monitorManager: MonitorManager;
  private handlers: ServerHandlers;

  /**
   * 创建服务器实例
   * @param config - 服务器配置，包含 port 和 host 等
   */
  constructor(config: ServerConfig) {
    super(config);

    // 创建监控管理器
    this.monitorManager = new MonitorManager(this);

    // 创建业务处理器
    this.handlers = new ServerHandlers(this);
  }

  /**
   * 消息处理钩子
   *
   * 继承自 BaseServer，在接收到消息时调用。
   * 根据消息类型分发到不同的业务处理器处理。
   *
   * @param socket - 发送消息的 WebSocket 连接
   * @param message - 接收到的消息
   * @returns boolean - 返回 true 表示消息已处理，false 表示未处理
   */
  protected handleMessageHook(
    socket: WebSocket,
    message: BaseMessage,
  ): boolean {
    switch (message.type) {
      case "register":
        this.handlers.handleRegister(socket, message as RegisterMessage);
        // 广播连接状态变化
        this.monitorManager.broadcastConnectionStatus();
        return true;
      case "connect":
        this.handlers.handleConnect(socket, message as ConnectMessage);
        // 广播连接状态变化
        this.monitorManager.broadcastConnectionStatus();
        return true;
      case "ping":
        this.handlers.handlePing(socket);
        return true;
      case "mcp":
        this.handlers.handleMcp(socket, message as McpMessage);
        return true;
      case "mcp_exit":
        this.handlers.handleMcpExit(socket, message as McpExitMessage);
        return true;
      case "stat":
        this.monitorManager.addMonitor(socket);
        this.monitorManager.broadcast(
          this.monitorManager.buildConnectionStatus(
            (message as { workspaceId?: string }).workspaceId,
          ),
        );
        this.send(socket, { type: "ack" });
        return true;
      default:
        return false;
    }
  }

  /**
   * 断开连接钩子
   *
   * 继承自 BaseServer，在客户端断开连接时调用。
   * 处理监控客户端、本地客户端和远程客户端的断开逻辑。
   *
   * @param socket - 断开的 WebSocket 连接
   * @param session - 客户端会话信息
   * @returns void
   */
  protected disconnectHook(socket: WebSocket, session: ClientSession): void {
    if (this.monitorManager.isMonitor(socket)) {
      this.monitorManager.removeMonitor(socket);
      return;
    }

    if (session.type === "local") {
      this.handlers.handleLocalDisconnect(socket, session);
      // 广播连接状态变化
      this.monitorManager.broadcastConnectionStatus();
      return;
    }

    if (session.type === "remote") {
      // 广播连接状态变化
      this.monitorManager.broadcastConnectionStatus();
    }
  }
}
