/**
 * dsh-boot-anim —— 宿主半边。
 *
 * 只做一件事：向 webserver/index-inject 贡献两行结构化注入（样式 + 运行时脚本），
 * 它们在页面加载时把启动动画覆盖层挂到 body 上，应用挂载后整层淡出并被移除。
 *
 * 为什么只能这样挂（这些是约束，不是偏好）：
 *   1. 桌面壳（Electron）的 index.html 是安装包里的静态 dist 直出，
 *      webServer.tapIndex() 永远不生效 —— 唯一能改页面的通道就是
 *      webserver/index-inject 的结构化行。
 *   2. 那个订阅必须**同步**注册。对象级 inject 会把 apply 推迟到服务就绪之后，
 *      而桌面壳的注入表是宿主启动时收集一次、没有刷新路径；订阅晚于那次收集，
 *      注入行就永远进不了表。所以 inject 是空数组、apply 第一件事就是 ctx.on。
 *   3. 注入行只用 kind:'script'，绝不用 kind:'script-src'。后者在桌面壳上是
 *      await loadScript(src)，失败即 reject，而那个 reject 会把 __DSH_BOOT_READY__
 *      打掉 —— 整个应用起不来。kind:'script' 是 createElement + textContent + append，
 *      没有 await，不可能失败。
 *   4. 产物里没有任何第三方 import（只有 node: 内建），所以不存在"依赖解析不到
 *      ⇒ 模块求值即抛 ⇒ fiber FAILED"这条路径。任何一步出错都只 warn 并跳过。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadConfig, resolveDshHome, describe } from './lib/config.js'

/** Cordis 诊断用的插件名。 */
export const name = 'boot-anim'

/** 没有必需服务：注入行必须是同步注册的，不能等任何服务就绪。 */
export const inject = []

/** 运行时文件目录（相对包根）。 */
const RUNTIME_DIR = 'runtime'

/** 页面侧读取部署期配置用的全局名。 */
const BOOTSTRAP_GLOBAL = '__DSH_BOOT_ANIM__'

/** 包根：注入行要按绝对路径读 runtime/ 下的两个文本文件。 */
const PACKAGE_ROOT = fileURLToPath(new URL('.', import.meta.url))

/**
 * 读版本号。失败回落 0.0.0 —— 版本号只用于诊断，没有资格让模块求值失败。
 * @returns {string} 版本。
 */
function readVersion() {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
    return typeof parsed.version === 'string' ? parsed.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

/** 与 package.json 的 version 保持一致（有单测钉住）。 */
export const VERSION = readVersion()

/**
 * 造一个"按 mtime+size 缓存"的运行时文件读取器。
 *
 * 缓存的意义不只是省 IO：桌面壳只在宿主启动时收集一次注入表，所以运行时文本是否
 * 新鲜由那次收集决定；在 dsh web 的直出形态里每次索引渲染都会重新收集，于是改完
 * runtime/boot.js 刷新页面即可生效，不必重启、不必重建。
 *
 * @param {string} packageRoot 包根目录。
 * @returns {(file: string) => string} 读取器。
 */
function makeRuntimeReader(packageRoot) {
  const cache = new Map()
  return (file) => {
    const target = path.join(packageRoot, RUNTIME_DIR, file)
    const stat = fs.statSync(target)
    const hit = cache.get(file)
    if (hit !== undefined && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.text
    const text = fs.readFileSync(target, 'utf8')
    cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, text })
    return text
  }
}

/**
 * 插件主体。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 */
export function apply(ctx) {
  const homeDir = resolveDshHome(process.env, os.homedir)
  const readRuntime = makeRuntimeReader(PACKAGE_ROOT)

  /**
   * 记一条 warn。日志本身不该成为失败原因。
   * @param {string} message 文本。
   */
  const warn = (message) => {
    try {
      ctx.logger?.warn?.('[' + name + '] ' + message)
    } catch {
      /* 忽略 */
    }
  }

  // 注入行：同步注册，一次 push 两行，保证相邻且顺序确定
  // （style 必须排在 script 之前，否则脚本建 DOM 时会有一瞬没有样式）。
  ctx.on('webserver/index-inject', (table) => {
    if (!Array.isArray(table)) return
    try {
      const { client, warnings } = loadConfig({ packageRoot: PACKAGE_ROOT, homeDir, version: VERSION })
      for (const warning of warnings) warn(warning)
      if (client.enabled === false) return

      const bootstrap = 'globalThis.' + BOOTSTRAP_GLOBAL + '=' + JSON.stringify(client) + ';\n'
      table.push(
        // ① 样式先到：覆盖层的底色、层级、动画。
        { kind: 'style', text: readRuntime('boot.css') },
        // ② 运行时。placement:'body' 让它在 dsh web 的直出形态里落在 <body> 开头，
        //    早于 head 里那个 type="module" 的 shell 脚本执行（模块脚本是 defer 语义），
        //    所以覆盖层在原生启动页出现之前就占住了视口。
        { kind: 'script', placement: 'body', text: bootstrap + readRuntime('boot.js') },
      )
    } catch (error) {
      // 失败只是"没有启动动画"，绝不能让索引渲染失败。
      warn('注入行生成失败，页面将回落到原生外观：' + describe(error))
    }
  })
}
