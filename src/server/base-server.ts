import { WebSocket, WebSocketServer } from "ws";
import { createLogger } from "../shared";
import type { ClientSession, ServerConfig } from "../types";
import type { BaseMessage, ErrorMessage } from "./protocol";

// 日志对象
const log = createLogger("Server");

/**
 * 待处理的请求
 * 用于跟踪从远程客户端发送的请求，以便将响应正确路由回原客户端
 */
interface PendingRequest {
  remoteSocket: WebSocket; // 发送请求的远程客户端套接字
  timestamp: number; // 请求发送时的时间戳，用于超时检测
}

/**
 * BaseServer - WebSocket 服务器基础类
 *
 * 职责：
 * - WebSocket 连接管理
 * - 客户端会话管理
 * - 消息收发
 * - 心跳检测
 * - 资源清理
 *
 * 不直接处理业务逻辑，由子类或组合的 handlers 处理
 */
export abstract class BaseServer extends WebSocketServer {
  /**
   * 客户端会话映射
   * Key: WebSocket连接
   * Value: 客户端会话信息
   */
  public clientSessions: Map<WebSocket, ClientSession> = new Map();

  /**
   * 路由映射表
   * 外层Map: 工作区ID -> 内层Map
   * 内层Map: MCP服务名 -> WebSocket连接（本地客户端）
   * 用于根据工作区和MCP名称快速查找目标客户端
   */
  public routeMap: Map<string, Map<string, WebSocket>> = new Map();

  /**
   * 待处理请求映射
   * Key: 请求ID
   * Value: 待处理请求信息
   * 用于将MCP响应正确路由回发送请求的远程客户端
   */
  public pendingRequests: Map<string, PendingRequest> = new Map();

  /**
   * 心跳定时器引用
   */
  private heartbeatTimer: NodeJS.Timeout | null = null;

  /**
   * 清理定时器引用
   */
  private cleanupTimer: NodeJS.Timeout | null = null;

  /**
   * 心跳检测间隔（毫秒）
   * 默认30秒
   */
  protected readonly HEARTBEAT_INTERVAL = 30000;

  /**
   * 请求超时时间（毫秒）
   * 默认60秒，超过此时间未收到响应的请求将被清理
   */
  protected readonly REQUEST_TIMEOUT = 60000;

  /**
   * 构造函数
   * @param config 服务器配置，包含端口和主机地址
   */
  constructor(config: ServerConfig) {
    super({ port: config.port, host: config.host });
    this.setup();
  }

  /**
   * 初始化设置
   * 设置WebSocket服务器的事件处理
   */
  private setup(): void {
    // 监听新的WebSocket连接
    this.on("connection", (socket: WebSocket, req) => {
      const remoteAddress = req.socket.remoteAddress;
      const remotePort = req.socket.remotePort;
      log.info(
        `New connection from ${remoteAddress}:${remotePort}`,
      );
      this.handleConnection(socket, remoteAddress, remotePort);
    });

    // 启动心跳检测
    this.startHeartbeat();
    // 启动待处理请求清理定时器
    this.cleanupPendingRequests();

    log.info("Hub started");
  }

  /**
   * 处理新的WebSocket连接
   * 为每个连接设置消息、关闭、错误和心跳响应的事件监听器
   * @param socket 新建立的WebSocket连接
   */
  protected handleConnection(
    socket: WebSocket,
    remoteAddress?: string,
    remotePort?: number,
  ): void {
    log.info(`WebSocket connection established, waiting for messages...`);
    // 将地址信息保存到 socket 上，供后续使用
    (socket as WebSocket & { remoteAddress?: string; remotePort?: number }).remoteAddress = remoteAddress;
    (socket as WebSocket & { remoteAddress?: string; remotePort?: number }).remotePort = remotePort;

    // 监听消息事件
    socket.on("message", (data) => {
      log.info(`Received raw data, length=${data.toString().length} bytes`);
      try {
        const message = JSON.parse(data.toString()) as BaseMessage;
        log.info(`Message parsed successfully, type=${message.type}`);
        this.handleMessage(socket, message);
      } catch (error) {
        const err = error as Error;
        log.error(`Failed to parse message: ${err.message}`);
        this.sendError(socket, 400, "Invalid JSON");
      }
    });

    // 监听连接关闭事件
    socket.on("close", (code, reason) => {
      log.info(
        `Connection closed, code=${code}, reason=${reason.toString() || "none"}`,
      );
      this.handleDisconnect(socket);
    });

    // 监听错误事件
    socket.on("error", (error) => {
      log.error(`Connection error: ${error.message}`);
    });

    // 监听心跳响应
    socket.on("pong", () => {
      // 收到心跳响应，表示连接仍然存活
      log.info(`Received pong from client`);
    });
  }

  /**
   * 处理接收到的消息
   * 子类可以实现 handleMessageHook 来扩展消息处理
   * @param socket 消息来源的WebSocket连接
   * @param message 接收到的消息对象
   */
  protected handleMessage(socket: WebSocket, message: BaseMessage): void {
    log.info(
      `Handling message: type=${message.type}, full=${JSON.stringify(message)}`,
    );

    // 调用钩子，允许子类处理特定消息类型
    const handled = this.handleMessageHook(socket, message);
    if (handled) {
      return;
    }

    // 未知消息类型
    this.sendError(
      socket,
      400,
      `Unknown message type: ${(message as BaseMessage).type}`,
    );
  }

  /**
   * 消息处理钩子
   * 子类实现此方法来处理特定的消息类型
   * @param socket 消息来源的WebSocket连接
   * @param message 接收到的消息对象
   * @returns 是否已处理该消息
   */
  protected handleMessageHook(
    _socket: WebSocket,
    _message: BaseMessage,
  ): boolean {
    // 默认不处理任何消息
    return false;
  }

