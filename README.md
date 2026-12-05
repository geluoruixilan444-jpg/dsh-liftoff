# dsh-boot-anim

DeepSeek Harness 的**启动动画覆盖层**。

应用挂载之前占住视口播一段轻量动画，应用真正挂载之后整层淡出并从 DOM 移除。
零素材、零依赖、零构建 —— 没有 mp4、没有图片、没有任何 `npm install` 出来的运行时。

> English: see [README.en.md](./README.en.md)

---

## 它长什么样

| orbit（默认） | pulse |
| --- | --- |
| ![orbit](docs/preview-orbit.png) | ![pulse](docs/preview-pulse.png) |

| minimal | 浅色主题 |
| --- | --- |
| ![minimal](docs/preview-minimal.png) | ![light](docs/preview-light.png) |

> 上面四张是 `docs/preview-*.html` 用无头 Chrome 真渲染出来的，不是画的效果图。

三种预设，都是纯 CSS/SVG 画的：

| 预设 | 画面 |
| --- | --- |
| `orbit`（默认） | 一圈 1.4 秒转一周的扫描弧 + 中心呼吸的圆点 + 逐字浮入的标题 + 不定态进度条 |
| `pulse` | 去掉转环，改成两层向外扩散的光环，节奏更慢更"呼吸" |
| `minimal` | 只剩一个小圆点、标题和进度条，最克制 |

深色 / 浅色跟随系统，也可以强制指定。

---

## 安装

需要 DSH >= 0.2.0-rc.1。

### 从 npm

    dsh plugin --profile desktop add dsh-boot-anim

### 从 GitHub 直接装

    dsh plugin --profile desktop add github:<你的用户名>/dsh-boot-anim

> 从 git 安装时 pnpm 会拦下 prepare 脚本；本插件没有构建步骤，通常不受影响，
> 如果被拦，按 pnpm 打印的那行把 key 加进 profile 的 pnpm-workspace.yaml 再重跑。

### 卸载

    dsh plugin --profile desktop remove dsh-boot-anim

装完**刷新页面**即可，不需要重启 DSH。

---

## 配置

两层，后者覆盖前者：

1. 包内默认：`boot-anim.config.json`
2. 用户级覆盖：`$DSH_HOME/dsh-boot-anim.json`（Windows 一般是 `C:\Users\<你>\.dsh\dsh-boot-anim.json`）

用户级文件**只需要写想改的键**，其余沿用默认：

    {
      "preset": "pulse",
      "title": "陈志的工作台",
      "subtitle": "正在唤醒",
      "accent": "#4d6bfe"
    }

改完刷新页面就生效，不用重建、不用重启。

### 全部字段

| 键 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | 关掉就完全不注入，等于没装 |
| `preset` | `orbit` \| `pulse` \| `minimal` | `orbit` | 视觉预设 |
| `theme` | `auto` \| `dark` \| `light` | `auto` | `auto` 跟随系统深浅色 |
| `title` | string | `DeepSeek Harness` | 主标题，上限 48 字，逐字入场 |
| `subtitle` | string | `正在启动` | 副标题，上限 32 字 |
| `accent` | string | 空（用内置蓝） | 主色，任何 CSS 颜色值 |
| `background` | string | 空（跟随主题） | 底色，任何 CSS 颜色值 |
| `minShowMs` | number | `900` | 最短展示时间；应用早就绪也至少停留这么久 |
| `maxShowMs` | number | `6000` | 硬上限；无论内核怎么样，到点一定让开 |
| `fadeMs` | number | `420` | 淡出时长 |
| `skipOnInteraction` | boolean | `true` | 点击/按键/滚轮立刻进入 |

所有数值都会在宿主和页面两侧各收敛一次区间，写坏了最多是"效果不对"，不会卡住启动。

---

## 工作原理

DSH 桌面壳的 `index.html` 是安装包里的静态 dist 直出，`webServer.tapIndex()` 永远不生效。
唯一能改页面的通道是宿主的 **`webserver/index-inject` 结构化注入行**。

所以本插件只做一件事：同步订阅那个事件，贡献两行：

    { kind: 'style',  text: <runtime/boot.css> }
    { kind: 'script', placement: 'body', text: <bootstrap global + runtime/boot.js> }

几个关键取舍，都是踩过的坑：

- **订阅必须同步注册**。桌面壳的注入表在宿主启动时收集一次、没有刷新路径；
  订阅晚于那次收集，注入行就永远进表 —— 表现为"装上了但没反应"。
  这也是 `inject` 导出为空数组的原因。
- **只用 `kind:'script'`，绝不用 `kind:'script-src'`**。前者是
  `createElement + textContent + append`，没有 await，不可能失败；后者在桌面壳上是
  `await loadScript(src)`，失败即 reject，而那个 reject 会打掉启动握手
  `__DSH_BOOT_READY__` —— **整个应用起不来**。
- **覆盖层挂在 `document.body` 上，不放进 `#root`**。内核用 `hydrateRoot` 接管
  `#root` 里已有的启动页 DOM，往里塞节点会造成 hydration 内容不匹配。
- **"应用就绪"的判据不是"#root 非空"**。页面加载那一刻 #root 是空的，内核启动页
  随后才建；真正的信号是**启动页出现过、然后被应用替换掉** ——
  即 `#root` 有子节点、且至少有一个子节点不带 `data-dsh-boot`。
  另外还会读 `window.__DSH_BOOT_READY__` 作为快路径。
- **没有任何一种失败可以扣住用户**。内核一直不就绪 → `maxShowMs` 硬上限；
  内核启动失败（启动页写着 Failed to load plugins）→ 900ms 后自动让开，让用户读原因；
  还没到点就想走 → 点击/按键/滚轮立刻进入；系统开了"减少动态效果" → 不播动画。

---

## 已知限制

- **只在 Web / 桌面壳里生效**，CLI 形态没有页面可注入。
- **每次页面加载都播一次**。刷新页面会重播（这是浏览器行为，不是缓存问题）。
- **没有图形化设置页**（v0.1）。改配置就是改 JSON + 刷新。
- 标题超过 32 字时不逐字入场，会整段淡入（节点太多了反而卡）。

---

## 开发

不需要构建，改完源码刷新页面即可（`dsh web` 形态下每次索引渲染都会重新收集注入行；
桌面壳只在启动时收集一次，所以要完整重启才看得到改动）。

    node --test test        # 单测
    node --check index.js   # 语法检查

目录：

    index.js                宿主半边：注入行
    lib/config.js           配置解析与收敛
    runtime/boot.css        覆盖层样式
    runtime/boot.js         浏览器运行时
    cordis.patch.yml        bundle patch 层
    boot-anim.config.json   默认配置

## License

MIT
