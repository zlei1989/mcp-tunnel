import { WebSocket } from "ws";
import type { ClientSession } from "../types";
import type {
  ConnectMessage,
  ErrorMessage,
  McpExitMessage,
  McpMessage,
  RegisterMessage,
} from "./protocol";
import { createLogger } from "../shared";
import type { BaseServer } from "./base-server";

const log = createLogger("Handlers");

/**
 * ServerHandlers - 业务逻辑处理器类
 *
 * 包含所有业务消息的处理逻辑：
 * - register: 本地客户端注册
 * - connect: 远程客户端连接
 * - mcp: MCP 协议消息转发
 * - mcp_exit: MCP 进程退出
 *
 * 构造时传入 BaseServer 实例。Monitor 相关操作由 Server 直接调用。
 *
 * @example
 * ```typescript
 * const server = new BaseServer(config);
 * const handlers = new ServerHandlers(server);
 * ```
 */
export class ServerHandlers {
  /**
   * 创建业务逻辑处理器
   * @param server - BaseServer 实例，用于访问服务器核心功能（clientSessions、routeMap、pendingRequests 等）
   */
  constructor(private server: BaseServer) {}

  /**
   * 处理 ping 心跳请求
   *
   * 用于保持连接活跃，接收客户端的 ping 请求后返回 pong 响应。
   *
   * @param socket - 发送 ping 请求的 WebSocket 连接
   * @returns void
   */
  handlePing(socket: WebSocket): void {
    this.server.send(socket, { type: "pong" });
  }

  /**
   * 处理本地客户端注册
   *
   * 本地客户端连接服务器时需要注册其工作区ID和提供的MCP服务列表。
   * 如果同一工作区已有其他本地客户端连接，新客户端会替代旧客户端。
   *
   * @param socket - 本地客户端的 WebSocket 连接
   * @param message - 注册消息，包含 workspaceId 和 mcps 数组
   * @returns void
   *
   * @example
   * ```typescript
   * // 注册消息格式
   * {
   *   type: "register",
   *   workspaceId: "workspace-123",
   *   mcps: ["mcp-server-1", "mcp-server-2"]
   * }
   * ```
   */
  handleRegister(socket: WebSocket, message: RegisterMessage): void {
    const session: ClientSession = {
      type: "local",
      workspaceId: message.workspaceId,
      socket,
      ip: (socket as WebSocket & { remoteAddress?: string }).remoteAddress,
      port: (socket as WebSocket & { remotePort?: number }).remotePort,
      registeredAt: Date.now(),
    };

    this.server.clientSessions.set(socket, session);

    if (!this.server.routeMap.has(message.workspaceId)) {
      this.server.routeMap.set(message.workspaceId, new Map());
    }

    const workspaceClients = this.server.routeMap.get(message.workspaceId)!;
    for (const mcp of message.mcps) {
      const existingSocket = workspaceClients.get(mcp);
      if (existingSocket && existingSocket !== socket) {
        log.info(
          `Replacing existing local client for workspace=${message.workspaceId}, mcp=${mcp}`,
        );
        this.server.send(existingSocket, {
          type: "error",
          code: 1003,
          message: "Replaced by another local client",
          level: "high",
        } as ErrorMessage);
        existingSocket.close();
        existingSocket.removeAllListeners("close");
        existingSocket.removeAllListeners("error");
        this.server.clientSessions.delete(existingSocket);
      }
      workspaceClients.set(mcp, socket);
      log.info(
        `Registered MCP service: workspace=${message.workspaceId}, mcp=${mcp}`,
      );
    }

    log.info(
      `Local client registered: workspace=${
        message.workspaceId
      }, mcps=${message.mcps.join(", ")}`,
    );

    log.info(`Sending ack to local client: workspace=${message.workspaceId}`);
    this.server.send(socket, { type: "ack" });
  }

