import type {
  JSONRPCErrorResponse,
  JSONRPCRequest,
  JSONRPCResultResponse,
} from "@modelcontextprotocol/client";
import { ChildProcess } from "node:child_process";

/**
 * 异步延迟函数
 * @param ms - 延迟毫秒数
 */
export const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** JSON-RPC 请求 ID 计数器 */
let requestId = 1;

/**
 * 通过 stdio 发送 JSON-RPC 请求并等待响应
 *
 * @param process - 子进程对象
 * @param method - JSON-RPC 方法名
 * @param params - 请求参数（可选）
 * @returns Promise 解析为响应结果
 *
 * 工作原理：
 * 1. 构建 JSON-RPC 2.0 请求对象
 * 2. 通过 stdin 发送请求
 * 3. 监听 stdout 接收响应
 * 4. 匹配请求 ID 与响应 ID
 * 5. 60 秒超时保护
 */
export const sendRequest = (
  process: ChildProcess,
  method: string,
  params?: Record<string, unknown>,
): Promise<unknown> => {
  return new Promise((resolve, reject) => {
    const id = requestId++;
    const request: JSONRPCRequest = {
      jsonrpc: "2.0",
      id,
      method,
      params,
    };

    const timeout = setTimeout(() => {
      reject(new Error(`Request ${method} (id=${id}) timed out`));
    }, 60000);

    const stdoutHandler = (data: Buffer) => {
      const output = data.toString();
      const lines = output.split("\n").filter((line) => line.trim());
      for (const line of lines) {
        try {
          const response: JSONRPCErrorResponse & JSONRPCResultResponse =
            JSON.parse(line);
          if (response.id === id) {
            clearTimeout(timeout);
            process.stdout?.removeListener("data", stdoutHandler);
            if (response.error) {
              reject(new Error(`${response.error.message}`));
            } else {
              resolve(response.result);
            }
            return;
          }
        } catch {
          // Ignore parse errors for non-JSON lines
        }
      }
    };

    process.stdout?.on("data", stdoutHandler);
    process.stdin?.write(JSON.stringify(request) + "\n");
  });
};

/**
 * 创建随机标识
 * @returns
 */
export function newId(): string {
  const map = "qwertyuiopasdfghjklzxcvbnmQWERTYUIOPASDFGHJKLZXCVBNM1234567890";
  let str = "";
  for (let i = 0; i < 8; i++) {
    const idx =
      i === 0
        ? Math.floor(Math.random() * (map.length - 10))
        : Math.floor(Math.random() * map.length);
    str += map[idx];
  }
  return str;
} // end newId
