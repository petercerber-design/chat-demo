import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import { rspack, type Configuration } from '@rspack/core'

const dev = process.env.NODE_ENV !== 'production'
const targets = ['chrome >= 105', 'edge >= 105', 'safari >= 16', 'firefox >= 110']
const root = path.dirname(fileURLToPath(import.meta.url))
const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { version: string }

/** 智谱 OpenAI 兼容接口的默认地址 */
const ZHIPU_API_ORIGIN = 'https://open.bigmodel.cn/api/paas/v4'
/**
 * 智谱对话接口不返回 CORS 头，浏览器无法直接请求：
 * 开发服务器把 /zhipu-api 代理到开放平台；生产环境用 zhipuApiOrigin 指向同源的转发服务。
 */
const ZHIPU_DEV_PROXY_PATH = '/zhipu-api'
const zhipuDevProxy = [
  {
    context: [ZHIPU_DEV_PROXY_PATH],
    target: 'https://open.bigmodel.cn',
    changeOrigin: true,
    pathRewrite: { '^/zhipu-api': '/api/paas/v4' },
  },
]

/** 百炼 Anthropic 兼容接口的默认地址（华北2·北京，业务空间专属域名；Anthropic 兼容请求体 ≤ 64 MiB、超时 3600s） */
const BAILIAN_API_ORIGIN = 'https://ws-s0qt51nxmu6bukps.cn-beijing.maas.aliyuncs.com/apps/anthropic'
/** 百炼同样不返回 CORS 头：开发服务器把 /bailian-api 代理到业务空间专属域名 */
const BAILIAN_DEV_PROXY_PATH = '/bailian-api'
const bailianDevProxy = [
  {
    context: [BAILIAN_DEV_PROXY_PATH],
    target: 'https://ws-s0qt51nxmu6bukps.cn-beijing.maas.aliyuncs.com',
    changeOrigin: true,
    pathRewrite: { '^/bailian-api': '/apps/anthropic' },
  },
]

/** Kimi OpenAI 兼容接口的默认地址（Kimi API 开放平台国内站；单轮输出上限 1,048,576） */
const KIMI_API_ORIGIN = 'https://api.moonshot.cn/v1'
/** Kimi 不返回 CORS 头（OPTIONS 预检 404），浏览器无法直接请求：开发服务器把 /kimi-api 代理到 api.moonshot.cn */
const KIMI_DEV_PROXY_PATH = '/kimi-api'
const kimiDevProxy = [
  {
    context: [KIMI_DEV_PROXY_PATH],
    target: 'https://api.moonshot.cn',
    changeOrigin: true,
    pathRewrite: { '^/kimi-api': '/v1' },
  },
]

const cssLoader = {
  loader: 'builtin:lightningcss-loader',
  options: { targets },
}

type ConfigOptions = {
  /** 公开 API 的地址，注入为 __API_ORIGIN__ */
  apiOrigin?: string
  /** 智谱 OpenAI 兼容接口的地址，注入为 __ZHIPU_API_ORIGIN__ */
  zhipuApiOrigin?: string
  /** 百炼 Anthropic 兼容接口的地址（以 /apps/anthropic 结尾），注入为 __BAILIAN_API_ORIGIN__ */
  bailianApiOrigin?: string
  /** Kimi OpenAI 兼容接口的地址（以 /v1 结尾），注入为 __KIMI_API_ORIGIN__ */
  kimiApiOrigin?: string
  /** 开发服务器配置，支持本地接口代理 */
  devServer?: Configuration['devServer']
}

