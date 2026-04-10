import type { WebSocket } from "ws";

/**
 * MCP Tunnel 类型定义
 * @module
 */

/**
 * 客户端会话
 * 存储已连接客户端的相关信息
 * @interface
 */
export interface ClientSession {
  /** 客户端类型：'remote' 远程客户端、'local' 本地客户端 或 'monitor' 监控客户端 */
  type: "remote" | "local" | "monitor";
  /** 工作区唯一标识符（monitor 类型不需要） */
  workspaceId?: string;
  /** 目标 MCP 服务名称（仅 remote 客户端需要） */
  targetMcp?: string;
  /** WebSocket 连接实例 */
  socket: WebSocket;
  /** 客户端 IP 地址 */
  ip?: string;
  /** 客户端端口 */
  port?: number;
  /** 注册时间戳 */
  registeredAt: number;
}

/**
 * MCP 服务器配置
 * 定义如何启动 MCP 服务进程
 * @interface
 */
export interface McpConfig {
  /** MCP 服务启动命令 */
  command: string;
  /** MCP 服务启动参数 */
  args: string[];
}

/**
 * 本地客户端配置
 * 用于连接远程服务器并暴露本地 MCP 服务
 * @interface
 */
export interface LocalClientConfig {
  /** 服务器 WebSocket URL */
  serverUrl: string;
  /** 工作区唯一标识符 */
  workspaceId: string;
  /** MCP 服务配置映射表 */
  mcpServers: Record<string, McpConfig>;
}

/**
 * 远程客户端配置
 * 用于连接服务器并访问远程 MCP 服务
 * @interface
 */
export interface RemoteClientConfig {
  /** 服务器 WebSocket URL */
  serverUrl: string;
  /** 工作区唯一标识符 */
  workspaceId: string;
  /** 目标 MCP 服务名称 */
  targetMcp: string;
}

/**
 * 服务端配置
 * 用于启动 MCP Tunnel 服务器
 * @interface
 */
export interface ServerConfig {
  /** 监听端口号 */
  port: number;
  /** 监听主机地址（可选，默认 0.0.0.0） */
  host?: string;
}
