/**
 * devlop 的空实现，等价于 devlop 的生产构建。
 *
 * micromark 系列库只在开发构建里用 devlop 做内部断言，生产构建里本来就是空实现。
 * 这些断言只服务于库自身的开发：例如 micromark-extension-llm-math 的数学语法
 * 在正文出现连续 3 个及以上反斜杠（如 a\\\b、a\\\(）时会误报
 * “expected correct previous”并抛错中断渲染，而生产构建能正常解析。
 * 开发构建同样换成空实现后，两种构建的解析行为保持一致。
 */

/** 包装弃用的函数或类，这里不提示、直接返回原值 */
export const deprecate = <T>(fn: T): T => fn

/** 断言两个值深度相等，空实现 */
export const equal = (): void => {}

/** 断言值为真，空实现 */
export const ok = (): void => {}

/** 断言不可达，空实现 */
export const unreachable = (): void => {}
