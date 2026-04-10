# MCP Remote Tunnel

通过 WebSocket 将远程 MCP 请求透传到本地执行的隧道工具。

## 架构

```
Remote Client <---> Server <---> Local Client
```

## 组件

- **Server**: 中转服务器，管理连接和路由
- **Local Client**: 部署在开发者机器，管理本地 MCP
- **Remote Client**: MCP Server 适配，通过 stdio 与 AI 客户端通信

## 消息类型

### 客户端 -> 服务器

| 消息类型 | 说明 |
|---------|------|
| `register` | 本地客户端注册工作区和 MCP 服务 |
| `connect` | 远程客户端请求连接 MCP 服务 |
| `ping` | 心跳检测 |
| `mcp` | MCP 协议消息 |
| `mcp_exit` | MCP 进程退出通知 |
| `stat` | 监控客户端订阅连接状态 |

### 服务器 -> 客户端

| 消息类型 | 说明 |
|---------|------|
| `ack` | 确认消息 |
| `error` | 错误消息 |
| `pong` | 心跳响应 |
| `mcp` | MCP 协议响应 |
| `mcp_exit` | MCP 进程退出通知 |
| `stat` | 连接状态快照/更新 |

### Stat 消息格式

监控客户端连接后可订阅全局连接状态：

```json
// 发送 stat 消息订阅
{ "type": "stat" }

// 服务器返回当前所有连接状态
{
  "type": "stat",
  "connections": [
    {
      "workspaceId": "ws1",
      "mcp": "filesystem",
      "clientType": "local",
      "remoteAddress": "192.168.1.10:54321"
    },
    {
      "workspaceId": "ws1",
      "mcp": "filesystem",
      "clientType": "remote",
      "remoteAddress": "10.0.0.5:12345"
    }
  ]
}
```

当 local 或 remote 连接变化时，服务器会自动推送更新到所有监控客户端。

## 快速开始

### 1. 启动 Server

```bash
npx -y @jdt/mcp-tunnel server --prot 8080
```

### 2. 配置并启动 Local Client

启动:

```bash
npx -y @jdt/mcp-tunnel --workspace-id 2c1d07c1
```

或使用命令行参数:

```bash
npx -y @jdt/mcp-tunnel --workspace-id 2c1d07c1 --server-url ws://127.0.0.1:8080/mcp-tunnel/ --config settings.json
```

可选，创建 `~/.mcp-tunnel/settings.json`:

```json
{
  "serverUrl": "ws://127.0.0.1:8080/mcp-tunnel/",
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "args": ["-y", "@playwright/mcp@latest", "--browser=msedge"] // or chrome
    }
  }
}
```

### 3. 配置 MCP Client

在 Agent Online 或其他 MCP Client 中配置:

```json
{
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "type": "stdio",
      "transportType": "stdio",
      "args": [
        "--registry",
        "http://registry.m.jd.com",
        "-y",
        "@jdt/mcp-tunnel@latest",
        "remote",
        "--workspace-id",
        "{{WORKSPACE_ID}}",
        "--target-mcp",
        "playwright"
      ]
    }
  }
}
```

测试：

```bash
npx --registry http://registry.m.jd.com -y @jdt/mcp-tunnel@1.0.0-beta.9 remote --target-mcp playwright --workspace-id 1c51707d
```

## 开发

```bash
# 安装依赖
pnpm install

# 构建
pnpm run build
```

## 代码结构

```
src/server/
  ├── index.ts        # 导出入口
  ├── base-server.ts  # 基础类：传输层、会话管理、心跳、资源清理
  ├── handlers.ts     # 业务处理器：register、connect、mcp 等逻辑
  └── server.ts       # 服务器类：组合 base + handlers
```

### 设计原则

- **BaseServer**: 处理底层 WebSocket 通信、会话映射、心跳定时器等基础设施
- **ServerHandlers**: 处理业务逻辑，包括消息路由、广播、状态维护
- **Server**: 继承 BaseServer，组合 ServerHandlers，实现消息分发钩子

这种方式使得：
- 基础层稳定，修改业务逻辑不影响传输层
- 业务处理器独立，可单独测试
- 扩展新的消息类型只需在 handlers 中添加方法

## 发布

```bash
npm publish --tag beta
```
