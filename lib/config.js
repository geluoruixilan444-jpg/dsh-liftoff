/**
 * 配置解析：包内默认 + 用户级覆盖。
 *
 * 设计取舍：
 *   - 配置在**注入行收集时**解析（每次索引渲染都会重来），所以"改 JSON + 刷新页面"
 *     就生效，不需要重启 DSH、不需要重建任何产物。
 *   - 任何一处读失败都只记一条 warning 并回落到默认值 —— 一个开机动画的配置文件
 *     没有资格让整个应用起不来。
 *   - 所有数值都在这里收敛到安全区间，运行时那一半就只管用，不再重复校验。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 包内默认配置文件（相对包根）。 */
export const CONFIG_FILE = 'boot-anim.config.json'
/** 用户级覆盖文件（放在 $DSH_HOME 下）。 */
export const USER_CONFIG_FILE = 'dsh-boot-anim.json'

/** 内置预设。新增预设要同时改 runtime/boot.css 与 runtime/boot.js 的 PRESETS。 */
export const PRESETS = Object.freeze(['orbit', 'pulse', 'minimal'])
/** 主题模式：auto 跟随系统深浅色。 */
export const THEMES = Object.freeze(['auto', 'dark', 'light'])

/** 默认值：与 boot-anim.config.json 保持一致（有单测钉住）。 */
export const DEFAULTS = Object.freeze({
  enabled: true,
  preset: 'orbit',
  theme: 'auto',
  title: 'DeepSeek Harness',
  subtitle: '正在启动',
  accent: '',
  background: '',
  minShowMs: 900,
  maxShowMs: 6000,
  fadeMs: 420,
  skipOnInteraction: true,
})

/**
 * 解析 DSH_HOME。与 DSH 自身保持一致的优先级：环境变量 → ~/.dsh。
 * @param {Record<string, string | undefined>} env 进程环境。
 * @param {() => string} homedir 取用户主目录的函数（注入以便测试）。
 * @returns {string} 绝对路径；取不到时返回空串。
 */
export function resolveDshHome(env, homedir) {
  const fromEnv = env && typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (fromEnv.length > 0) return fromEnv
  try {
    return path.join(homedir(), '.dsh')
  } catch {
    return ''
  }
}

/**
 * 把一个值收敛成区间内的整数。
 * @param {unknown} value 原始值。
 * @param {number} fallback 非法时的回退值。
 * @param {number} min 下界。
 * @param {number} max 上界。
 * @returns {number} 结果。
 */
export function clampInt(value, fallback, min, max) {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

/**
 * 取一段有长度上限的文本。
 * @param {unknown} value 原始值。
 * @param {string} fallback 空值回退。
 * @param {number} maxLength 上限（超出截断，避免有人把整个文件塞进标题）。
 * @returns {string} 结果。
 */
export function pickText(value, fallback, maxLength) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (trimmed.length === 0) return fallback
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed
}

/**
 * 收敛成"页面侧可以直接用"的配置对象。
 *
 * 输出只含白名单字段：用户配置文件里多写的键不会被带进注入行，
 * 也就不会被序列化进 index.html。
 *
 * @param {Record<string, unknown>} source 合并后的原始配置。
 * @param {string} version 插件版本（诊断用）。
 * @returns {Record<string, unknown>} 页面侧配置。
 */
export function normalizeConfig(source, version = '0.0.0') {
  const safe = source !== null && typeof source === 'object' ? source : {}
  const maxShowMs = clampInt(safe.maxShowMs, DEFAULTS.maxShowMs, 1200, 60000)
  const minShowMs = Math.min(
    clampInt(safe.minShowMs, DEFAULTS.minShowMs, 0, 20000),
    maxShowMs,
  )
  return {
    version: typeof version === 'string' && version.length > 0 ? version : '0.0.0',
    enabled: safe.enabled !== false,
    preset: PRESETS.includes(safe.preset) ? safe.preset : DEFAULTS.preset,
    theme: THEMES.includes(safe.theme) ? safe.theme : DEFAULTS.theme,
    title: pickText(safe.title, DEFAULTS.title, 48),
    subtitle: pickText(safe.subtitle, DEFAULTS.subtitle, 32),
    accent: pickText(safe.accent, DEFAULTS.accent, 32),
    background: pickText(safe.background, DEFAULTS.background, 32),
    minShowMs,
    maxShowMs,
    fadeMs: clampInt(safe.fadeMs, DEFAULTS.fadeMs, 0, 3000),
    skipOnInteraction: safe.skipOnInteraction !== false,
  }
}

/**
 * 读一个 JSON 对象文件。文件不存在返回 null（用户级覆盖没写是常态，不该报警）；
 * 存在但坏了则记 warning 并返回 null。
 * @param {string} file 绝对路径。
 * @param {string[]} warnings 收集告警。
 * @param {string} label 告警里的文件名。
 * @returns {Record<string, unknown> | null} 结果。
 */
function readJsonObject(file, warnings, label) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error && /** @type {any} */ (error).code === 'ENOENT') return null
    warnings.push(label + ' 读取失败，已忽略：' + describe(error))
    return null
  }
  let parsed
  try {
    parsed = JSON.parse(stripBom(raw))
  } catch (error) {
    warnings.push(label + ' 不是合法 JSON，已忽略：' + describe(error))
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    warnings.push(label + ' 顶层不是对象，已忽略')
    return null
  }
  return /** @type {Record<string, unknown>} */ (parsed)
}

/**
 * 去掉 UTF-8 BOM —— Windows 记事本另存为 UTF-8 时会带上它，JSON.parse 会直接失败。
 * @param {string} text 文件内容。
 * @returns {string} 去 BOM 后的内容。
 */
function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * 取一行错误描述。
 * @param {unknown} error 任意抛出值。
 * @returns {string} 文本。
 */
export function describe(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 解析最终生效的配置。
 * @param {{ packageRoot: string, homeDir?: string, version?: string }} input 解析输入。
 * @returns {{ client: Record<string, unknown>, warnings: string[] }} 页面侧配置与告警。
 */
export function loadConfig(input) {
  const warnings = []
  const packageRoot = typeof input?.packageRoot === 'string' ? input.packageRoot : ''
  const homeDir = typeof input?.homeDir === 'string' ? input.homeDir : ''

  const base = packageRoot
    ? readJsonObject(path.join(packageRoot, CONFIG_FILE), warnings, CONFIG_FILE)
    : null
  if (packageRoot && base === null && !fs.existsSync(path.join(packageRoot, CONFIG_FILE))) {
    warnings.push(CONFIG_FILE + ' 不存在，使用内置默认值')
  }
  const overlay = homeDir
    ? readJsonObject(path.join(homeDir, USER_CONFIG_FILE), warnings, USER_CONFIG_FILE)
    : null

  const merged = { ...DEFAULTS, ...(base ?? {}), ...(overlay ?? {}) }
  return { client: normalizeConfig(merged, input?.version), warnings }
}
