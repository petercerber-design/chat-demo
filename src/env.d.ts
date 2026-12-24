declare module '*.module.css' {
  const classes: Record<string, string>
  export default classes
}

declare module '*.css' {}

/** 公开 API 的地址，见 rspack.config.ts 的 createConfig */
declare const __API_ORIGIN__: string

/** 智谱 OpenAI 兼容接口的地址，见 rspack.config.ts 的 createConfig */
declare const __ZHIPU_API_ORIGIN__: string

/** 百炼 Anthropic 兼容接口的地址（以 /apps/anthropic 结尾），见 rspack.config.ts 的 createConfig */
declare const __BAILIAN_API_ORIGIN__: string

/** Kimi OpenAI 兼容接口的地址（以 /v1 结尾），见 rspack.config.ts 的 createConfig */
declare const __KIMI_API_ORIGIN__: string

/** Prism 语言包通过副作用注册到全局 Prism */
declare module 'prismjs/components/*' {}

/** KaTeX 化学公式扩展通过副作用注册到 KaTeX */
declare module 'katex/contrib/mhchem' {}
