import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  DEFAULTS,
  clampInt,
  loadConfig,
  normalizeConfig,
  pickText,
  resolveDshHome,
} from '../lib/config.js'

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))

/** 造一个临时 DSH_HOME。 */
function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dshba-'))
}

test('包内默认配置与 DEFAULTS 一致', () => {
  const file = path.join(PACKAGE_ROOT, 'boot-anim.config.json')
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(onDisk, { ...DEFAULTS })
})

test('无覆盖文件时返回包内默认值', () => {
  const { client, warnings } = loadConfig({ packageRoot: PACKAGE_ROOT, homeDir: tempHome(), version: '9.9.9' })
  assert.equal(warnings.length, 0)
  assert.equal(client.enabled, true)
  assert.equal(client.preset, 'orbit')
  assert.equal(client.version, '9.9.9')
  assert.equal(client.maxShowMs, DEFAULTS.maxShowMs)
})

test('用户级覆盖只改它写明的键', () => {
  const home = tempHome()
  fs.writeFileSync(path.join(home, 'dsh-boot-anim.json'), JSON.stringify({ preset: 'pulse', title: '自留地' }))
  const { client } = loadConfig({ packageRoot: PACKAGE_ROOT, homeDir: home, version: '1.0.0' })
  assert.equal(client.preset, 'pulse')
  assert.equal(client.title, '自留地')
  assert.equal(client.subtitle, DEFAULTS.subtitle)
})

test('带 BOM 的配置文件也能读（Windows 记事本场景）', () => {
  const home = tempHome()
  fs.writeFileSync(path.join(home, 'dsh-boot-anim.json'), '\ufeff' + JSON.stringify({ enabled: false }))
  const { client, warnings } = loadConfig({ packageRoot: PACKAGE_ROOT, homeDir: home, version: '1.0.0' })
  assert.equal(warnings.length, 0)
  assert.equal(client.enabled, false)
})

test('坏 JSON 只记 warning 并回退默认值', () => {
  const home = tempHome()
  fs.writeFileSync(path.join(home, 'dsh-boot-anim.json'), '{ 这不是 JSON')
  const { client, warnings } = loadConfig({ packageRoot: PACKAGE_ROOT, homeDir: home, version: '1.0.0' })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /dsh-boot-anim\.json/)
  assert.equal(client.preset, DEFAULTS.preset)
})

test('未知预设/主题回落默认', () => {
  const client = normalizeConfig({ preset: 'nope', theme: 'neon' })
  assert.equal(client.preset, DEFAULTS.preset)
  assert.equal(client.theme, DEFAULTS.theme)
})

test('数值收敛到安全区间', () => {
  assert.equal(clampInt(-5, 900, 0, 20000), 0)
  assert.equal(clampInt(1e9, 900, 0, 20000), 20000)
  assert.equal(clampInt('abc', 900, 0, 20000), 900)
  assert.equal(clampInt(12.6, 0, 0, 100), 13)

  const low = normalizeConfig({ minShowMs: -1, maxShowMs: 10, fadeMs: 99999 })
  assert.equal(low.maxShowMs, 1200, 'maxShowMs 有下限')
  assert.equal(low.minShowMs, 0)
  assert.equal(low.fadeMs, 3000, 'fadeMs 有上限')

  const inverted = normalizeConfig({ minShowMs: 50000, maxShowMs: 5000 })
  assert.ok(inverted.minShowMs <= inverted.maxShowMs, 'minShowMs 不得超过 maxShowMs')
})

test('文本字段有长度上限且空白回落默认', () => {
  assert.equal(pickText('   ', 'fallback', 10), 'fallback')
  assert.equal(pickText(123, 'fallback', 10), 'fallback')
  assert.equal(pickText('abcdefghijklmno', 'fallback', 5), 'abcde')
})

test('多余字段不会被带进页面配置', () => {
  const client = normalizeConfig({ evil: 'x'.repeat(100), __proto__: { polluted: true } })
  assert.equal('evil' in client, false)
  assert.equal('polluted' in client, false)
})

test('resolveDshHome 优先环境变量，其次 ~/.dsh', () => {
  assert.equal(resolveDshHome({ DSH_HOME: ' D:/x ' }, () => 'C:/Users/a'), 'D:/x')
  assert.equal(resolveDshHome({}, () => 'C:/Users/a'), path.join('C:/Users/a', '.dsh'))
  assert.equal(resolveDshHome({ DSH_HOME: '   ' }, () => 'C:/Users/a'), path.join('C:/Users/a', '.dsh'))
})
