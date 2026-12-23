"""Locate a test compositor without depending on a developer's temporary files."""
import os
from pathlib import Path
import shutil


def sway_executable():
    requested = os.environ.get('DERPBIRD_TEST_SWAY', 'sway')
    resolved = shutil.which(os.path.expanduser(requested))
    if not resolved:
        raise FileNotFoundError('Install sway on PATH or set DERPBIRD_TEST_SWAY to its executable')
    return Path(resolved).resolve()


def gpu_environment():
    """Select a DMA-BUF capable renderer on the isolated headless output."""
    env = dict(os.environ, WLR_BACKENDS='headless', WLR_RENDERER='gles2', WLR_LIBINPUT_NO_DEVICES='1')
    for key in ('WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'DISPLAY', 'SWAYSOCK'):
        env.pop(key, None)
    nodes = sorted(Path('/dev/dri').glob('renderD*'))
    if len(nodes) == 1:
        env.setdefault('WLR_RENDER_DRM_DEVICE', str(nodes[0]))
    return env
