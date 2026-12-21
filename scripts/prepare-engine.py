#!/usr/bin/env python3
"""Prepare generated resources for the committed DerpBird engine fork."""
import os
import shutil
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parents[1]
source = root / 'vendor/ladybird'
expected = subprocess.check_output(['git', '-C', str(root), 'rev-parse', ':vendor/ladybird'], text=True).strip()
actual = subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip()
if actual != expected:
    raise SystemExit(f'Engine pin mismatch: expected {expected}, found {actual}')
# Keep small engine-only fixes reproducible from the parent checkout as well.
for patch in sorted((root / 'native/patches').glob('*.patch')):
    applied = subprocess.run(['git', '-C', str(source), 'apply', '--reverse', '--check', str(patch)], capture_output=True)
    if applied.returncode == 0:
        continue
    subprocess.run(['git', '-C', str(source), 'apply', '--check', str(patch)], check=True)
    subprocess.run(['git', '-C', str(source), 'apply', str(patch)], check=True)

subprocess.run(['python3', str(root / 'scripts/generate-json-response-runtime.py')], check=True)
# Build DerpL + Rune native UI static library and C header into UI/Qt.
derp_bin = os.environ.get('DERP_BIN') or str(root.parent / 'DerpL/bin/derp')
ui_dir = root / 'ui'
ui_lib = source / 'UI/Qt/libderpbird_ui.a'
ui_header = source / 'UI/Qt/derpbird_ui.h'
ui_inputs = [ui_dir / 'derp.toml', *(ui_dir / 'src').glob('*.derp')]
rune_dir = root.parent / 'DerpL/libs/rune'
if rune_dir.is_dir():
    ui_inputs.extend(rune_dir.glob('*.derp'))
latest_ui = max((p.stat().st_mtime for p in ui_inputs if p.is_file()), default=0)
if not ui_lib.is_file() or not ui_header.is_file() or latest_ui > min(ui_lib.stat().st_mtime, ui_header.stat().st_mtime):
    subprocess.run([derp_bin, 'build', str(ui_dir / 'derp.toml'), '--lib', '--release', '-o', str(ui_lib)], check=True)
    subprocess.run([derp_bin, 'emit-h', str(ui_dir / 'derp.toml'), '-o', str(ui_header)], check=True)
for directory, destination in [('Fetch', 'Libraries/LibFetch/Loader'), ('HTTP', 'Libraries/LibHTTP'), ('WebUI', 'Libraries/LibWebView/WebUI'), ('Qt', 'UI/Qt'), ('Tests', 'Tests/LibWebView'), ('EngineTests', 'Tests/LibWeb'), ('WebContent', 'Libraries/LibWeb/Page')]:
    for file in (root / 'native' / directory).glob('*'):
        target = source / destination / file.name
        if not target.exists() or target.read_bytes() != file.read_bytes():
            shutil.copyfile(file, target)
shutil.copyfile(root / "native/Resources/DerpBirdClickToLoad.html", source / "Base/res/ladybird/templates/derpbird-click-to-load.html")
# Share one icon between the desktop launcher and the native Qt window.
icon_source = root / 'packaging/derpbird.svg'
icon_target = source / 'UI/Qt/derpbird.svg'
if not icon_target.exists() or icon_target.read_bytes() != icon_source.read_bytes():
    shutil.copyfile(icon_source, icon_target)
# The content-blocker fork is source-controlled, not a mutable Cargo cache.
blocker_source = root / 'third_party/adblock'
blocker_target = source / 'Libraries/LibFetch/Rust/adblock'
for directory, subdirectories, filenames in os.walk(blocker_source):
    subdirectories[:] = [name for name in subdirectories if name not in ('target', '.git')]
    for filename in filenames:
        file = Path(directory) / filename
        target = blocker_target / file.relative_to(blocker_source)
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists() or target.read_bytes() != file.read_bytes():
            shutil.copyfile(file, target)
subprocess.run(['python3', str(root / 'scripts/generate-blocker-resources.py')], check=True)
dist = root / 'dist'
if not (dist / 'assets/collections.js').is_file():
    raise SystemExit('Build the UI first: bun run build')
assets = source / 'Base/res/ladybird/about-pages/derpbird-assets'
assets.mkdir(exist_ok=True)
expected_assets = {file.name for file in (dist / 'assets').iterdir() if file.suffix != '.map'}
for file in (dist / 'assets').iterdir():
    if file.suffix == '.map':
        continue
    target = assets / file.name
    if not target.exists() or target.read_bytes() != file.read_bytes():
        shutil.copyfile(file, target)
print('DerpBird engine sources and trusted UI resources prepared.')

# Only this generated directory is owned by DerpBird. Retire obsolete hashes.
for file in assets.iterdir():
    if file.is_file() and file.name not in expected_assets:
        file.unlink()

from ui_resources import sync_built_ui
sync_built_ui(root)
