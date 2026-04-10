# MCP Remote Tunnel Design

## 1. 系统架构

```
┌─────────────┐     WebSocket      ┌─────────────┐     WebSocket      ┌─────────────┐
│Remote Client│ <───────────────> │   Server     │ <───────────────> │Local Client │
│  (MCP SDK)  │                    │  (Hub/Proxy) │                    │  (Agent)    │
└─────────────┘                    └─────────────┘                    └─────────────┘
      │                                   │                                   │
      │ 1. MCP JSON-RPC Request           │ 3. 转发请求                       │
      │    (workspace_id, target_mcp)     │    到对应 Local Client            │
      │                                   │                                   │
      │ 6. MCP JSON-RPC Response          │ 4. 调用本地 MCP                   │
      │                                   │    (npx 执行)                     │
      │                                   │ 5. 返回执行结果                    │
```

**核心组件：**
- **Server（Hub）**: 中转服务器，管理连接、路由请求
- **Remote Client**: AI 客户端的 MCP SDK 适配层
- **Local Client（Agent）**: 部署在开发者机器，管理本地 MCP

### 1.1 使用场景

- 服务端部署在服务器上，多个开发者共享使用
- workspace_id 完全隔离各团队/项目的数据和 MCP 访问
- Local Client 主动连接服务器（WebSocket 长连接）
- 无需身份验证
- Local Client 本地静态配置可用的 MCP 列表

### 1.2 路由机制

- workspaceId 是一个 8 位字符串标识（如 `a1b2c3d4`），用于关联 Local/Remote Client 关系
- Local Client 连接时注册自己的 workspaceId
- Server 维护 workspaceId + targetMcp -> Local Client 的映射表
- Remote Client 配置 workspaceId 和 targetMcp，Server 路由到对应的 Local Client

## 2. 数据结构

**Server 内存状态：**

```typescript
interface ClientSession {
  type: 'remote' | 'local' | 'monitor';  // 客户端类型
  workspaceId?: string;                    // 连接标识 (monitor 类型不需要)
  targetMcp?: string;                     // Remote Client 配置的目标 MCP
  socket: WebSocket;
  registeredAt: number;
}
```

**Server 维护的映射表：**

```typescript
// workspaceId + targetMcp -> Local Client 的 workspaceId
type RouteMap = Map<string, Map<string, string>>;
// 例如: a1b2c3d4 + "filesystem" -> "a1b2c3d4"
```

## 3. 消息流程

### 3.1 Local Client 连接注册

```
Local Client                          Server
    |                                   |
    | -------- WebSocket Connect -----> |
    |                                   |
    | -------- Register ---------------->|
    |   {                               |
    |     type: "register",             |
    |     workspaceId: "a1b2c3d4"        |
    |   }                               |
    |                                   |
    | -------- ACK (200 OK) ------------>|
    |   {                               |
    |     type: "ack"                   |
    |   }                               |
    |                                   |
```

### 3.2 Remote Client 连接

```
Remote Client                        Server
    |                                   |
    | -------- WebSocket Connect -----> |
    |                                   |
    | -------- Connect ----------------> |
    |   {                               |
    |     type: "connect",              |
    |     workspaceId: "a1b2c3d4",      |
    |     targetMcp: "filesystem"       |
    |   }                               |
    |                                   |
    | -------- ACK / Error ------------- |
    |   { type: "ack" } / { type: "error", ... } |
    |                                   |
```

### 3.3 MCP 请求转发

```
Remote Client          Server              Local Client
    |                     |                     |
    | -- MCP Request -->  |                     |
    |   (JSON-RPC 2.0)    |                     |
    |                     | -- MCP Request -->  |
    |                     |   (透传)            |
    |                     |                     |
    |                     | <-- MCP Response -- |
    |                     |   (执行结果)        |
    | <-- MCP Response -- |                     |
    |   (透传)            |                     |
```

### 3.4 Monitor 客户端订阅

```
Monitor Client                      Server
    |                               |
    | -------- WebSocket Connect --> |
    |                               |
    | -------- Stat Subscribe ----->|
    |   { type: "stat" }           |
    |                               |
    | <------- Current Status -------|
    |   { type: "stat",            |
    |     connections: [...] }      |
    |                               |
    | <------- ACK -----------------|
    |   { type: "ack" }             |
    |                               |
    | (当 local/remote 连接变化时)   |
    | <------- Status Update -------|
    |   { type: "stat",            |
    |     connections: [...] }      |
```