  /**
   * 处理客户端断开连接
   * 子类可以实现 disconnectHook 来扩展断开处理
   * @param socket 断开的WebSocket连接
   */
  protected handleDisconnect(socket: WebSocket): void {
    const session = this.clientSessions.get(socket);
    if (!session) {
      log.info(`Disconnect: no session found for socket`);
      return;
    }

    log.info(
      `Client disconnecting: type=${session.type}, workspace=${session.workspaceId}`,
    );

    // 从会话映射中移除
    this.clientSessions.delete(socket);

    // 调用断开钩子
    this.disconnectHook(socket, session);

    log.info(
      (session.type == "local" ? "Local" : `Remote`) +
        ` Client disconnected: workspace=${session.workspaceId}` +
        (session.type == "local" ? "" : `, targetMcp=${session.targetMcp}`),
    );
  }

  /**
   * 断开连接钩子
   * 子类实现此方法来处理特定类型客户端的断开
   */
  protected disconnectHook(_socket: WebSocket, _session: ClientSession): void {
    // 默认空实现
  }

  /**
   * 发送消息到客户端
   * @param socket 目标WebSocket连接
   * @param message 要发送的消息
   */
  public send(socket: WebSocket, message: BaseMessage | ErrorMessage): void {
    if (socket.readyState === WebSocket.OPEN) {
      const jsonMsg = JSON.stringify(message);
      log.info(
        `Sending message: type=${message.type}, length=${jsonMsg.length}, content=${jsonMsg}`,
      );
      socket.send(jsonMsg);
    } else {
      log.info(
        `Cannot send message: socket not open, type=${message.type}, readyState=${socket.readyState}`,
      );
    }
  }

  /**
   * 发送错误消息
   * @param socket 目标WebSocket连接
   * @param code 错误代码
   * @param errorMessage 错误消息内容
   */
  public sendError(
    socket: WebSocket,
    code: number,
    errorMessage: string,
    level?: ErrorMessage["level"],
  ): void {
    log.error(`Sending error to client: code=${code}, message=${errorMessage}`);
    const errorMsg: ErrorMessage = {
      type: "error",
      code,
      message: errorMessage,
      level,
    };
    this.send(socket, errorMsg);
  }

  /**
   * 启动心跳检测
   * 定期向所有已连接的客户端发送ping，以检测连接是否仍然存活
   */
  private startHeartbeat(): void {
    log.info(`Starting heartbeat: interval=${this.HEARTBEAT_INTERVAL}ms`);
    const beat = () => {
      const clientCount = this.clientSessions.size;
      log.info(`Sending heartbeat to ${clientCount} clients`);
      for (const socket of this.clientSessions.keys()) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.ping();
        }
      }
      this.heartbeatTimer = setTimeout(beat, this.HEARTBEAT_INTERVAL);
    };
    this.heartbeatTimer = setTimeout(beat, this.HEARTBEAT_INTERVAL);
  }

  /**
   * 清理超时的待处理请求
   * 定期检查并删除超过超时时间的待处理请求，防止内存泄漏
   */
  private cleanupPendingRequests(): void {
    log.info(
      `Starting pending request cleanup: timeout=${this.REQUEST_TIMEOUT}ms, interval=${this.HEARTBEAT_INTERVAL}ms`,
    );
    const cleanup = () => {
      const now = Date.now();
      let cleanedCount = 0;
      for (const [requestId, pending] of this.pendingRequests) {
        if (now - pending.timestamp > this.REQUEST_TIMEOUT) {
          this.pendingRequests.delete(requestId);
          cleanedCount++;
          log.warn(`Request timeout and cleaned: requestId=${requestId}`);
        }
      }
      if (cleanedCount > 0) {
        log.info(
          `Cleaned ${cleanedCount} timed-out requests, remaining=${this.pendingRequests.size}`,
        );
      }
      this.cleanupTimer = setTimeout(cleanup, this.HEARTBEAT_INTERVAL);
    };
    this.cleanupTimer = setTimeout(cleanup, this.HEARTBEAT_INTERVAL);
  }

  /**
   * 根据工作区和目标MCP查找远程客户端会话
   *
   * @param workspaceId - 工作区ID
   * @param targetMcp - 目标MCP名称（可选，不传则匹配该工作区下所有远程会话）
   * @returns 匹配的远程会话及其对应的socket，如果没有找到返回undefined
   */
  public getClientSessionByRemote(
    workspaceId: string,
    targetMcp: string,
  ): [WebSocket, ClientSession] | undefined {
    for (const [socket, session] of this.clientSessions) {
      if (
        session.type === "remote" &&
        session.workspaceId === workspaceId &&
        session.targetMcp === targetMcp
      ) {
        return [socket, session];
      }
    }
    return undefined;
  }

  /**
   * 关闭服务器
   * 清理所有资源，包括心跳定时器、所有客户端连接和内部映射表
   */
  public close(): void {
    log.info(`Closing Hub...`);

    // 停止心跳检测
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
      log.info(`Heartbeat timer stopped`);
    }

    // 停止清理定时器
    if (this.cleanupTimer) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
      log.info(`Cleanup timer stopped`);
    }

    // 关闭所有客户端连接
    log.info(`Closing ${this.clientSessions.size} client connections...`);
    for (const socket of this.clientSessions.keys()) {
      socket.close();
    }

    // 清理所有内部映射
    this.clientSessions.clear();
    this.routeMap.clear();
    this.pendingRequests.clear();
    log.info(`All internal maps cleared`);

    // 关闭WebSocket服务器
    super.close();

    log.info("Hub closed");
  }
}
