import type {
  JSONRPCErrorResponse,
  JSONRPCMessage,
  JSONRPCRequest,
  JSONRPCResponse,
  JSONRPCResultResponse,
} from "@modelcontextprotocol/client";
import { McpServer, StdioServerTransport } from "@modelcontextprotocol/server";
import { randomUUID } from "node:crypto";
import type { RemoteClientConfig } from "../types";
import { WebSocketTransport } from "./transport";

/**
 * MCP 服务器初始化结果
 * @property protocolVersion - 协议版本
 * @property capabilities - 服务器能力
 * @property serverInfo - 服务器信息
 */
interface InitializeResult {
  [key: string]: unknown;
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  serverInfo: { name: string; version: string };
}

/**
 * 待处理的请求
 * @property resolve - 响应成功回调
 * @property reject - 响应失败回调
 * @property timeout - 超时定时器
 */
interface PendingRequest {
  resolve: (response: JSONRPCResponse) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
}

/**
 * JSON-RPC 请求消息
 * @property method - 方法名
 * @property params - 方法参数
 * @property id - 请求ID
 */
interface RequestMessage {
  method: string;
  params?: Record<string, unknown>;
  id?: string | number;
}

/**
 * JSON-RPC 通知消息（无需响应）
 * @property method - 方法名
 * @property params - 方法参数
 */
interface NotificationMessage {
  method: string;
  params?: Record<string, unknown>;
}

/**
 * Remote 客户端类
 * 负责管理 WebSocket 传输和 MCP 服务器
 * 作为远程 MCP 服务器的代理，接收来自本地客户端的请求并转发到隧道服务器
 */
export class Remote {
  /** WebSocket 传输层 */
  private wsTransport: WebSocketTransport;
  /** MCP 服务器实例 */
  private server: McpServer | null = null;
  /** MCP 服务器内部实例 */
  private serverInstance: McpServer["server"] | null = null;
  /** 待处理的请求映射表 */
  private pendingRequests = new Map<string | number, PendingRequest>();
  /** 原始请求ID到UUID的映射，用于将响应路由到正确的请求 */
  private requestIdMap = new Map<string, string | number>();
  /** 是否正在关闭 */
  private isShuttingDown = false;
  /** 配置信息 */
  private config: RemoteClientConfig;

  /**
   * 构造函数
   * @param config - 远程客户端配置
   */
  constructor(config: RemoteClientConfig) {
    this.config = config;
    this.wsTransport = new WebSocketTransport({
      url: config.serverUrl + config.workspaceId,
      workspaceId: config.workspaceId,
      targetMcp: config.targetMcp,
    });
  }

