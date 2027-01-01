"""First step on the cloud machine. Python standard library only.

Fetches the pinned browser and Node, the renderer files packed in this notebook
and this job's private inputs, all at once, then starts worker/job.mjs.
"""
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent
JOB = json.loads((ROOT / 'job.json').read_text())
OUTPUT = Path(JOB.get('output', '/kaggle/working/hevc-results'))
LIMITS = {'audio': 50 << 20, 'poster': 20 << 20, 'project': 32 << 20}
UNPACK = """
import fs from 'node:fs';import path from 'node:path';import zlib from 'node:zlib';import crypto from 'node:crypto';
const [source,target,sha]=process.argv.slice(1),bytes=zlib.brotliDecompressSync(Buffer.from(fs.readFileSync(source,'utf8'),'base64'));
if(crypto.createHash('sha256').update(bytes).digest('hex')!==sha)throw Error('The renderer files are damaged');
for(const [name,text,encoding] of JSON.parse(bytes)){const file=path.join(target,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text,encoding);}
"""
# Four small libraries this Ubuntu image lacks, unpacked privately beside the browser.
LIBRARIES = [
    ('a/at-spi2-core/libatk1.0-0t64_2.52.0-1build1_amd64.deb', '42c5d4b00954f17c2c3c4b866844f691eb8b6d57bf08b59203e65f12dc84a4f9'),
    ('a/at-spi2-core/libatk-bridge2.0-0t64_2.52.0-1build1_amd64.deb', '22b7d47e3c0f7953a78d3cfd309d1b20771085de9220fbe610c0989b9e808c9b'),
    ('a/at-spi2-core/libatspi2.0-0t64_2.52.0-1build1_amd64.deb', 'd686ace4080eca9c2d6ce8de69392a5ac56c846701894c0858922d4ce341a1d7'),
    ('libx/libxcomposite/libxcomposite1_0.4.5-1build3_amd64.deb', 'a12d5d9ae70b798cbbf284080eae32b87367561fc9c24492f641b8860ac0f308'),
]
MIRRORS = ['https://archive.ubuntu.com/ubuntu/', 'https://security.ubuntu.com/ubuntu/', 'https://us.archive.ubuntu.com/ubuntu/',
           'https://snapshot.ubuntu.com/ubuntu/20240501T000000Z/', 'https://mirrors.edge.kernel.org/ubuntu/']


def fetch(urls, target, sha256=None, limit=None):
    for attempt in range(max(3, len(urls))):
        digest, count = hashlib.sha256(), 0
        try:
            with urllib.request.urlopen(urls[attempt % len(urls)], timeout=60) as source, target.open('wb') as out:
                while chunk := source.read(1 << 20):
                    count += len(chunk)
                    if limit and count > limit:
                        raise ValueError('is too large')
                    digest.update(chunk)
                    out.write(chunk)
            if not count or (sha256 and digest.hexdigest() != sha256):
                raise ValueError('is damaged')
            return target
        except (OSError, ValueError) as error:
            # Input addresses are private: never print them.
            problem = str(error) if isinstance(error, ValueError) else type(error).__name__
            time.sleep(attempt)
    raise RuntimeError(f'Could not download {target.name}: {problem}')


def node(lock):
    archive = fetch([lock['url']], ROOT / 'node.tar.xz', lock['sha256'])
    target = ROOT / 'node'
    with tarfile.open(archive, 'r:xz') as files:
        for entry in files:
            if entry.name.endswith('/bin/node'):
                with files.extractfile(entry) as source, target.open('wb') as out:
                    shutil.copyfileobj(source, out, 1 << 20)
                break
    target.chmod(0o755)
    (ROOT / 'app').mkdir()
    subprocess.run([str(target), '--input-type=module', '-e', UNPACK, str(ROOT / 'pack.txt'), str(ROOT / 'app'), JOB['packSHA256']], check=True, timeout=60)
    return target


def chromium(lock):
    archive = fetch([lock['url']], ROOT / 'chromium.zip', lock['sha256'])
    with zipfile.ZipFile(archive) as files:
        for entry in files.infolist():
            path = files.extract(entry, ROOT / 'browser')
            if mode := entry.external_attr >> 16 & 0o777:
                os.chmod(path, mode)
    archive.unlink()
    return next((ROOT / 'browser').glob('*/chrome'))


