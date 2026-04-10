import { createLogger } from "../shared";
import type { McpMessage } from "../server/protocol";

const log = createLogger("MonitorClient");

const DEFAULT_SERVER_URL = "wss://ordojs-dev.jd.com/mcp-tunnel/";

export interface MonitorClientConfig {
  /** 服务器 WebSocket URL */
  serverUrl?: string;
  /** 可选的工作区ID */
  workspaceId?: string;
  /** 是否自动重连（默认 true） */
  autoReconnect?: boolean;
}

type UpdatedHandler = (params: ConnectionsUpdatedParams) => void;

export interface ConnectionsUpdatedParams {
  [workspaceId: string]: {
    remoteClients: Array<{
      ip: string;
      port: number;
      targetMcp: string;
    }>;
    localClient?: {
      ip: string;
      port: number;
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
  };
}

interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params: ConnectionsUpdatedParams;
}

/**
 * MonitorClient - 监控客户端
 *
 * 用于连接 MCP Tunnel 服务器并接收连接状态更新通知。
 *
 * @example
 * ```typescript
 * const cli = new MonitorClient({
 *   serverUrl: "ws://localhost:8080",
 *   workspaceId: "my-workspace"
 * });
 *
 * cli.onUpdated((params) => {
 *   console.log("Connections updated:", params);
 * });
 * ```
 */
export class MonitorClient {
  private ws: WebSocket | null = null;
  private serverUrl: string;
  private workspaceId?: string;
  private autoReconnect: boolean;
  private handlers: Set<UpdatedHandler> = new Set();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private readonly MAX_RECONNECT_ATTEMPTS = 5;
  private readonly RECONNECT_DELAY = 3000;

  constructor(config?: MonitorClientConfig) {
    this.serverUrl = config?.serverUrl ?? DEFAULT_SERVER_URL;
    this.workspaceId = config?.workspaceId;
    this.autoReconnect = config?.autoReconnect ?? true;
  }

  /**
   * 连接服务器并订阅连接状态更新
   */
  public connect(): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      log.warn("Already connected");
      return;
    }

    log.info(`Connecting to ${this.serverUrl}`);
    this.ws = new WebSocket(this.serverUrl);

    this.ws.onopen = () => {
      log.info("WebSocket connected");
      this.reconnectAttempts = 0;
      this.sendStat();
    };

    this.ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data) as McpMessage;
        this.handleMessage(message);
      } catch (error) {
        log.error(`Failed to parse message: ${error}`);
      }
    };

    this.ws.onerror = (error) => {
      log.error(`WebSocket error: ${error}`);
    };

    this.ws.onclose = () => {
      log.info("WebSocket closed");
      this.scheduleReconnect();
    };
  }

  /**
   * 断开连接
   */
  public disconnect(): void {
    this.clearReconnectTimer();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  /**
   * 注册连接状态更新回调
   * @param handler 回调函数，接收 ConnectionsUpdatedParams
   */
  public onUpdated(handler: UpdatedHandler): void {
    this.handlers.add(handler);
  }

  /**
   * 移除连接状态更新回调
   * @param handler 要移除的回调函数
   */
  public offUpdated(handler: UpdatedHandler): void {
    this.handlers.delete(handler);
  }

  /**
   * 发送 stat 消息订阅连接状态
   */
  private sendStat(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }

    const statMessage: { type: "stat"; workspaceId?: string } = {
      type: "stat",
    };

    if (this.workspaceId) {
      statMessage.workspaceId = this.workspaceId;
    }

    log.info(`Sending stat: ${JSON.stringify(statMessage)}`);
    this.ws.send(JSON.stringify(statMessage));
  }

  /**
   * 处理收到的 MCP 消息
   */
  private handleMessage(message: McpMessage): void {
    if (message.type !== "mcp") {
      return;
    }

    const payload = message.payload as JsonRpcNotification;

    if (payload.method === "notifications/connections/updated") {
      log.info(`Received connection update: ${JSON.stringify(payload.params)}`);
      for (const handler of this.handlers) {
        try {
          handler(payload.params);
        } catch (error) {
          log.error(`Handler error: ${error}`);
        }
      }
    }
  }

  /**
   * 计划重连
   */
  private scheduleReconnect(): void {
    if (!this.autoReconnect) {
      log.info("Auto reconnect disabled, skipping");
      return;
    }

    if (this.reconnectAttempts >= this.MAX_RECONNECT_ATTEMPTS) {
      log.warn("Max reconnect attempts reached, giving up");
      return;
    }

    this.clearReconnectTimer();
    this.reconnectAttempts++;

    log.info(
      `Scheduling reconnect in ${this.RECONNECT_DELAY}ms (attempt ${this.reconnectAttempts})`,
    );
    this.reconnectTimer = setTimeout(() => {
      this.connect();
    }, this.RECONNECT_DELAY);
  }

  /**
   * 清除重连定时器
   */
  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