**说明：**
- Monitor 客户端订阅后立即收到当前所有连接状态快照
- 当任何 local 或 remote 客户端连接/断开时，服务器自动推送更新
- 支持多个 Monitor 客户端同时订阅

## 4. 协议规范

### 4.1 WebSocket 消息格式

所有消息均为 JSON 格式。

**控制消息（Client -> Server）：**

```json
// Local Client 注册
{
  "type": "register",
  "workspaceId": "string"  // 8位字符串，如 "a1b2c3d4"
}

// Remote Client 连接
{
  "type": "connect",
  "workspaceId": "string",    // 8位字符串，如 "a1b2c3d4"
  "targetMcp": "string"
}

// 心跳保活
{
  "type": "ping"
}

// 监控客户端订阅连接状态
{
  "type": "stat"
}
```

**控制消息（Server -> Client）：**

```json
// 注册/连接成功
{
  "type": "ack"
}

// 错误响应
{
  "type": "error",
  "code": "number",
  "message": "string"
}

// 心跳响应
{
  "type": "pong"
}

// 连接状态（订阅/变化时推送）
{
  "type": "stat",
  "connections": [
    {
      "workspaceId": "string",
      "mcp": "string",
      "clientType": "local" | "remote",
      "remoteAddress": "ip:port"
    }
  ]
}
```

**MCP 消息（透传）：**

MCP JSON-RPC 2.0 消息直接透传，Server 不解析协议内容。

## 5. Local Client MCP 配置

**启动命令：**
```bash
tsx src/cli.ts --server-url ws://server:8080 --workspace-id a1b2c3d4
```

**配置文件 (~/.mcp-tunnel/settings.json)：**
```json
{
    "serverUrl": "ws://server:8080",
    "workspaceId": "a1b2c3d4",
    "mcpServers": {
        "playwright": {
            "command": "npx",
            "args": [
                "@playwright/mcp@latest",
                "--browser=msedge"
            ]
        }
    }
}
```

**说明：**
- `--workspace-id` / `workspaceId`: 8 位字符串工作区标识，必填
- `--server-url` / `serverUrl`: 服务器地址
- mcps: 本地可用的 MCP 列表，每个 MCP 使用 npx 启动

## 6. Remote Client MCP 配置

Remote Client 本身是一个 MCP Server，通过 stdio 与 MCP Client（如 Claude Desktop）通信。

**MCP 客户端配置（如 Claude Desktop 的 config.json）：**
```json
{
  "mcpServers": {
    "filesystem": {
      "command": "tsx",
      "type": "stdio",
      "transportType": "stdio",
      "args": [
        "src/cli.ts",
        "remote",
        "--server-url",
        "ws://server:8080",
        "--workspace-id",
        "a1b2c3d4",
        "--target-mcp",
        "playwright"
      ]
    }
  }
}
```

**启动命令：**
```bash
tsx src/cli.ts remote --server-url ws://server:8080 --workspace-id a1b2c3d4 --target-mcp playwright
```

**说明：**
- `--workspace-id`: 8 位字符串工作区标识，用于路由隔离
- `--target-mcp`: 目标 MCP 名称

## 7. 错误处理

| 场景 | 处理方式 |
|------|----------|
| Local Client 未注册 | 返回 `error: 404, message: "No local client registered for workspaceId"` |
| target_mcp 不匹配 | 返回 `error: 404, message: "Target MCP not available"` |
| Local Client 连接断开 | 返回 `error: 503, message: "Local client disconnected"` |
| MCP 执行超时（默认 30s） | 返回 MCP 原生错误响应 |
| MCP 执行失败 | 透传 MCP 的 error 响应 |

## 8. 日志规范

### 8.1 日志格式

统一日志格式：`hh:mm:ss [prefix] [LEVEL] message`

示例：
```
14:32:05 [Server] [INFO] New connection from 192.168.1.100:8080
14:32:06 [Local:playwright] [INFO] RECEIVED from MCP stdout: {...}
14:32:06 [Server] [INFO] Forwarding MCP request to local client: requestId=abc-123
```

### 8.2 日志级别

| 级别 | 说明 |
|------|------|
| INFO | 正常流程日志（连接、消息收发、状态变更） |
| WARN | 警告日志（超时清理、异常恢复） |
| ERROR | 错误日志（连接失败、解析错误、进程异常） |

### 8.3 各模块日志策略

| 模块 | 日志策略 | 说明 |
|------|----------|------|
| `src/local-client/` | **详细日志** | 打印所有消息收发、进程启停、WebSocket 状态，便于问题定位 |
| `src/server/` | **详细日志** | 打印连接、路由、消息转发全流程，便于监控与调试 |
| `src/remote-client/` | **必要日志** | 仅打印连接状态、错误退出等必要信息，避免干扰 LLM 输出 |