def library(item):
    name, sha256 = item
    package = fetch([base + 'pool/main/' + name for base in MIRRORS], ROOT / Path(name).name, sha256)
    subprocess.run(['dpkg-deb', '-x', str(package), str(ROOT / 'libraries')], check=True, timeout=60)


def install_libraries():
    """Colab's Ubuntu release differs from the one those four packages are for."""
    new = platform.freedesktop_os_release().get('VERSION_ID', '') >= '24'
    names = ['libatk1.0-0', 'libatk-bridge2.0-0', 'libatspi2.0-0', 'libcups2', 'libasound2']
    names = [name + 't64' if new else name for name in names] + ['libxcomposite1', 'libxdamage1', 'libxfixes3', 'libxrandr2', 'libxkbcommon0', 'libgbm1', 'libnss3', 'libpango-1.0-0', 'libcairo2']
    quiet = {'stdout': subprocess.DEVNULL, 'check': True, 'timeout': 240}
    subprocess.run(['apt-get', 'update', '-qq'], **quiet)
    subprocess.run(['apt-get', 'install', '-y', '-qq', '--no-install-recommends', *names], **quiet)


def missing(chrome, path):
    found = subprocess.run(['ldd', str(chrome)], env={**os.environ, 'LD_LIBRARY_PATH': path}, capture_output=True, text=True)
    return [line.split()[0] for line in found.stdout.splitlines() if 'not found' in line]


def main():
    started = time.time()
    if platform.machine() != 'x86_64' or not shutil.which('ffmpeg'):
        raise RuntimeError('This cloud machine cannot run the renderer')
    folder = ROOT / 'job'
    folder.mkdir()
    with ThreadPoolExecutor(12) as tasks:
        program = tasks.submit(node, JOB['dependencies']['node'])
        browser = tasks.submit(chromium, JOB['dependencies']['chromium'])
        extras = [tasks.submit(library, item) for item in LIBRARIES]
        inputs = [tasks.submit(fetch, [JOB['assets'][name]], folder / (name + '.json' if name == 'project' else name), None, limit) for name, limit in LIMITS.items()]
        for item in inputs:
            item.result()
        program, chrome = program.result(), browser.result()
        path = os.environ.get('LD_LIBRARY_PATH', '')
        if missing(chrome, path):
            if platform.freedesktop_os_release().get('VERSION_ID') == '24.04':
                for item in extras:
                    item.result()
                path = f"{ROOT / 'libraries/usr/lib/x86_64-linux-gnu'}:{path}"
            if missing(chrome, path):
                install_libraries()
            if gone := missing(chrome, path):
                raise RuntimeError('The browser needs libraries this machine lacks: ' + ', '.join(gone))
    if hashlib.sha256((folder / 'project.json').read_bytes()).hexdigest() != JOB['projectSHA256']:
        raise RuntimeError('The uploaded project does not match this export')
    print(f'Ready in {time.time() - started:.0f}s', flush=True)
    keep = ('PATH', 'HOME', 'LANG', 'LC_ALL', 'NVIDIA_VISIBLE_DEVICES', 'NVIDIA_DRIVER_CAPABILITIES', 'CUDA_VISIBLE_DEVICES')
    environment = {**{key: os.environ[key] for key in keep if key in os.environ}, 'LD_LIBRARY_PATH': path, 'CHROMIUM_PATH': str(chrome), 'PYTHON': sys.executable,
                   'EXPORT_JOB': json.dumps({key: JOB[key] for key in ('id', 'nonce', 'rendererSourceSHA256', 'execution', 'startedAt')})}
    return subprocess.run([str(program), str(ROOT / 'app/worker' / JOB.get('entry', 'job.mjs')), str(folder), str(OUTPUT)], env=environment).returncode


if __name__ == '__main__':
    OUTPUT.mkdir(parents=True, exist_ok=True)
    try:
        code = main()
    except Exception as error:
        code = 1
        message = str(error) if isinstance(error, RuntimeError) else 'The cloud renderer could not start: ' + type(error).__name__
        print(message, flush=True)
        report = OUTPUT / 'report.json'
        if not report.exists():
            report.write_text(json.dumps({'status': 'failed', 'error': message, 'cloudJob': {key: JOB[key] for key in ('id', 'nonce', 'rendererSourceSHA256')}}))
    sys.exit(code)
