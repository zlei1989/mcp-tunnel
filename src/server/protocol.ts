/**
 * MCP Tunnel 通信协议类型定义
 *
 * 本协议用于在客户端和服务器之间建立 WebSocket 连接，实现 MCP (Model Context Protocol) 请求的转发
 *
 * 协议工作流程：
 * 1. 客户端发送 register 消息注册工作区和工作区内的 MCP 服务
 * 2. 客户端发送 connect 消息连接到特定的 MCP 服务
 * 3. 连接建立后，双方可以发送 mcp 消息进行 MCP 协议通信
 * 4. 双方通过 ping/pong 心跳消息保持连接活跃
 * 5. 服务器通过 ack 消息确认收到消息，通过 error 消息报告错误
 * @module
 */

/**
 * 消息类型枚举
 * @enum {string}
 * @property {string} register - 客户端注册工作区和 MCP 服务列表
 * @property {string} connect - 客户端请求连接到指定的 MCP 服务
 * @property {string} ack - 服务器确认收到消息
 * @property {string} error - 错误消息，包含错误码和描述
 * @property {string} ping - 心跳检测请求
 * @property {string} pong - 心跳检测响应
 * @property {string} mcp - MCP 协议消息，用于传输实际的 MCP 请求/响应
 * @property {string} mcp_exit - MCP 进程退出消息
 */
export type MessageType =
  | "register"
  | "connect"
  | "ack"
  | "error"
  | "ping"
  | "pong"
  | "mcp"
  | "mcp_exit"
  | "stat";

/**
 * 基础消息接口
 * 所有消息类型都包含 type 字段，用于标识消息类型
 * @interface
 */
export interface BaseMessage {
  /** 消息类型 */
  type: MessageType;
}

/**
 * 注册消息
 * 客户端在连接成功后发送此消息，向服务器注册工作区信息和该工作区内的 MCP 服务列表
 * @interface
 * @extends BaseMessage
 */
export interface RegisterMessage extends BaseMessage {
  /** 消息类型 */
  type: "register";
  /** 工作区唯一标识符 */
  workspaceId: string;
  /** 该工作区内的 MCP 服务名称列表 */
  mcps: string[];
}

/**
 * 连接消息
 * 客户端发送此消息请求连接到指定的 MCP 服务
 * 服务器会根据 workspaceId 和 targetMcp 找到对应的 MCP 服务并建立转发通道
 * @interface
 * @extends BaseMessage
 */
export interface ConnectMessage extends BaseMessage {
  /** 消息类型 */
  type: "connect";
  /** 工作区唯一标识符 */
  workspaceId: string;
  /** 目标 MCP 服务名称 */
  targetMcp: string;
}

/**
 * 心跳检测请求
 * 客户端或服务器发送此消息用于检测连接是否仍然存活
 * 收到 ping 消息后应回复 pong 消息
 * @interface
 * @extends BaseMessage
 */
export interface PingMessage extends BaseMessage {
  /** 消息类型 */
  type: "ping";
}

/**
 * 确认消息
 * 服务器发送此消息确认已收到客户端的控制消息
 * 通常在成功处理 register 或 connect 消息后发送
 * @interface
 * @extends BaseMessage
 */
export interface AckMessage extends BaseMessage {
  /** 消息类型 */
  type: "ack";
}

/**
 * 错误消息
 * 当发生错误时，服务器发送此消息向客户端报告错误
 * @interface
 * @extends BaseMessage
 * @property {number} code - 错误码
 * @property {string} message - 错误描述信息
 *
 * 错误码定义：
 * - 1001: 工作区不存在
 * - 1002: MCP 服务不存在
 * - 1003: 连接已建立，无法重复连接
 * - 1004: 无效的消息格式
 * - 5000: 服务器内部错误
 */
export interface ErrorMessage extends BaseMessage {
  /** 消息类型 */
  type: "error";
  /** 错误码 */
  code: number;
  /** 错误描述信息 */
  message: string;
  /** 等级 */
  level?: "high" | "normal" | "low";
}

/**
 * 心跳检测响应
 * 收到 ping 消息后回复此消息，表示连接仍然存活
 * @interface
 * @extends BaseMessage
 */
export interface PongMessage extends BaseMessage {
  /** 消息类型 */
  type: "pong";
}

/**
 * MCP 消息
 * 用于传输实际的 MCP 协议数据
 * 在建立连接后，客户端和服务器之间的 MCP 请求/响应都通过此消息类型传输
 * @interface
 * @extends BaseMessage
 */
export interface McpMessage extends BaseMessage {
  /** 消息类型 */
  type: "mcp";
  /** MCP 服务名称（Local 客户端发送时标识来源，Remote 客户端发送时可省略） */
  originMcp?: string;
  /** MCP 协议的实际数据载荷 */
  payload: unknown;
}

/**
 * MCP 进程退出消息
 * 当本地客户端的 MCP 进程退出时，服务器向所有相关的远程客户端广播此消息
 * @interface
 * @extends BaseMessage
 */
export interface McpExitMessage extends BaseMessage {
  /** 消息类型 */
  type: "mcp_exit";
  /** 退出的 MCP 服务名称 */
  mcpName: string;
  /** 进程退出码 */
  code: number | null;
  /** 进程退出信号 */
  signal: string;
}

/**
 * 连接状态信息
 * @interface
 */
export interface ConnectionStatus {
  /** 工作区唯一标识符 */
  workspaceId: string;
  /** MCP 服务名称 */
  mcp: string;
  /** 连接类型 */
  clientType: "local" | "remote";
  /** WebSocket 连接地址 */
  remoteAddress?: string;
}

/**
 * Stat 消息 - 连接状态广播
 * 用于向监控客户端广播所有 workspace 的 local 与 remote 连接情况
 * @interface
 * @extends BaseMessage
 */
export interface StatMessage extends BaseMessage {
  /** 消息类型 */
  type: "stat";
  /** 可选的工作区ID，如果指定则只返回该工作区的连接状态 */
  workspaceId?: string;
  /** 连接状态列表 */
  connections: ConnectionStatus[];
}

/**
 * 控制消息类型联合类型
 * 控制消息是指除 MCP 消息外的所有消息类型，用于管理连接和通信状态
 * 不包括 mcp 类型的消息，因为 mcp 消息是传输实际业务数据的
 * @typedef {RegisterMessage | ConnectMessage | PingMessage | AckMessage | ErrorMessage | PongMessage | McpExitMessage} ControlMessage
 */
export type ControlMessage =
  | RegisterMessage
  | ConnectMessage
  | PingMessage
  | AckMessage
  | ErrorMessage
  | PongMessage
  | McpExitMessage
  | StatMessage;

/**
 * 判断是否为控制消息
 * @param {unknown} msg - 待判断的消息对象
 * @returns {msg is ControlMessage} 是否为控制消息
 */
export const isControlMessage = (msg: unknown): msg is ControlMessage => {
  if (typeof msg !== "object" || msg === null) return false;
  const msgType = (msg as Record<string, unknown>).type;
  return [
    "register",
    "connect",
    "ping",
    "ack",
    "error",
    "pong",
    "mcp_exit",
    "stat",
  ].includes(msgType as string);
};

/**
 * 判断是否为 MCP 消息
 * @param {unknown} msg - 待判断的消息对象
 * @returns {msg is McpMessage} 是否为 MCP 消息
 */
export const isMcpMessage = (msg: unknown): msg is McpMessage => {
  if (typeof msg !== "object" || msg === null) return false;
  return (msg as Record<string, unknown>).type === "mcp";
};
