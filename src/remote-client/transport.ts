import type { JSONRPCMessage } from "@modelcontextprotocol/client";
import { WebSocket } from "ws";

/**
 * MCP 传输层接口
 * @property start - 启动传输连接
 * @property send - 发送消息
 * @property close - 关闭连接
 * @property onmessage - 消息回调
 * @property onclose - 关闭回调
 * @property onerror - 错误回调
 */
export interface McpTransport {
  start(): Promise<void>;
  send(message: JSONRPCMessage): Promise<void>;
  close(): Promise<void>;
  onmessage?: (message: JSONRPCMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
}

/**
 * WebSocket 传输配置
 * @property url - 服务器 URL
 * @property workspaceId - 工作区 ID
 * @property targetMcp - 目标 MCP 服务名称
 */
interface WebSocketTransportOptions {
  url: string;
  workspaceId: string;
  targetMcp: string;
}

/**
 * WebSocket 传输实现
 * 负责与服务器建立 WebSocket 连接并转发消息
 * 支持自动重连和消息队列
 */
export class WebSocketTransport implements McpTransport {
  /** WebSocket 连接实例 */
  private ws: WebSocket | null = null;
  /** 服务器 URL */
  private url: string;
  /** 工作区 ID */
  private workspaceId: string;
  /** 目标 MCP 服务名称 */
  private targetMcp: string;
  /** 消息队列，用于连接未建立时缓存消息 */
  private messageQueue: JSONRPCMessage[] = [];
  /** 是否已连接 */
  private isConnected = false;
  /** 是否应该重连 */
  private shouldReconnect = false;
  /** 重连定时器 */
  private reconnectTimeout: NodeJS.Timeout | null = null;

  /** 消息回调 */
  public onmessage?: (message: JSONRPCMessage) => void;
  /** 关闭回调 */
  public onclose?: () => void;
  /** 错误回调 */
  public onerror?: (error: Error) => void;
  /** 是否应该退出 */
  private shouldExit = false;
  /** 退出回调函数 */
  private exitCallback?: (code: number, signal: string) => void;

  /**
   * 构造函数
   * @param options - WebSocket 传输配置
   */
  constructor(options: WebSocketTransportOptions) {
    this.url = options.url + options.workspaceId;
    this.workspaceId = options.workspaceId;
    this.targetMcp = options.targetMcp;
  }

  /**
   * 设置退出回调
   * @param callback - 退出回调函数
   */
  setExitCallback(callback: (code: number, signal: string) => void): void {
    this.exitCallback = callback;
  }

  /**
   * 请求退出
   * 触发退出流程，清除重连并调用退出回调
   * @param code - 退出码
   * @param signal - 退出信号
   */
  requestExit(code: number = 1, signal: string = "SIGTERM"): void {
    this.shouldExit = true;
    this.shouldReconnect = false;
    // 清除重连定时器
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.exitCallback) {
      this.exitCallback(code, signal);
    }
  }

  /**
   * 连接到服务器
   * 建立 WebSocket 连接，处理连接、消息收发和重连逻辑
   */
  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);

      // 连接超时 10 秒
      const connectionTimeout = setTimeout(() => {
        if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
          this.ws.terminate();
          reject(new Error("Connection timeout"));
        }
      }, 10000);

      this.ws.on("open", () => {
        clearTimeout(connectionTimeout);
        this.isConnected = true;
        this.shouldReconnect = true;

        // 发送连接消息
        this.ws?.send(
          JSON.stringify({
            type: "connect",
            workspaceId: this.workspaceId,
            targetMcp: this.targetMcp,
          }),
        );

        // 发送队列中的消息
        while (this.messageQueue.length > 0) {
          const msg = this.messageQueue.shift();
          if (msg && this.ws) {
            this.ws.send(JSON.stringify({ type: "mcp", payload: msg }));
          }
        }

        resolve();
      });

      this.ws.on("message", (data) => {
        try {
          const message = JSON.parse(data.toString());
          this.handleMessage(message);
        } catch (err) {}
      });

      this.ws.on("close", () => {
        this.isConnected = false;

        // 如果是主动请求退出，调用退出回调
        if (this.shouldExit) {
          console.log("Connection closed, exiting...");
          this.exitCallback?.(1, "SIGTERM");
          return;
        }

        this.onclose?.();

        // 重连逻辑
        if (this.shouldReconnect) {
          console.log("Connection lost, reconnecting in 5s...");
          this.reconnectTimeout = setTimeout(() => {
            this.start().catch((err) => {
              console.error("Reconnect failed:", err.message);
              this.requestExit(1, "SIGTERM");
            });
          }, 5000);
        }
      });

      this.ws.on("error", (err) => {
        clearTimeout(connectionTimeout);

        if (!this.isConnected) {
          reject(err);
        }

        this.onerror?.(err);
      });
    });
  }

  /**
   * 处理接收到的消息
   * @param message - 接收到的消息对象
   */
  private handleMessage(message: { type: string; payload?: unknown }) {
    if (message.type === "mcp" && message.payload) {
      this.onmessage?.(message.payload as JSONRPCMessage);
    } else if (message.type === "ping") {
      this.ws?.send(JSON.stringify({ type: "pong" }));
    } else if (message.type === "error") {
      const errorMsg = message as {
        type: string;
        code: number;
        message: string;
        level?: string;
      };
      console.error(
        `Error: code=${errorMsg.code}, message=${errorMsg.message}`,
      );
      // 严重错误，触发退出
      if (errorMsg.level === "high") {
        this.requestExit(1, "SIGTERM");
      }
    } else if (message.type === "mcp_exit") {
      const exitMsg = message as {
        type: string;
        mcpName: string;
        code: number | null;
        signal: string;
      };
      console.error(
        `MCP ${exitMsg.mcpName} exited with code=${exitMsg.code}, signal=${exitMsg.signal}`,
      );
      // MCP 退出，触发 remote 退出
      this.requestExit(1, "SIGTERM");
    }
  }

  /**
   * 发送消息
   * @param message - JSON-RPC 消息
   */
  async send(message: JSONRPCMessage): Promise<void> {
    const wrappedMessage = {
      type: "mcp",
      payload: message,
    };

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(wrappedMessage));
    } else {
      // 如果未连接，将消息加入队列
      this.messageQueue.push(message);
    }
  }

  /**
   * 关闭连接
   * 清除重连定时器、关闭 WebSocket、清理消息队列
   */
  async close(): Promise<void> {
    this.shouldReconnect = false;

    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    this.isConnected = false;
    this.messageQueue = [];
  }
}
