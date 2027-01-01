"""Windows desktop smoke test. Requires the desktop build environment.

python qa/smoke_exe.py dist/HuiHuaStudio.exe
python qa/smoke_exe.py --test-harness InkDesk

By design, exit 77 means static checks passed but the live EXE was not
started: an existing listener owns the application's fixed loopback port.
The optional harness tests the window/HTTP assertions against the source
backend on an independent port. It does NOT count as testing the actual EXE.
"""
from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time

import psutil

LOOPBACK = '127.0.0.1'
PORT = 17965
VERSION = '8.0.9'
TITLE = '绘图台 Studio ' + VERSION
USER = ctypes.WinDLL('user32', use_last_error=True)
USER.GetWindowThreadProcessId.argtypes = (wintypes.HWND, ctypes.POINTER(wintypes.DWORD))
USER.GetWindowTextW.argtypes = (wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
USER.PostMessageW.argtypes = (wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)
WINPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
RESOURCES = ('/', '/desk.js', '/desk.css', '/mark.png', '/tools/index.html',
             '/tools/artist-alias-data.js', '/tools/artist-search.js', '/tools/artist-lab.js',
             '/tools/motion.css', '/tools/motion.js', '/tools/drafts.js', '/tools/creative-backup.js',
             '/tools/nai-tags.js', '/tools/nai-studio.js', '/tools/nai-studio.css',
             '/tools/desk-host.js', '/tools/desk-chat.js', '/tools/desk-creative.css',
             '/tools/desk-dialogs.css', '/tools/desk-chat.css', '/tools/worldbooks.js')


def check(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def resource_name(path):
    if path == '/':
        return 'ui/index.html'
    return path[1:] if path.startswith('/tools/') else 'ui' + path


def static_check(exe):
    """Verify packaged files even if an existing Studio instance blocks startup."""
    from PyInstaller.archive.readers import CArchiveReader
    bundle = CArchiveReader(str(exe))
    entries = {name.replace('\\', '/'): name for name in bundle.toc}
    for path in RESOURCES:
        name = resource_name(path)
        check(name in entries and len(bundle.extract(entries[name])) > 100, 'Missing ' + name)
    modules = bundle.open_embedded_archive('PYZ.pyz').toc
    for mod in ('telemetry', 'engine', 'workflows'):
        check(mod in modules, 'Missing module: ' + mod)
    check(VERSION.encode() in bundle.extract('server'), 'Unexpected packaged server version')
    print('PASS packaged desktop resources, backend modules and server version', flush=True)


def loopback_socket(port=0):
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        sock.bind((LOOPBACK, port))
    except OSError:
        sock.close()
        raise
    return sock


def test_processes(proc):
    """Only include this launch and its same-executable PyInstaller children."""
    group = []
    if proc.poll() is None:
        try:
            own = psutil.Process(proc.pid)
            group.append(own)
            for child in own.children(recursive=True):
                # On Windows a venv Python can be a launcher for its base Python.
                if (child.exe() == own.exe() or
                    ('--test-harness' in proc.args and str(Path(__file__).resolve()) in child.cmdline()
                     and '--child-port' in child.cmdline())):
                    group.append(child)
        except psutil.NoSuchProcess:
            pass
    return group


def owner(hwnd):
    pid = wintypes.DWORD()
    USER.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return pid.value


def find_window(proc):
    pids = {p.pid for p in test_processes(proc)}
    result = []

    @WINPROC
    def visit(hwnd, unused):
        if owner(hwnd) in pids:
            buf = ctypes.create_unicode_buffer(256)
            USER.GetWindowTextW(hwnd, buf, len(buf))
            if buf.value == TITLE:
                result.append(hwnd)
        return True

    USER.EnumWindows(visit, 0)
    return result[0] if result else None


def owns_listener(proc, port):
    for p in test_processes(proc):
        try:
            if any(c.status == psutil.CONN_LISTEN and c.laddr == (LOOPBACK, port)
                   for c in p.net_connections('tcp4')):
                return True
        except psutil.NoSuchProcess:
            continue
    return False


def close_window(proc, hwnd):
    if not hwnd:
        return False
    if owner(hwnd) not in {p.pid for p in test_processes(proc)}:
        return False
    return bool(USER.PostMessageW(hwnd, 0x0010, 0, 0))  # WM_CLOSE


def get_local(proc, port, path):
    check(owns_listener(proc, port), 'Test process no longer owns the listener')
    http = HTTPConnection(LOOPBACK, port, timeout=4)
    try:
        http.request('GET', path)
        response = http.getresponse()
        check(response.status == 200, f'{path}: HTTP {response.status}')
        return response.read()
    finally:
        http.close()


def verify(proc, port, pref):
    end = time.monotonic() + 35
    while time.monotonic() < end:
        check(proc.poll() is None, f'Exited during startup: {proc.returncode}')
        if (find_window(proc) and pref.read_text('utf8').strip() == '"mint"'
                and owns_listener(proc, port)):
            break
        time.sleep(.15)
    else:
        raise TimeoutError('Native window, loopback listener or WebView theme sync not ready')
    print('PASS native window title, WebView JS bridge, isolated profile', flush=True)
    status = json.loads(get_local(proc, port, '/api/status'))
    check(status.get('service') == 'huihua-studio' and status.get('lan') is False,
          'Expected Studio with LAN disabled')
    check(status.get('version') == VERSION, 'Unexpected /api/status version')
    for path in RESOURCES:
        blob = get_local(proc, port, path)
        check(len(blob) > 100, 'Empty resource: ' + path)
        if path == '/':
            check(b'src="/desk.js"' in blob and b'id="mobile"' in blob, 'Wrong desktop UI')
        if path == '/tools/index.html':
            check(b'desk-desktop' in blob and b'desk-host.js' in blob, 'Missing desktop tools')
    print('PASS /api/status', VERSION, 'and', len(RESOURCES), 'desktop resources', flush=True)


def environment(folder, unused_port):
    local = folder / 'Local'
    app = folder / 'Roaming' / 'HuiHuaStudio'
    app.mkdir(parents=True)
    local.mkdir()
    (folder / 'NoComfyUI').mkdir()
    (app / 'settings.json').write_text(json.dumps(dict(
        root=str(folder / 'NoComfyUI'), python='', extra='', port=unused_port,
        lan=False, control=False, power=False)), 'utf8')
    pref = app / 'appearance.json'
    # The first page's own JS calls the native bridge to switch dark -> mint.
    pref.write_text('"dark"', 'utf8')
    args = ('--disable-background-networking --disable-component-update --disable-sync '
            '--disable-quic --no-first-run '
            f'--proxy-server=http://{LOOPBACK}:{unused_port} '
            '--proxy-bypass-list=localhost;127.0.0.1 '
            '--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"')
    env = dict(os.environ, APPDATA=str(app.parent), LOCALAPPDATA=str(local),
               WEBVIEW2_USER_DATA_FOLDER=str(local / 'HuiHuaStudio/WebView'),
               WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=args,
               TEMP=str(folder), TMP=str(folder), PYTHONDONTWRITEBYTECODE='1')
    return env, pref


def start(command, port):
    # Never send requests to an existing instance. Also reserve a closed port
    # to ensure even automatic status probes cannot reach the real ComfyUI.
    with loopback_socket() as reserved, tempfile.TemporaryDirectory(
            prefix='studio-qa-', ignore_cleanup_errors=True) as tmp:
        folder = Path(tmp)
        env, pref = environment(folder, reserved.getsockname()[1])
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = 0
        proc = subprocess.Popen(command, cwd=folder, env=env, startupinfo=si,
                                stdin=subprocess.DEVNULL)
        closing = False
        try:
            verify(proc, port, pref)
        finally:
            if proc.poll() is None:
                closing = close_window(proc, find_window(proc))
                try:
                    proc.wait(timeout=15 if closing else 2)
                except subprocess.TimeoutExpired:
                    # Only this test's processes; never terminate by name or port.
                    for child in reversed(test_processes(proc)):
                        if child.pid != proc.pid:
                            try:
                                child.terminate()
                            except psutil.NoSuchProcess:
                                pass
                    try:
                        proc.wait(timeout=4)
                    except subprocess.TimeoutExpired:
                        proc.terminate()
                        proc.wait(timeout=4)
                    raise RuntimeError('Test process did not close normally')
        check(closing and proc.returncode == 0, 'Expected clean WM_CLOSE and exit code 0')
        print('PASS clean window close and exit code 0', flush=True)


def harness_child(path, port):
    """Validate smoke assertions using an isolated source server, without touching 17965."""
    import asyncio
    import threading
    from aiohttp import web
    import webview
    sys.path.insert(0, str(path))
    import server

    host = server.create()
    loop = asyncio.new_event_loop()

    async def boot():
        await host.core.start()
        host.runner = web.AppRunner(host.web_app, access_log=None)
        await host.runner.setup()
        await web.TCPSite(host.runner, LOOPBACK, port).start()

    loop.run_until_complete(boot())
    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    try:
        desktop = server.DesktopApi()
        window = webview.create_window(server.WINDOW_TITLE, f'http://{LOOPBACK}:{port}/',
                                       js_api=desktop, minimized=True)
        window.events.before_show += desktop._before_show
        webview.start(gui='edgechromium', private_mode=False,
                      storage_path=os.environ['WEBVIEW2_USER_DATA_FOLDER'])
    finally:
        loop.call_soon_threadsafe(loop.stop)
        thread.join(5)
        loop.run_until_complete(host.shutdown())
        loop.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('exe', nargs='?', type=Path)
    group.add_argument('--test-harness', type=Path)
    parser.add_argument('--child-port', type=int, help=argparse.SUPPRESS)
    options = parser.parse_args()
    if options.test_harness:
        src = options.test_harness.resolve(strict=True)
        if options.child_port:
            harness_child(src, options.child_port)
            return 0
        with loopback_socket() as sock:
            port = sock.getsockname()[1]
        print('HARNESS ONLY: separate source backend, not the packaged EXE', flush=True)
        start([sys.executable, str(Path(__file__).resolve()), '--test-harness', str(src),
               '--child-port', str(port)], port)
        return 0
    exe = options.exe.resolve(strict=True)
    check(exe.suffix.lower() == '.exe', 'Expected the packaged Windows EXE')
    static_check(exe)
    try:
        with loopback_socket(PORT):
            pass
    except OSError as e:
        print(f'SKIP live EXE: loopback port {PORT} unavailable ({e}); no instance contacted')
        return 77
    start([str(exe)], PORT)
    return 0


if __name__ == '__main__':
    sys.exit(main())
