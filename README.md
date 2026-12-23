# DerpBird

A desktop browser built on a Ladybird engine fork, with horizontal and vertical
tabs, pinned and child tabs, split views, workspaces, user styles and scripts,
and native MCP automation.

## Development checkout

This is currently a multi-repository workspace, not a standalone source release.
The engine fork referenced in `.gitmodules` must be accessible to the builder.
EffectWeb 0.21.0 installs from npm.

The Linux browser uses DerpL and Rune to render its interface directly to
Wayland using Vulkan. Keep a built DerpL checkout at `../DerpL` with
`bin/derp` and `libs/rune`. The compositor and graphics driver must support
DMA-BUF. The browser build uses the dependencies listed in `PKGBUILD`.
Some legacy native test targets still require Qt 6.

With Bun, Python 3, and the prerequisites from Ladybird's
[build instructions](https://github.com/LadybirdBrowser/ladybird/blob/master/Documentation/BuildInstructionsLadybird.md):

```sh
git submodule update --init --recursive
bun install --frozen-lockfile
bun run doctor
bun run build:engine
bun run start
```

The pinned engine is required. `scripts/prepare-engine.py` applies the native
overlays and checked-in patches; a modified engine working tree after a build
is expected. Do not replace the pin with upstream HEAD.

## Checks and demos

```sh
bun run check
bun run test
python3 -m unittest discover -s tests/build -v
```

The following tests start a separate Sway compositor and temporary profile.
They need a DRM render node, GLES support, `sway`, `grim`, `wtype`, `wl-clipboard`,
`xkbcli` and Python Pillow. To test a packaged launcher, pass
`--browser /usr/bin/derpbird` to the `test-rune-*.py` commands below, except
for the audio and camera indicator test which requires a separate runtime.

```sh
python3 scripts/test-rune-window.py
python3 scripts/test-rune-find.py  # selection, match navigation, per-tab queries and Escape
python3 scripts/test-rune-page-keys.py  # history, rich/plain paste and stop loading
python3 scripts/test-rune-detach.py  # drag a tab onto the page or desktop, cancel and retry
python3 scripts/test-rune-private-site.py  # two private windows, reset and session isolation
python3 scripts/test-rune-hints.py
python3 scripts/test-rune-clipboard.py
python3 scripts/test-rune-ime.py  # uses the Wayland test client from ../DerpL/tests/rune
python3 scripts/test-rune-restore.py
python3 scripts/test-rune-quit.py  # two windows, cancel beforeunload, quit and restore
python3 scripts/test-rune-app.py  # standalone app scope, downloads and session isolation
python3 scripts/test-rune-discard.py --inactivity  # includes the one-minute inactivity timer
python3 scripts/test-rune-recovery.py  # stops a renderer in the disposable test browser
python3 scripts/test-rune-recovery.py --report  # checks local report drafts, cancellation and decline
python3 scripts/test-rune-extensions.py
python3 scripts/test-rune-install.py  # needs dbus-daemon and PyGObject
python3 scripts/test-rune-thumbnails.py  # previews and Wayland file drag in both directions, needs ffmpeg
python3 scripts/test-rune-download-controls.py  # HTTP Range, pause, resume, cancel, retry and cleanup
python3 scripts/test-rune-media.py  # needs dbus-daemon, PyGObject and ffmpeg
python3 scripts/test-rune-notices.py  # normal DMA-BUF presentation and forced fallback, loopback DevTools
python3 scripts/test-rune-location.py  # private D-Bus portal with synthetic coordinates
# Pass a fresh package directory on the same filesystem for isolated audio and camera helpers.
python3 scripts/package-runtime.py artifacts/indicator-runtime
python3 scripts/test-rune-indicators.py artifacts/indicator-runtime
python3 scripts/test-rune-passwords.py  # needs dbus-daemon, gdbus and gnome-keyring-daemon
python3 scripts/test-rune-accessibility.py  # needs a private D-Bus, AT-SPI and PyGObject
python3 scripts/test-rune-proxy-editor.py  # uses an isolated file chooser portal
python3 scripts/test-agent-browser.py  # add --packaged to exercise both /usr/bin/derpbird and /usr/bin/derpbird-mcp
```

Set `DERPBIRD_TEST_SWAY` to a custom sway executable.
`DERPBIRD_TEST_SWAYMSG` overrides `swaymsg` for shared-profile tests. Tests do
not require a particular desktop workspace; `DERPBIRD_TEST_WORKSPACE` optionally
checks an explicitly configured Hyprland workspace ID.

See [Arch packaging](packaging/README.md) for installation instructions.

## Performance suite

```sh
bun run test:perf
bun run test:perf:browser # full Rune/Hub/browser path against the current build
bun run test:perf:reporting
```

The offline suite builds first, then runs native page, blocking, script/style,
layout, network/cache, resource, shell, desktop autocomplete, and component
workloads sequentially. It retains raw samples, correctness checks, CPU/RSS
samples, captures, and JSON/HTML reports. Saved complete reports can be compared
with `--compare`; no production optimizations are applied by the suite.

See [performance coverage, dependencies, and interpretation](tests/performance/README.md)
for the matrix, baseline rules, focused runs, and measurement limits.

## License

Original DerpBird code is licensed under MIT. Ladybird and derived files retain
BSD-2-Clause, and bundled components retain their own licenses, including MPL
and GPL. See [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).

## Publication status

Local profiles, credentials, build outputs, downloaded research media, and
capture artifacts are excluded from source control. Git history still contains
author identities and earlier documentation paths; cleaning current files does
not erase earlier commits. Review those separately before publishing history.
