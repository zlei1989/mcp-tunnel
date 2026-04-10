/**
 * 日志工具模块
 *
 * 提供统一格式的日志记录功能，支持以下特性：
 * - 时间戳格式化 hh:mm:ss
 * - 日志级别 (info/warn/error)
 * - 日志前缀支持
 * - 子日志器 (child) 支持
 * - 额外参数 JSON 序列化
 *
 * @module shared/logger
 */

/**
 * 获取当前时间戳字符串
 *
 * 返回格式化为 hh:mm:ss 的时间戳字符串，用于日志输出。
 *
 * @returns string - 格式化的时间戳字符串，如 14:30:25
 *
 * @example
 * ```typescript
 * console.log(timestamp()); // 输出: 14:30:25
 * ```
 */
export function timestamp(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `[${hh}:${mm}:${ss}]`;
}

/**
 * 日志级别
 *
 * 支持三种日志级别：
 * - info: 信息日志，记录正常业务流程
 * - warn: 警告日志，记录潜在问题
 * - error: 错误日志，记录严重问题
 */
export type LogLevel = "info" | "warn" | "error";

/**
 * Logger 类 - 日志记录器
 *
 * 提供格式化日志输出功能，支持链式调用和子日志器创建。
 *
 * @example
 * ```typescript
 * const logger = new Logger('Server');
 * logger.info('Server started', { port: 8080 });
 * // 输出: 14:30:25 [Server] [INFO] Server started {"port":8080}
 *
 * const childLogger = logger.child('Database');
 * childLogger.info('Connected');
 * // 输出: 14:30:25 [Server:Database] [INFO] Connected
 * ```
 */
export class Logger {
  /**
   * 创建 Logger 实例
   * @param prefix - 日志前缀，用于标识日志来源
   */
  constructor(private prefix: string = "") {}

  /**
   * 格式化日志消息
   *
   * 将日志级别、消息和额外参数格式化为统一的日志字符串。
   *
   * @param level - 日志级别
   * @param message - 日志消息
   * @param args - 额外参数，会被序列化后追加到消息后
   * @returns string - 格式化后的日志字符串
   *
   * @example
   * ```typescript
   * const logger = new Logger('Test');
   * logger.format('info', 'message', { key: 'value' });
   * // 返回: 14:30:25 [Test] [INFO] message {"key":"value"}
   * ```
   * @internal
   */
  private format(level: LogLevel, message: string, ...args: unknown[]): string {
    const parts = [timestamp()];
    if (this.prefix) parts.push(`[${this.prefix}]`);
    parts.push(`[${level.toUpperCase()}]`, message);
    if (args.length > 0) {
      parts.push(
        ...args.map((arg) => {
          if (arg instanceof Error) return arg.message;
          if (typeof arg === "object") {
            try {
              return JSON.stringify(arg);
            } catch {
              return String(arg);
            }
          }
          return String(arg);
        }),
      );
    }
    return parts.join(" ");
  }

  /**
   * 输出信息日志
   *
   * 记录一般业务流程信息，使用 console.info 输出。
   *
   * @param message - 日志消息
   * @param args - 额外参数，支持任意类型，会被 JSON 序列化
   * @returns void
   *
   * @example
   * ```typescript
   * const logger = new Logger('App');
   * logger.info('User logged in', { userId: 123 });
   * // 控制台输出: 14:30:25 [App] [INFO] User logged in {"userId":123}
   * ```
   */
  info(message: string, ...args: unknown[]): void {
    console.info(this.format("info", message, ...args));
  }

  /**
   * 输出警告日志
   *
   * 记录潜在问题或异常情况，使用 console.warn 输出。
   *
   * @param message - 日志消息
   * @param args - 额外参数，支持任意类型，会被 JSON 序列化
   * @returns void
   *
   * @example
   * ```typescript
   * const logger = new Logger('App');
   * logger.warn('Deprecated API called', { api: 'oldMethod' });
   * ```
   */
  warn(message: string, ...args: unknown[]): void {
    console.warn(this.format("warn", message, ...args));
  }

  /**
   * 输出错误日志
   *
   * 记录严重错误或异常，使用 console.error 输出。
   * Error 对象会输出其 message 属性。
   *
   * @param message - 日志消息
   * @param args - 额外参数，支持任意类型，会被 JSON 序列化
   * @returns void
   *
   * @example
   * ```typescript
   * const logger = new Logger('App');
   * logger.error('Connection failed', new Error('ECONNREFUSED'));
   * // 控制台输出: 14:30:25 [App] [ERROR] Connection failed ECONNREFUSED
   * ```
   */
  error(message: string, ...args: unknown[]): void {
    console.error(this.format("error", message, ...args));
  }

  /**
   * 创建子日志器
   *
   * 创建一个带有额外前缀的子日志器，用于细分子模块的日志。
   * 子日志器会继承父日志器的前缀，格式为 "父前缀:子前缀"。
   *
   * @param prefix - 子日志器的前缀
   * @returns Logger - 新的子日志器实例
   *
   * @example
   * ```typescript
   * const logger = new Logger('Server');
   * const httpLogger = logger.child('HTTP');
   * const wsLogger = logger.child('WebSocket');
   *
   * httpLogger.info('Request');  // hh:mm:ss [Server:HTTP] [INFO] Request
   * wsLogger.info('Connected');  // hh:mm:ss [Server:WebSocket] [INFO] Connected
   * ```
   */
  child(prefix: string): Logger {
    return new Logger(this.prefix ? `${this.prefix}:${prefix}` : prefix);
  }
}

/**
 * 默认 Logger 实例
 *
 * 无前缀的全局日志记录器，适用于简单的日志输出。
 *
 * @example
 * ```typescript
 * import { logger } from './logger';
 *
 * logger.info('Application started');
 * logger.error('Something went wrong');
 * ```
 */
export const logger = new Logger();

/**
 * 创建带前缀的 Logger
 *
 * 工厂函数，用于创建带有指定前缀的日志记录器。
 *
 * @param prefix - 日志前缀，用于标识日志来源模块
 * @returns Logger - 带有指定前缀的日志记录器实例
 *
 * @example
 * ```typescript
 * import { createLogger } from './logger';
 *
 * const serverLogger = createLogger('Server');
 * serverLogger.info('Server started', { port: 8080 });
 * // 控制台输出: 14:30:25 [Server] [INFO] Server started {"port":8080}
 *
 * // 等价于
 * const serverLogger2 = new Logger('Server');
 * ```
 */
export function createLogger(prefix: string): Logger {
  return new Logger(prefix);
}