  /**
   * 初始化 MCP 服务器
   * 连接远端获取服务器信息，然后用真实信息创建 McpServer
   */
  private async initializeMcpServer(): Promise<void> {
    // 发送 initialize 请求获取远端服务器信息
    const response = await this.sendRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: {
          name: "remote-client",
          version: "1.0.0",
        },
      },
    });

    if ("error" in response) {
      throw new Error((response as JSONRPCErrorResponse).error.message);
    }

    const result = (response as JSONRPCResultResponse)
      .result as InitializeResult;

    // 用远端的真实信息创建 McpServer
    this.server = new McpServer(
      {
        name: result.serverInfo.name,
        version: result.serverInfo.version,
      },
      {
        capabilities: result.capabilities,
      },
    );

    this.serverInstance = this.server.server;
    this.setupRequestHandlers();
  }

  /**
   * 设置请求处理器
   * 所有请求都通过 fallbackRequestHandler 转发到隧道服务器
   */
  private setupRequestHandlers(): void {
    if (!this.serverInstance) {
      throw new Error("MCP server not initialized");
    }

    // 默认请求处理器：转发所有请求到隧道服务器
    // 所有请求都通过 sendRequest 处理，它会负责 UUID 替换和 requestIdMap 映射
    this.serverInstance.fallbackRequestHandler = async (
      request: RequestMessage,
    ) => {
      const response = await this.sendRequest({
        jsonrpc: "2.0",
        id: request.id as string | number,
        method: request.method,
        params: request.params,
      });

      if ("error" in response) {
        throw new Error((response as JSONRPCErrorResponse).error.message);
      }

      return (response as JSONRPCResultResponse).result;
    };

    // 默认通知处理器：转发所有通知到隧道服务器
    this.serverInstance.fallbackNotificationHandler = async (
      notification: NotificationMessage,
    ) => {
      const jsonRpcNotification: JSONRPCMessage = {
        jsonrpc: "2.0",
        method: notification.method,
        params: notification.params,
      };

      await this.wsTransport.send(jsonRpcNotification);
    };
  }

  /**
   * 发送请求并等待响应
   * @param request - JSON-RPC 请求对象
   * @returns 响应结果
   */
  private sendRequest(
    request: JSONRPCRequest,
  ): Promise<JSONRPCResponse | JSONRPCErrorResponse> {
    return new Promise((resolve, reject) => {
      const originalId = request.id;
      // 使用 UUID 作为唯一的请求标识符
      const uuid = randomUUID();
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(uuid);
        this.requestIdMap.delete(uuid);
        reject(new Error("Request timeout"));
      }, 30000);

      // 用 UUID 作为 pending key，并记录反向映射用于响应时还原原始 id
      this.pendingRequests.set(uuid, { resolve, reject, timeout });
      if (originalId !== undefined) {
        this.requestIdMap.set(uuid, originalId);
      }

      // 发送请求时用 UUID 替换原始 id
      const jsonRpcRequest: JSONRPCRequest = {
        ...request,
        id: uuid,
      };

      this.wsTransport.send(jsonRpcRequest).catch((err) => {
        clearTimeout(timeout);
        this.pendingRequests.delete(uuid);
        this.requestIdMap.delete(uuid);
        reject(err);
      });
    });
  }

  /**
   * 运行 Remote 客户端
   * 连接WebSocket、设置消息处理、启动MCP服务器
   */
  async run(): Promise<void> {
    // 处理从隧道服务器接收的消息
    this.wsTransport.onmessage = (message: unknown) => {
      const msg = message as JSONRPCMessage;

      // 如果是响应消息，找对应的pending请求
      if ("id" in msg && msg.id !== undefined) {
        const requestId = msg.id as string;
        const pending = this.pendingRequests.get(requestId);
        if (pending) {
          clearTimeout(pending.timeout);
          this.pendingRequests.delete(requestId);

          // 将 uuid 转换回原始 id
          const originalId = this.requestIdMap.get(requestId);
          if (originalId !== undefined) {
            msg.id = originalId;
          }
          this.requestIdMap.delete(requestId);

          pending.resolve(msg as JSONRPCResponse | JSONRPCErrorResponse);
          return;
        }
      }

      // 服务器主动发送的消息，转发到 stdout
      process.stdout.write(JSON.stringify(msg) + "\n");
    };

    // 设置退出回调
    this.wsTransport.setExitCallback((code, signal) => {
      console.log(`Exiting with code ${code}, signal ${signal}`);
      this.isShuttingDown = true;
      this.close()
        .then(() => {
          process.exit(code);
        })
        .catch(() => {
          process.exit(1);
        });
    });

    // 连接到隧道服务器
    try {
      await this.wsTransport.start();
    } catch (err) {
      console.error("Failed to connect to server:", err);
      throw err;
    }

    // 先获取远端信息，再用真实信息初始化 MCP 服务器
    await this.initializeMcpServer();

    // 创建 stdio 传输层并连接 MCP 服务器
    const stdioTransport = new StdioServerTransport();
    await this.server!.connect(stdioTransport);

    // 处理 WebSocket 关闭事件
    this.wsTransport.onclose = () => {};
  }

  /**
   * 关闭连接
   * 清理待处理请求、关闭 MCP 服务器和 WebSocket 连接
   */
  async close(): Promise<void> {
    this.isShuttingDown = true;

    // 清理待处理的请求
    for (const [_id, pending] of this.pendingRequests) {
      clearTimeout(pending.timeout);
      pending.reject(new Error("Shutting down"));
    }
    this.pendingRequests.clear();

    // 关闭连接
    if (this.server) {
      await this.server.close();
    }
    await this.wsTransport.close();
  }
}