### 8.4 共享 Logger

`src/shared/logger.ts` 提供统一日志工具：

```typescript
import { createLogger } from "./shared";

const log = createLogger("prefix");
log.info("message");           // hh:mm:ss [prefix] [INFO] message
log.warn("message");           // hh:mm:ss [prefix] [WARN] message
log.error("message");          // hh:mm:ss [prefix] [ERROR] message
log.child("sub").info("msg"); // hh:mm:ss [prefix:sub] [INFO] msg
```

### 8.5 记录时机

**Server:**
- 客户端连接/断开
- 注册/路由映射变更
- MCP 请求/响应转发
- 心跳收发
- 错误和异常

**Local Client:**
- WebSocket 连接状态
- MCP 进程启停、重启
- 发送给 MCP 的请求内容
- 收到的 MCP 响应内容
- 进程退出信号

**Remote Client:**
- 连接成功/失败
- 严重错误退出
- MCP 进程退出通知

## 9. 技术选型

| 组件 | 技术选型 | 说明 |
|------|----------|------|
| 运行时 | Node.js 18+ | 成熟稳定，MCP SDK 支持好 |
| WebSocket | ws | 高性能 WebSocket 库 |
| MCP 执行 | child_process.spawn | 启动 npx 进程执行 MCP |
| 日志 | 自定义轻量 Logger | 简单易用，避免依赖 |
| 配置 | JSON | 便于程序读取 |

## 10. 项目结构

```
mcp-tunnel/
├── src/
│   ├── cli.ts                    # 命令行入口
│   ├── sdk.ts                    # 统一导出
│   ├── types.ts                  # 类型定义
│   ├── shared/
│   │   ├── index.ts              # 共享模块导出
│   │   └── logger.ts             # 统一日志工具
│   ├── server/
│   │   ├── index.ts              # 导出入口
│   │   ├── protocol.ts           # 消息协议定义
│   │   ├── base-server.ts        # 基础类：传输层、会话管理、心跳
│   │   ├── handlers.ts           # 业务处理器：register、connect、mcp 等
│   │   ├── monitor.ts            # 监控客户端管理器
│   │   └── server.ts             # 服务器类：组合 base + handlers + monitor
│   ├── local-client/
│   │   ├── index.ts
│   │   ├── local.ts              # Local Client 主模块
│   │   └── mcp-runner.ts         # MCP 进程管理
│   └── remote-client/
│       ├── index.ts
│       ├── remote.ts             # Remote Client 主模块
│       └── transport.ts          # WebSocket 传输层
├── package.json
├── tsconfig.json
└── rollup.config.js
```

### 10.1 Server 分层设计

```
base-server.ts    # 基础层
├── WebSocket 连接管理
├── 客户端会话映射 (clientSessions)
├── 路由映射 (routeMap)
├── 待处理请求映射 (pendingRequests)
├── 心跳定时器
├── 资源清理
├── send() / sendError()  # 消息发送
└── handleMessageHook() / disconnectHook()  # 钩子（子类实现）

handlers.ts       # 业务层
├── handlePing()              # 心跳响应
├── handleRegister()          # 本地客户端注册
├── handleConnect()           # 远程客户端连接
├── handleMcp()             # MCP 消息转发
├── handleMcpExit()         # MCP 进程退出
├── handleLocalDisconnect()  # 本地客户端断开
└── protected broadcastToRemoteClients()  # 广播到远程客户端

monitor.ts        # 监控层
├── MonitorManager(server)    # 构造函数注入 server
├── addMonitor()            # 添加监控客户端
├── removeMonitor()         # 移除监控客户端
├── isMonitor()             # 检查是否为监控客户端
├── buildConnectionStatus()  # 构建连接状态
├── broadcast()             # 广播消息
└── broadcastConnectionStatus()  # 广播连接状态

server.ts        # 组合层
├── 继承 BaseServer
├── new MonitorManager(this)
├── new ServerHandlers(this)
├── handleMessageHook()      # 消息分发 + stat/广播
└── disconnectHook()        # 断开处理 + monitor移除
```

## 11. 实现方案

采用**中心辐射型（Hub-and-Spoke）**架构：

- Remote Client 和 Local Client 都连接同一个服务器
- 服务器维护连接映射表
- 所有流量经过服务器中转
- 便于添加监控、日志、限流等能力