/** 创建构建配置，支持自定义 API 地址和开发服务器选项 */
export const createConfig = ({
  apiOrigin = 'https://api.deepseek.com',
  zhipuApiOrigin = dev ? ZHIPU_DEV_PROXY_PATH : ZHIPU_API_ORIGIN,
  bailianApiOrigin = dev ? BAILIAN_DEV_PROXY_PATH : BAILIAN_API_ORIGIN,
  kimiApiOrigin = dev ? KIMI_DEV_PROXY_PATH : KIMI_API_ORIGIN,
  devServer,
}: ConfigOptions = {}): Configuration => ({
  mode: dev ? 'development' : 'production',
  entry: './src/main.tsx',
  output: {
    path: path.resolve(root, 'dist'),
    // 运行时按当前脚本地址推导资源路径，file:// 下异步 chunk、字体都按相对位置加载
    publicPath: 'auto',
    filename: 'static/js/[name].[contenthash:8].js',
    chunkFilename: 'static/js/async/[name].[contenthash:8].js',
    cssFilename: 'static/css/[name].[contenthash:8].css',
    cssChunkFilename: 'static/css/async/[name].[contenthash:8].css',
    assetModuleFilename: 'static/media/[name].[contenthash:8][ext]',
    clean: true,
  },
  devtool: dev ? 'cheap-module-source-map' : false,
  // 开发模式预编译异步模块，保持首次加载代码高亮和公式时的页面状态
  lazyCompilation: false,
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
    // 将 .js 导入路径解析到同名 .ts、.tsx 或 .js 文件
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
    /**
     * 开发模式下依赖会按 `development` 条件解析到库的开发构建，micromark 系列库的
     * 开发构建带 devlop 断言，遇到连续 3 个及以上反斜杠这类正常正文会误报并中断渲染；
     * 生产构建里这些断言本就是空实现，所以开发构建也换成空实现，保持两者行为一致。
     */
    alias: dev ? { devlop$: path.resolve(root, 'src/utils/devlop.ts') } : undefined,
  },
  module: {
    // CSS Modules 使用默认导出：`import styles from './x.module.css'`
    parser: { 'css/module': { namedExports: false } },
    generator: { 'css/module': { localIdentName: '[local]-[hash:6]' } },
    rules: [
      { test: /\.module\.css$/, type: 'css/module', use: [cssLoader] },
      { test: /\.css$/, exclude: /\.module\.css$/, type: 'css', use: [cssLoader] },
      {
        test: /\.(j|t)sx?$/,
        exclude: /[\\/]node_modules[\\/]/,
        loader: 'builtin:swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic', development: dev } },
            externalHelpers: true,
          },
          env: { targets },
        },
        type: 'javascript/auto',
      },
      { test: /\.(woff2?|ttf)$/, type: 'asset/resource' },
    ],
  },
  plugins: [
    // 经典 defer 脚本支持 file:// 页面的资源加载
    new rspack.HtmlRspackPlugin({
      template: './src/index.html',
      scriptLoading: 'defer',
      favicon: './src/assets/icons/favicon.ico',
      meta: { 'application-version': version },
    }),
    new rspack.DefinePlugin({
      __API_ORIGIN__: JSON.stringify(apiOrigin),
      __ZHIPU_API_ORIGIN__: JSON.stringify(zhipuApiOrigin),
      __BAILIAN_API_ORIGIN__: JSON.stringify(bailianApiOrigin),
      __KIMI_API_ORIGIN__: JSON.stringify(kimiApiOrigin),
    }),
    new rspack.CopyRspackPlugin({
      patterns: [{ from: path.resolve(root, 'LICENSE'), to: 'LICENSE', toType: 'file' }],
    }),
  ],
  performance: { hints: false },
  devServer: {
    port: 8637,
    // 智谱、百炼与 Kimi 的对话接口都不支持浏览器直连，开发时统一经开发服务器转发
    proxy: [...zhipuDevProxy, ...bailianDevProxy, ...kimiDevProxy],
    /**
     * 开发服务器按扩展名推断 Content-Type 时没有 .ico 的映射，图标会以无类型响应返回；
     * 这里补上标准类型，避免部分浏览器拒绝加载。
     */
    headers: (req): Record<string, string> => {
      const isFavicon = req.url?.split('?')[0] === '/favicon.ico'
      return isFavicon ? { 'Content-Type': 'image/x-icon' } : {}
    },
    ...devServer,
  },
})

// eslint-disable-next-line import/no-default-export
export default defineConfig(createConfig())
