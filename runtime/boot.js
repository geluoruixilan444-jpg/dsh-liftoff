/*
 * dsh-boot-anim — 注入到 index.html 的浏览器运行时。
 *
 * 这个文件是**脚本文本**，不是模块：宿主把它整个读出来，作为一个
 * { kind: 'script', placement: 'body' } 的结构化注入行塞进 index.html。
 *
 * 硬约束（别改）：
 *   - 求值期间**绝不能抛异常**。整个文件是一个带 try 的 IIFE，任何一步失败都只是
 *     "这层没了"，界面照常出现。
 *   - 覆盖层挂在 document.body 上、**不放进 #root**：内核用 hydrateRoot 接管 #root
 *     里已有的启动页 DOM，往里塞节点会造成 hydration 内容不匹配。
 *   - 这块屏是装饰品，**没有任何一种失败可以合理地扣住用户**：素材/样式没加载、
 *     内核一直不就绪、内核启动失败 —— 每一条都有上界，并且点击/按键在任何阶段都能
 *     立刻进入。
 *
 * 它做的两件事：
 *   ① 在应用挂载前占住视口，播一段轻量入场动画；
 *   ② 应用真正挂载后整层淡出并从 DOM 移除，不留下任何盖住界面的东西。
 */
;(function (global) {
  'use strict'

  var NS = '__DSH_BOOT_ANIM__'

  // 只跑一次：重复注入行、重复挂载都安全忽略。
  if (global.__DSH_BOOT_ANIM_STARTED__ === true) return
  var raw = global[NS]
  if (raw === null || typeof raw !== 'object') return
  var doc = global.document
  if (doc === null || typeof doc !== 'object') return
  if (typeof doc.createElement !== 'function') return
  global.__DSH_BOOT_ANIM_STARTED__ = true

  var PRESETS = ['orbit', 'pulse', 'minimal']

  /**
   * 收敛成区间内的整数。宿主已经收敛过一次，这里再兜一次底 ——
   * 页面侧不能假设全局变量一定来自我们自己的宿主。
   */
  function clampInt(value, fallback, min, max) {
    if (typeof value !== 'number' || !isFinite(value)) return fallback
    return Math.min(max, Math.max(min, Math.round(value)))
  }

  /** 取一段带上限的文本。 */
  function pickText(value, fallback, maxLength) {
    if (typeof value !== 'string') return fallback
    var trimmed = value.replace(/^\s+|\s+$/g, '')
    if (trimmed.length === 0) return fallback
    return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed
  }

  /** 把宿主给的原始配置收敛成运行时配置。 */
  function normalize(source) {
    return {
      version: typeof source.version === 'string' ? source.version : 'unknown',
      enabled: source.enabled !== false,
      preset: PRESETS.indexOf(source.preset) >= 0 ? source.preset : 'orbit',
      theme: source.theme === 'dark' || source.theme === 'light' ? source.theme : 'auto',
      title: pickText(source.title, 'DeepSeek Harness', 48),
      subtitle: pickText(source.subtitle, '正在启动', 32),
      accent: pickText(source.accent, '', 32),
      background: pickText(source.background, '', 32),
      minShowMs: clampInt(source.minShowMs, 900, 0, 20000),
      maxShowMs: clampInt(source.maxShowMs, 6000, 1200, 60000),
      fadeMs: clampInt(source.fadeMs, 420, 0, 3000),
      skipOnInteraction: source.skipOnInteraction !== false,
    }
  }

  var cfg = normalize(raw)
  var state = {
    phase: 'init',
    reason: null,
    appReady: false,
    readyVia: null,
    kernelFailed: false,
    startedAt: 0,
    polls: 0,
  }

  var root = null
  var leaving = false
  var timers = []
  var observer = null
  var listenerPairs = []

  /** 单调时间；performance 不可用就退回 Date。 */
  function now() {
    var perf = global.performance
    if (perf && typeof perf.now === 'function') return perf.now()
    return Date.now()
  }

  /** 压一个定时器并记账（离开时统一清掉）。 */
  function later(fn, ms) {
    var id = global.setTimeout(fn, ms)
    timers.push(id)
    return id
  }

  /** 对外的诊断/控制面：window.__DSH_BOOT_ANIM__。 */
  var api = {
    version: cfg.version,
    config: cfg,
    state: state,
    /** 当前覆盖层是否还在 DOM 里。 */
    present: function () {
      return root !== null && root.parentNode !== null
    },
    /** 手动让开（调试/测试用；正常运行不会调用）。 */
    dismiss: function (reason) {
      leave(typeof reason === 'string' && reason.length > 0 ? reason : 'api')
    },
  }
  global[NS] = api

  /** 系统是否要求"减少动态效果"。 */
  function prefersReducedMotion() {
    try {
      var mm = global.matchMedia
      if (typeof mm !== 'function') return false
      return mm('(prefers-reduced-motion: reduce)').matches === true
    } catch (error) {
      return false
    }
  }

  /** 建 DOM。只有静态标记走 innerHTML，用户文本一律 textContent。 */
  function build(reduced) {
    var el = doc.createElement('div')
    el.className = 'dshba-root'
    el.setAttribute('data-dsh-boot-anim', cfg.version)
    el.setAttribute('data-preset', cfg.preset)
    el.setAttribute('data-theme', cfg.theme)
    el.setAttribute('data-state', 'shown')
    el.setAttribute('role', 'dialog')
    el.setAttribute('aria-label', '启动动画')
    el.setAttribute('aria-busy', 'true')
    el.style.setProperty('--dshba-fade', cfg.fadeMs + 'ms')
    if (cfg.accent.length > 0) el.style.setProperty('--dshba-accent', cfg.accent)
    if (cfg.background.length > 0) el.style.setProperty('--dshba-bg', cfg.background)
    if (reduced) el.setAttribute('data-reduced', '1')

    var stage = doc.createElement('div')
    stage.className = 'dshba-stage'

    var mark = doc.createElement('div')
    mark.className = 'dshba-mark'
    mark.innerHTML =
      '<svg class="dshba-ring" viewBox="0 0 120 120" aria-hidden="true" focusable="false">' +
      '<circle class="dshba-ring-track" cx="60" cy="60" r="50"></circle>' +
      '<circle class="dshba-ring-arc" cx="60" cy="60" r="50"></circle>' +
      '</svg>' +
      '<span class="dshba-halo" aria-hidden="true"></span>' +
      '<span class="dshba-core" aria-hidden="true"></span>'

    var word = doc.createElement('div')
    word.className = 'dshba-word'
    word.setAttribute('aria-hidden', 'true')
    // 逐字入场：只对短标题做，否则 DOM 节点太多反而卡。
    if (!reduced && cfg.title.length <= 32) {
      for (var i = 0; i < cfg.title.length; i += 1) {
        var ch = doc.createElement('span')
        ch.className = 'dshba-ch'
        ch.style.animationDelay = 180 + i * 42 + 'ms'
        ch.textContent = cfg.title.charAt(i) === ' ' ? '\u00a0' : cfg.title.charAt(i)
        word.appendChild(ch)
      }
    } else {
      word.textContent = cfg.title
    }

    var sub = doc.createElement('div')
    sub.className = 'dshba-sub'
    sub.textContent = cfg.subtitle

    var bar = doc.createElement('div')
    bar.className = 'dshba-bar'
    bar.setAttribute('aria-hidden', 'true')
    bar.appendChild(doc.createElement('i'))

    stage.appendChild(mark)
    stage.appendChild(word)
    stage.appendChild(sub)
    stage.appendChild(bar)
    el.appendChild(stage)
    return el
  }

  /**
   * 内核就绪的判据。
   *
   * 页面加载那一刻 #root 是空的（内核启动页还没建），所以"没有 [data-dsh-boot]"
   * 不能当就绪 —— 那会在第一帧就误判。真正的信号是：**内核启动页出现过、然后被
   * 应用替换掉了**（uiRenderer.mount 用 hydrateRoot 接管 #root 里的启动页 DOM，
   * BootHandoff 在 layout effect 之后把它换成真正的应用树）。
   */
  function appMounted() {
    var container = doc.getElementById('root')
    if (container === null || container === undefined) return false
    var children = container.children
    if (children === undefined || children.length === 0) return false
    for (var i = 0; i < children.length; i += 1) {
      var child = children[i]
      if (child && typeof child.hasAttribute === 'function' && !child.hasAttribute('data-dsh-boot')) {
        return true
      }
    }
    return false
  }

  /** 内核启动失败：它会把启动页卡片换成失败清单，并且永远不挂应用。 */
  function kernelFailed() {
    var bootEl = doc.querySelector('[data-dsh-boot]')
    if (bootEl === null || bootEl === undefined) return false
    var text = bootEl.textContent || ''
    return text.indexOf('Failed to load plugins') >= 0 || text.indexOf('did not activate') >= 0
  }

  /** 标记应用已就绪，并立刻尝试离开（可能还要等最短展示时间）。 */
  function markReady(via) {
    if (state.appReady) return
    state.appReady = true
    state.readyVia = via
    maybeLeave()
  }

  /**
   * 到点了就尝试离开：必须"应用已就绪"且"已过最短展示时间"。
   * 没到最短时间就补一个定时器，不做忙等。
   */
  function maybeLeave() {
    if (leaving) return
    if (!state.appReady) return
    var elapsed = now() - state.startedAt
    if (elapsed < cfg.minShowMs) {
      later(maybeLeave, cfg.minShowMs - elapsed + 16)
      return
    }
    leave('app-ready')
  }

  /** 盯住内核就绪：MutationObserver 抓快路径，定时轮询兜底。 */
  function watchAppReady() {
    if (global.__DSH_BOOT_READY__ === true) markReady('global')

    var Ctor = global.MutationObserver
    if (typeof Ctor === 'function') {
      try {
        observer = new Ctor(function () {
          if (appMounted()) markReady('mutation')
        })
        var container = doc.getElementById('root')
        if (container !== null && container !== undefined) {
          observer.observe(container, { childList: true })
        }
      } catch (error) {
        observer = null
      }
    }

    function poll() {
      if (leaving) return
      state.polls += 1
      if (global.__DSH_BOOT_READY__ === true) {
        markReady('global')
        return
      }
      if (appMounted()) {
        markReady('poll')
        return
      }
      later(poll, 120)
    }
    later(poll, 60)
  }

  /** 盯住内核启动失败：让开得早一点，用户才能读到失败原因。 */
  function watchKernelFailure() {
    function poll() {
      if (leaving) return
      if (kernelFailed()) {
        state.kernelFailed = true
        later(function () {
          leave('kernel-failed')
        }, 900)
        return
      }
      later(poll, 240)
    }
    later(poll, 400)
  }

  /** 用户碰了就立刻让开（默认开启）。 */
  function onInteract() {
    if (!cfg.skipOnInteraction) return
    leave('interaction')
  }

  function watchInteraction() {
    var types = ['pointerdown', 'keydown', 'touchstart', 'wheel']
    for (var i = 0; i < types.length; i += 1) {
      var options = { passive: true, capture: true }
      try {
        global.addEventListener(types[i], onInteract, options)
        listenerPairs.push([types[i], options])
      } catch (error) {
        /* 老内核不认 options 对象就退化成布尔值 */
        try {
          global.addEventListener(types[i], onInteract, true)
          listenerPairs.push([types[i], true])
        } catch (error2) {
          /* 连这个都失败就当作没有交互跳过 */
        }
      }
    }
  }

  /** 拆掉一切挂上去的东西（幂等）。 */
  function stopAll() {
    for (var i = 0; i < timers.length; i += 1) {
      try {
        global.clearTimeout(timers[i])
      } catch (error) {
        /* 忽略 */
      }
    }
    timers = []
    if (observer !== null) {
      try {
        observer.disconnect()
      } catch (error) {
        /* 忽略 */
      }
      observer = null
    }
    for (var j = 0; j < listenerPairs.length; j += 1) {
      try {
        global.removeEventListener(listenerPairs[j][0], onInteract, listenerPairs[j][1])
      } catch (error) {
        /* 忽略 */
      }
    }
    listenerPairs = []
  }

  /** 整层淡出，然后从 DOM 移除。 */
  function leave(reason) {
    if (leaving) return
    leaving = true
    state.phase = 'leaving'
    state.reason = reason
    stopAll()
    if (root === null) {
      state.phase = 'done'
      return
    }
    try {
      root.setAttribute('data-state', 'leaving')
      root.setAttribute('aria-busy', 'false')
      root.style.opacity = '0'
      // 让开之后不再接收任何事件，避免淡出这几十毫秒里吞掉用户的点击。
      root.style.pointerEvents = 'none'
    } catch (error) {
      /* 忽略 */
    }
    var wait = cfg.fadeMs + 80
    global.setTimeout(function () {
      try {
        if (root !== null && root.parentNode !== null) root.parentNode.removeChild(root)
      } catch (error) {
        /* 忽略 */
      }
      root = null
      state.phase = 'done'
    }, wait)
  }

  /** 挂载覆盖层并启动所有监控。 */
  function start() {
    if (!cfg.enabled) {
      state.phase = 'disabled'
      return
    }
    if (doc.body === null || doc.body === undefined) return

    var reduced = prefersReducedMotion()
    try {
      root = build(reduced)
      doc.body.appendChild(root)
    } catch (error) {
      root = null
      state.phase = 'failed'
      return
    }

    state.phase = 'shown'
    state.startedAt = now()

    watchInteraction()
    watchAppReady()
    watchKernelFailure()

    // 最短展示时间（减少了动效就只留一点点，别让用户干等）。
    later(maybeLeave, reduced ? Math.min(cfg.minShowMs, 260) : cfg.minShowMs)
    // 硬上限：无论内核怎么样，到点一定让开。
    later(function () {
      leave('timeout')
    }, cfg.maxShowMs)
  }

  try {
    if (doc.body !== null && doc.body !== undefined) start()
    else {
      doc.addEventListener('DOMContentLoaded', start, { once: true })
    }
  } catch (error) {
    // 无论如何都不能把异常抛回宿主。
    try {
      if (root !== null && root.parentNode !== null) root.parentNode.removeChild(root)
    } catch (error2) {
      /* 忽略 */
    }
  }
})(typeof window !== 'undefined' ? window : globalThis)
