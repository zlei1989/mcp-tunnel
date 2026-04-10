import { WebSocket } from "ws";
import type { McpConfig } from "../types";
import { createLogger } from "../shared";
import type { BaseServer } from "./base-server";

const log = createLogger("Monitor");

/**
 * MCP 通知消息格式 - 连接状态更新
 */
export interface ConnectionsUpdatedParams {
  [workspaceId: string]: {
    /** 远程客户端连接列表 */
    remoteClients: Array<{
      ip: string;
      port: number;
      targetMcp: string;
    }>;
    /** 本地客户端信息 */
    localClient?: {
      ip: string;
      port: number;
      /** MCP 服务配置映射表 */
      mcpServers: Record<string, McpConfig>;
    };
  };
}

export interface ConnectionsUpdatedNotification {
  jsonrpc: "2.0";
  method: "notifications/connections/updated";
  params: ConnectionsUpdatedParams;
}

/**
 * MonitorManager - 监控客户端管理器
 *
 * 职责：
 * - 管理监控客户端会话
 * - 构建连接状态快照
 * - 向监控客户端广播消息
 *
 * 监控客户端通过发送 type="stat" 消息来订阅连接状态更新。
 * 当连接状态发生变化时（如客户端连接/断开），会主动推送更新。
 *
 * @example
 * ```typescript
 * const monitorManager = new MonitorManager(server);
 * // 客户端发送 { type: "stat" } 后会被添加到监控列表
 * monitorManager.addMonitor(socket);
 * // 广播当前连接状态
 * monitorManager.broadcastConnectionStatus();
 * ```
 */
export class MonitorManager {
  /**
   * 监控客户端会话列表
   * @internal
   */
  private monitorSessions: Set<WebSocket> = new Set();

  /**
   * 创建监控管理器实例
   * @param server - BaseServer 实例，用于发送消息和访问服务器状态
   */
  constructor(private server: BaseServer) {}

  /**
   * 添加监控客户端
   *
   * 将 WebSocket 连接添加到监控列表，接收后续的连接状态更新。
   *
   * @param socket - 监控客户端的 WebSocket 连接
   * @returns void
   */
  public addMonitor(socket: WebSocket): void {
    this.monitorSessions.add(socket);
    log.info(`Monitor client added, total: ${this.monitorSessions.size}`);
  }

  /**
   * 移除监控客户端
   *
   * 从监控列表中移除指定的 WebSocket 连接。
   *
   * @param socket - 要移除的监控客户端连接
   * @returns void
   */
  public removeMonitor(socket: WebSocket): void {
    this.monitorSessions.delete(socket);
    log.info(`Monitor client removed, total: ${this.monitorSessions.size}`);
  }

  /**
   * 检查是否为监控客户端
   *
   * 判断指定的 WebSocket 连接是否在监控列表中。
   *
   * @param socket - 要检查的 WebSocket 连接
   * @returns boolean - 如果是监控客户端返回 true，否则返回 false
   */
  public isMonitor(socket: WebSocket): boolean {
    return this.monitorSessions.has(socket);
  }

  /**
   * 构建当前所有连接状态
   *
   * 遍历服务器的所有会话和路由信息，生成完整的连接状态快照。
   * 包含每个工作区的本地客户端和远程客户端信息。
   * 如果指定了 workspaceId，则只返回该工作区的连接状态。
   *
   * @param workspaceId - 可选的工作区ID，用于过滤连接状态
   * @returns ConnectionsUpdatedNotification - MCP 通知格式的连接状态
   *
   * @example
   * ```typescript
   * // 获取所有连接状态
   * buildConnectionStatus();
   * // 获取指定工作区的连接状态
   * buildConnectionStatus("ws-1");
   * ```
   */
  public buildConnectionStatus(
    workspaceId?: string,
  ): ConnectionsUpdatedNotification {
    const result: ConnectionsUpdatedParams = {};

    // 收集所有工作区 ID（如果未指定 workspaceId，则收集所有）
    const workspaceIds = workspaceId
      ? [workspaceId]
      : Array.from(this.server.routeMap.keys());

    for (const wsId of workspaceIds) {
      const workspaceClients = this.server.routeMap.get(wsId);
      if (!workspaceClients) {
        continue;
      }

      const remoteClients: ConnectionsUpdatedParams[string]["remoteClients"] =
        [];

      for (const [mcp, localSocket] of workspaceClients) {
        // 获取本地客户端地址
        const localIp = (localSocket as WebSocket & { remoteAddress?: string }).remoteAddress || "";
        const localPort = (localSocket as WebSocket & { remotePort?: number }).remotePort || 0;

        // 查找该 MCP 对应的远程客户端
        for (const [remoteSocket, remoteSession] of this.server
          .clientSessions) {
          if (
            remoteSession.type === "remote" &&
            remoteSession.workspaceId === wsId &&
            remoteSession.targetMcp === mcp
          ) {
            remoteClients.push({
              ip: (remoteSocket as WebSocket & { remoteAddress?: string }).remoteAddress || "",
              port: (remoteSocket as WebSocket & { remotePort?: number }).remotePort || 0,
              targetMcp: mcp,
            });
          }
        }

        // 设置本地客户端信息（每个 MCP 名称对应一个本地客户端）
        // mcps 存储 MCP 服务名称列表
        const mcps = Array.from(workspaceClients.keys());
        result[wsId] = {
          remoteClients,
          localClient: {
            ip: localIp,
            port: localPort,
            mcpServers: Object.fromEntries(
              mcps.map((m) => [m, { command: "", args: [] }]),
            ),
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      method: "notifications/connections/updated",
      params: result,
    };
  }

  /**
   * 广播消息到所有监控客户端
   *
   * 向所有当前连接的监控客户端发送指定消息。
   * 只发送给状态为 OPEN 的连接。
   *
   * @param message - 要广播的消息
   * @returns void
   */
  public broadcast(message: ConnectionsUpdatedNotification): void {
    let count = 0;
    for (const socket of this.monitorSessions) {
      if (socket.readyState === WebSocket.OPEN) {
        const mcpMessage = {
          type: "mcp" as const,
          payload: message,
        };
        this.server.send(socket, mcpMessage);
        count++;
      }
    }
    if (count > 0) {
      log.info(`Broadcasted to ${count} monitor clients`);
    }
  }

  /**
   * 广播连接状态到所有监控客户端
   *
   * 构建当前连接状态快照并广播给所有监控客户端。
   * 通常在连接状态变化时调用（如客户端连接/断开）。
   *
   * @returns void
   */
  public broadcastConnectionStatus(): void {
    const statMessage = this.buildConnectionStatus();
    this.broadcast(statMessage);
  }

  /**
   * 获取监控客户端数量
   *
   * 返回当前连接的监控客户端数量。
   *
   * @returns number - 监控客户端数量
   */
  public getMonitorCount(): number {
    return this.monitorSessions.size;
  }
}
