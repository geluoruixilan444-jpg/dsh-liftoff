# dsh-boot-anim

A **boot animation overlay** for DeepSeek Harness.

It holds the viewport before the app mounts, plays a short animation, then fades out
and removes itself from the DOM once the app is actually mounted.
Zero assets, zero dependencies, zero build steps.

> 中文说明见 [README.md](./README.md)

## Presets

| orbit (default) | pulse |
| --- | --- |
| ![orbit](docs/preview-orbit.png) | ![pulse](docs/preview-pulse.png) |

| minimal | light theme |
| --- | --- |
| ![minimal](docs/preview-minimal.png) | ![light](docs/preview-light.png) |

> Rendered for real by headless Chrome from `docs/preview-*.html` — not mockups.

| Preset | Look |
| --- | --- |
| `orbit` (default) | A 1.4s sweeping arc, a breathing core dot, per-character title, indeterminate bar |
| `pulse` | Expanding halo rings instead of the arc |
| `minimal` | Just a dot, the title, and a bar |

Light/dark follows the system theme, or force it with `theme`.

## Install

Requires DSH >= 0.2.0-rc.1.

    dsh plugin --profile desktop add dsh-boot-anim
    # or
    dsh plugin --profile desktop add github:<you>/dsh-boot-anim

Refresh the page afterwards — no restart needed. Uninstall with `remove dsh-boot-anim`.

## Configure

Package defaults live in `boot-anim.config.json`; override any subset in
`$DSH_HOME/dsh-boot-anim.json` (e.g. `C:\Users\<you>\.dsh\dsh-boot-anim.json`):

    {
      "preset": "pulse",
      "title": "My Workspace",
      "subtitle": "Starting up",
      "accent": "#4d6bfe"
    }

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | `false` injects nothing |
| `preset` | `orbit` | `orbit` \| `pulse` \| `minimal` |
| `theme` | `auto` | `auto` \| `dark` \| `light` |
| `title` | `DeepSeek Harness` | up to 48 chars |
| `subtitle` | `正在启动` | up to 32 chars |
| `accent` | built-in blue | any CSS color |
| `background` | theme default | any CSS color |
| `minShowMs` | `900` | minimum on-screen time |
| `maxShowMs` | `6000` | hard cap, always leaves by then |
| `fadeMs` | `420` | fade-out duration |
| `skipOnInteraction` | `true` | click/key/wheel enters immediately |

## How it works

The desktop shell serves a static `index.html` from the installer, so
`webServer.tapIndex()` never fires. The only page-side channel is the host's
`webserver/index-inject` structured rows. This plugin subscribes synchronously and
contributes exactly two rows: a style row and a body-placed script row.

Non-obvious constraints (each one is a bug we hit):

- The subscription must be registered **synchronously** — the desktop shell collects
  the injection table once at startup with no refresh path, so a late subscription
  never lands.
- Only `kind:'script'` is used, never `kind:'script-src'` — the latter is
  `await loadScript(src)`, and a rejection clears `__DSH_BOOT_READY__`, which
  prevents the whole app from starting.
- The overlay lives on `document.body`, never inside `#root` — the kernel
  `hydrateRoot`s the existing boot DOM there.
- "App ready" is detected as: `#root` has children and at least one of them lacks
  `data-dsh-boot` (i.e. the boot page was replaced by the app tree), with
  `window.__DSH_BOOT_READY__` as a fast path.
- Every failure mode has an upper bound: `maxShowMs` hard cap, kernel-failure
  detection, interaction skip, and `prefers-reduced-motion` support.

## Development

    node --test test
    node --check index.js

## License

MIT
