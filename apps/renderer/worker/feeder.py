"""Hands finished frames to FFmpeg in order.

Frames sit in shared files. splice() gives FFmpeg those pages directly, so a
25 MB picture is never copied through Node or through this process.
"""
import fcntl
import json
import os
import subprocess
import sys

job = json.loads(sys.argv[1])
size = job['bytes']
files = [os.open(name, os.O_RDONLY) for name in job['files']]
encoder = subprocess.Popen(job['command'], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, bufsize=0)
pipe = encoder.stdin.fileno()
try:
    fcntl.fcntl(pipe, 1031, 1 << 20)  # F_SETPIPE_SZ
except OSError:
    pass


def move(source, start):
    done = 0
    while done < size:
        count = os.splice(source, pipe, size - done, offset_src=start + done)
        if not count:
            raise RuntimeError('A stored frame is incomplete')
        done += count


previous = None
try:
    for line in sys.stdin:
        renderer, slot = map(int, line.split())
        move(files[renderer], slot * size)
        # The pipe still refers to the last pages of this frame. They are only
        # free once the next frame has pushed them all the way through.
        if previous:
            print(previous, flush=True)
        previous = line.strip()
    encoder.stdin.close()
except (BrokenPipeError, RuntimeError) as error:
    print(error, file=sys.stderr, flush=True)
    encoder.stdin.close()
    encoder.terminate()
    encoder.wait()
    sys.exit(1)
sys.exit(encoder.wait())