  /**
   * 处理远程客户端连接
   *
   * 远程客户端通过指定工作区ID和目标MCP服务来建立连接。
   * 服务器会验证对应的工作区和MCP服务是否存在且可用。
   *
   * @param socket - 远程客户端的 WebSocket 连接
   * @param message - 连接消息，包含 workspaceId 和 targetMcp
   * @returns void
   *
   * @example
   * ```typescript
   * // 连接消息格式
   * {
   *   type: "connect",
   *   workspaceId: "workspace-123",
   *   targetMcp: "mcp-server-1"
   * }
   * ```
   */
  handleConnect(socket: WebSocket, message: ConnectMessage): void {
    const { workspaceId, targetMcp } = message;

    const workspaceClients = this.server.routeMap.get(workspaceId);
    if (!workspaceClients) {
      this.server.sendError(
        socket,
        404,
        `No local client found, Please run "npx -y mcp-tunnel --workspace-id ${workspaceId}" in your local sandbox`,
        "high",
      );
      return;
    }

    const localSocket = workspaceClients.get(targetMcp);
    if (!localSocket) {
      this.server.sendError(
        socket,
        404,
        `No MCP server found for workspace: ${workspaceId}, target: ${targetMcp}`,
      );
      return;
    }

    // Check for duplicate remote connection with same workspaceId + targetMcp
    const existing = this.server.getClientSessionByRemote(
      workspaceId,
      targetMcp,
    );
    if (existing && existing[0] !== socket) {
      const [existingSocket, _existingSession] = existing;
      log.info(
        `Duplicate remote connection detected for workspace=${workspaceId}, targetMcp=${targetMcp}, closing existing remote`,
      );
      this.server.send(existingSocket, {
        type: "error",
        code: 1003,
        message:
          "Another remote client connected to the same workspace and MCP",
        level: "high",
      } as ErrorMessage);
      existingSocket.close();
      existingSocket.removeAllListeners("close");
      existingSocket.removeAllListeners("error");
      this.server.clientSessions.delete(existingSocket);
    }

    const session: ClientSession = {
      type: "remote",
      workspaceId,
      targetMcp,
      socket,
      ip: (socket as WebSocket & { remoteAddress?: string }).remoteAddress,
      port: (socket as WebSocket & { remotePort?: number }).remotePort,
      registeredAt: Date.now(),
    };

    this.server.clientSessions.set(socket, session);

    log.info(
      `Remote client connected: workspace=${workspaceId}, targetMcp=${targetMcp}`,
    );

    log.info(
      `Sending ack to remote client: workspace=${workspaceId}, targetMcp=${targetMcp}`,
    );
    this.server.send(socket, { type: "ack" });
  }

  /**
   * 处理MCP消息转发
   *
   * 负责远程客户端与本地客户端之间的MCP协议消息双向转发：
   * - 远程客户端 -> 本地客户端：直接转发请求
   * - 本地客户端 -> 远程客户端：根据requestId路由到对应的远程客户端
   *
   * @param socket - 发送消息的 WebSocket 连接（可能是远程或本地客户端）
   * @param message - MCP 消息，包含 payload
   * @returns void
   * @requires socket 必须在 clientSessions 中存在有效的会话
   */
  handleMcp(socket: WebSocket, message: McpMessage): void {
    const session = this.server.clientSessions.get(socket);
    if (!session) {
      this.server.sendError(socket, 401, "Not authenticated");
      return;
    }

    const payload = message.payload as Record<string, unknown>;
    const requestId = payload.id as string | undefined;

    if (session.type === "remote") {
      const localSocket = this.server.routeMap
        .get(session.workspaceId!)
        ?.get(session.targetMcp!);

      if (!localSocket) {
        this.server.sendError(socket, 404, "Local client not found");
        return;
      }

      if (requestId) {
        this.server.pendingRequests.set(requestId, {
          remoteSocket: socket,
          timestamp: Date.now(),
        });
      }

      log.info(
        `MCP request received from remote client: workspace=${session.workspaceId}, targetMcp=${session.targetMcp}, requestId=${requestId}`,
      );

      log.info(
        `Forwarding MCP request to local client: requestId=${requestId}`,
      );
      this.server.send(localSocket, message);
      log.info(`MCP request forwarded to local client: requestId=${requestId}`);
    } else if (session.type === "local") {
      if (requestId) {
        const pending = this.server.pendingRequests.get(requestId);
        if (!pending) {
          log.info(
            `MCP response: requestId=${requestId} not found in pending, broadcasting`,
          );
          return;
        }
        this.server.pendingRequests.delete(requestId);
        if (pending.remoteSocket.readyState === WebSocket.OPEN) {
          log.info(
            `MCP response received: requestId=${requestId}, forwarding to remote client`,
          );
          this.server.send(pending.remoteSocket, message);
          log.info(`MCP response forwarded: requestId=${requestId}`);
        } else {
          log.info(
            `MCP response: requestId=${requestId}, but remote socket is closed, broadcasting`,
          );
        }
        return;
      }
      // Notifications (no requestId): route by originMcp
      // Local 客户端发送时会带上 originMcp 字段，标识消息来自哪个 MCP
      const remote = this.server.getClientSessionByRemote(
        session.workspaceId!,
        message.originMcp!,
      );
      if (remote && remote[0].readyState === WebSocket.OPEN) {
        this.server.send(remote[0], message);
      }
    }
  }

