import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))

/** 造一个最小的 Cordis 上下文：只记事件处理函数与日志。 */
function fakeCtx() {
  const handlers = new Map()
  const warnings = []
  return {
    handlers,
    warnings,
    on(event, fn) {
      handlers.set(event, fn)
    },
    logger: { warn: (m) => warnings.push(m), info() {} },
    get() {
      return undefined
    },
    inject() {
      throw new Error('inject 不应被调用：注入行必须同步注册')
    },
  }
}

/** 在隔离的 DSH_HOME 下跑一次 apply，并把注入表拿回来。 */
async function collectRows(overlay = null) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dshba-inj-'))
  if (overlay !== null) {
    fs.writeFileSync(path.join(home, 'dsh-boot-anim.json'), JSON.stringify(overlay))
  }
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const mod = await import('../index.js?t=' + Date.now())
    const ctx = fakeCtx()
    mod.apply(ctx)
    const handler = ctx.handlers.get('webserver/index-inject')
    assert.equal(typeof handler, 'function', '必须同步注册 index-inject 订阅')
    const table = []
    handler(table)
    return { table, ctx, mod }
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
  }
}

test('插件导出 name 与 inject', async () => {
  const { mod } = await collectRows()
  assert.equal(mod.name, 'boot-anim')
  assert.deepEqual(mod.inject, [], 'inject 必须为空：apply 不能等任何服务')
})

test('注入两行，style 在 script 之前，目标值是数组', async () => {
  const { table } = await collectRows()
  assert.equal(table.length, 2)
  assert.equal(table[0].kind, 'style')
  assert.equal(table[1].kind, 'script')
  assert.equal(typeof table[0].text, 'string')
  assert.ok(table[0].text.includes('.dshba-root'), '样式里应当有覆盖层根选择器')
})

test('脚本行放在 body 里且带配置引导', async () => {
  const { table } = await collectRows()
  assert.equal(table[1].placement, 'body')
  assert.ok(table[1].text.startsWith('globalThis.__DSH_BOOT_ANIM__='), '第一句必须是配置引导')
  assert.ok(table[1].text.includes('__DSH_BOOT_ANIM_STARTED__'), '运行时要带重入守卫')
})

test('绝不使用 script-src（失败会打掉启动握手）', async () => {
  const { table } = await collectRows()
  for (const row of table) assert.notEqual(row.kind, 'script-src')
})

test('enabled:false 时一行都不注入（整层不出现）', async () => {
  const { table } = await collectRows({ enabled: false })
  assert.equal(table.length, 0)
})

test('运行时脚本在严格模式下能通过语法检查', () => {
  const src = fs.readFileSync(path.join(PACKAGE_ROOT, 'runtime', 'boot.js'), 'utf8')
  assert.doesNotThrow(() => new vm.Script(src, { filename: 'boot.js' }))
})

test('版本号与 package.json 一致', async () => {
  const { mod } = await collectRows()
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
  assert.equal(mod.VERSION, pkg.version)
})

test('bundle patch 的 name 与包名一致，且指向真实文件', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
  const patch = pkg.dsh?.bundle?.patch
  assert.equal(patch, './cordis.patch.yml')
  const text = fs.readFileSync(path.join(PACKAGE_ROOT, 'cordis.patch.yml'), 'utf8')
  assert.match(text, new RegExp('name:\\s*' + pkg.name + '\\s*$', 'm'), 'loader 只认与包名一致的 name')
  assert.equal(pkg.dsh?.compatibility?.dsh, '>=0.2.0-rc.1 <0.3.0-0')
})

test('files 白名单覆盖所有运行期文件', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
  const files = pkg.files
  for (const required of ['index.js', 'lib', 'runtime', 'cordis.patch.yml', 'boot-anim.config.json']) {
    assert.ok(files.includes(required), 'files 缺少 ' + required)
  }
  assert.equal('./' + pkg.main, pkg.exports['.'], 'main 与 exports 必须指向同一入口')
})