  /**
   * 处理MCP进程退出
   *
   * 当本地客户端报告某个MCP进程退出时，通知所有连接该MCP的远程客户端。
   *
   * @param socket - 发送退出消息的本地客户端连接
   * @param message - 退出消息，包含 mcpName、code、signal
   * @returns void
   * @requires socket 必须是本地客户端会话
   */
  handleMcpExit(socket: WebSocket, message: McpExitMessage): void {
    const session = this.server.clientSessions.get(socket);
    if (!session || session.type !== "local") {
      return;
    }

    log.info(
      `MCP exit: workspace=${session.workspaceId}, mcpName=${message.mcpName}, code=${message.code}, signal=${message.signal}`,
    );

    const mcpExitMsg: McpExitMessage = {
      type: "mcp_exit",
      mcpName: message.mcpName,
      code: message.code,
      signal: message.signal,
    };

    log.info(
      `Broadcasting MCP exit to remote clients: workspace=${session.workspaceId}, mcpName=${message.mcpName}, code=${message.code}, signal=${message.signal}`,
    );
    for (const [remoteSocket, remoteSession] of this.server.clientSessions) {
      if (
        remoteSession.type === "remote" &&
        remoteSession.workspaceId === session.workspaceId
      ) {
        if (remoteSocket.readyState === WebSocket.OPEN) {
          log.info(
            `Sending MCP exit to remote client: workspace=${session.workspaceId}, mcpName=${message.mcpName}`,
          );
          this.server.send(remoteSocket, mcpExitMsg);
        }
      }
    }
  }

  /**
   * 处理本地客户端断开
   *
   * 当本地客户端断开连接时：
   * 1. 清理该客户端的所有路由映射
   * 2. 通知所有相关的远程客户端MCP服务不可用
   * 3. 清理该客户端关联的待处理请求
   *
   * @param socket - 断开的本地客户端连接
   * @param session - 客户端会话信息
   * @returns void
   */
  handleLocalDisconnect(socket: WebSocket, session: ClientSession): void {
    if (session.type !== "local") {
      return;
    }

    const workspaceClients = this.server.routeMap.get(session.workspaceId!);
    if (workspaceClients) {
      for (const [mcp, sock] of workspaceClients) {
        if (sock === socket) {
          workspaceClients.delete(mcp);
          log.info(
            `Removed MCP route: workspace=${session.workspaceId}, mcp=${mcp}`,
          );
        }
      }
      if (workspaceClients.size === 0) {
        this.server.routeMap.delete(session.workspaceId!);
        log.info(`Removed workspace route: workspace=${session.workspaceId}`);
      }
    }

    log.info(`Closing remote clients for workspace=${session.workspaceId}`);
    for (const [remoteSocket, remoteSession] of this.server.clientSessions) {
      if (
        remoteSession.type === "remote" &&
        remoteSession.workspaceId === session.workspaceId
      ) {
        log.info(
          `Sending mcp_exit and closing remote client: workspace=${session.workspaceId}, targetMcp=${remoteSession.targetMcp}`,
        );
        this.server.send(remoteSocket, {
          type: "mcp_exit",
          mcpName: remoteSession.targetMcp!,
          code: null,
          signal: "local_disconnected",
        } as McpExitMessage);
        remoteSocket.close();
      }
    }

    let cleanedRequests = 0;
    for (const [requestId, pending] of this.server.pendingRequests) {
      if (pending.remoteSocket === socket) {
        this.server.pendingRequests.delete(requestId);
        cleanedRequests++;
      }
    }
    if (cleanedRequests > 0) {
      log.info(
        `Cleaned ${cleanedRequests} pending requests for disconnected socket`,
      );
    }
  }

  /**
   * 广播消息到所有远程客户端
   *
   * 将消息广播到指定工作区的所有远程客户端。用于本地客户端的响应分发。
   *
   * @param workspaceId - 目标工作区ID
   * @param message - 要广播的 MCP 消息
   * @returns void
   */
  protected broadcastToRemoteClients(
    workspaceId: string,
    message: McpMessage,
  ): void {
    log.info(
      `Broadcasting message to remote clients: workspace=${workspaceId}, type=${message.type}`,
    );
    let count = 0;
    for (const [socket, session] of this.server.clientSessions) {
      if (session.type === "remote" && session.workspaceId === workspaceId) {
        if (socket.readyState === WebSocket.OPEN) {
          this.server.send(socket, message);
          count++;
        }
      }
    }
    log.info(
      `Broadcasted to ${count} remote clients: workspace=${workspaceId}`,
    );
  }
}
