"""Integration tests for the native macOS CPU helper, run after npm run compile."""
import ctypes
import os
import plistlib
import pty
import resource
import shlex
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path


def build_worker(folder):
    # The positive case controls our own CPU-bound test executable. Give only
    # that fixture debugging consent; the helper keeps its production signing.
    worker = folder / 'worker'
    source = r"""
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

static double cpu(int who) {
    struct rusage usage;
    getrusage(who, &usage);
    return usage.ru_utime.tv_sec + usage.ru_stime.tv_sec +
           (usage.ru_utime.tv_usec + usage.ru_stime.tv_usec) / 1e6;
}

static void spend(double seconds) {
    double end = cpu(RUSAGE_SELF) + seconds;
    while (cpu(RUSAGE_SELF) < end) {}
}

int main(int argc, char **argv) {
    if (argc != 3) return 1;
    if (strcmp(argv[1], "short") == 0) {
        spend(atof(argv[2]) / 1000);
        return 0;
    }
    int fd = open(argv[2], O_CREAT | O_WRONLY, 0600);
    if (fd < 0) return 1;
    int churn = strcmp(argv[1], "churn") == 0;
    for (;;) {
        if (churn) {
            pid_t child = fork();
            if (child < 0) return 1;
            if (child == 0) { spend(0.045); _exit(0); }
            if (waitpid(child, NULL, 0) < 0) return 1;
        } else {
            spend(0.001);
        }
        double total = cpu(RUSAGE_SELF) + cpu(RUSAGE_CHILDREN);
        if (pwrite(fd, &total, sizeof(total), 0) != sizeof(total)) return 1;
    }
}
"""
    subprocess.run(['cc', '-x', 'c', '-O2', '-Wall', '-Wextra', '-Werror', '-o', worker, '-'],
                   input=source, text=True, check=True)
    if sys.platform == 'darwin':
        entitlements = folder / 'fixture.plist'
        entitlements.write_bytes(plistlib.dumps({'com.apple.security.get-task-allow': True}))
        subprocess.run(['codesign', '--force', '--sign', '-', '--entitlements', entitlements, worker],
                       check=True)


def until(test, seconds=5):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if test():
            return
        time.sleep(0.01)
    raise AssertionError('condition timed out')


def ps_field(pid, field):
    return subprocess.check_output(['ps', '-o', field + '=', '-p', str(pid)], text=True).strip()


def state(pid):
    return ps_field(pid, 'state')


def mach_suspended(pid):
    # MACH_TASK_BASIC_INFO exposes XNU's user stop count through a name port.
    lib = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
    own = ctypes.c_uint.in_dll(lib, 'mach_task_self_').value
    port = ctypes.c_uint()
    assert lib.task_name_for_pid(own, pid, ctypes.byref(port)) == 0
    try:
        info = (ctypes.c_int * 12)()
        count = ctypes.c_uint(len(info))
        assert lib.task_info(port, 20, info, ctypes.byref(count)) == 0
        return info[-1] > 0
    finally:
        lib.mach_port_deallocate(own, port)


def test_short_roots(folder, command=None, waves=24):
    gate = folder / 'short.gate'
    working = command is None
    if working:
        command = [folder / 'worker', 'short', '55']
    helper = subprocess.Popen([sys.argv[1], gate], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    jobs = []
    try:
        assert helper.stdout.readline().strip() == 'ready'
        pct = max(1, round(24 / os.cpu_count()))
        target = pct * os.cpu_count() / 100
        helper.stdin.write(f'{pct}\n')
        helper.stdin.flush()
        assert target < 1, 'fixture requires more aggregate worker demand than the target'
        before = resource.getrusage(resource.RUSAGE_CHILDREN)
        start = time.monotonic()
        # No persistent task parent: Electron (this runner) launches and reaps
        # each short root itself, including intervals with an empty root set.
        for _ in range(waves):
            jobs = [subprocess.Popen([sys.argv[1], 'exec', gate, *command]) for _ in range(2)]
            helper.stdin.write(f'{pct} ' + ' '.join(str(job.pid) for job in jobs) + '\n')
            helper.stdin.flush()
            for job in jobs:
                assert job.wait(timeout=10) == 0
            helper.stdin.write(f'{pct}\n')
            helper.stdin.flush()
        after = resource.getrusage(resource.RUSAGE_CHILDREN)
        used = after.ru_utime + after.ru_stime - before.ru_utime - before.ru_stime
        actual = used / (time.monotonic() - start)
        print(f'{Path(command[0]).name} used {actual:.2f} CPU cores at target {target:.2f}')
        assert actual < target * 1.45, (actual, target)
        if working:
            assert actual > target * 0.4, (actual, target)
    finally:
        for job in jobs:
            if job.poll() is None:
                job.kill()
                job.wait()
        helper.stdin.close()
        helper.wait(timeout=3)


def measure(paths, seconds, update=None):
    def total():
        return sum(struct.unpack('d', path.read_bytes())[0] for path in paths)
    start, cpu = time.monotonic(), total()
    if update is None:
        time.sleep(seconds)
    else:
        sequence = 0
        while time.monotonic() - start < seconds:
            update(sequence)
            sequence += 1
            time.sleep(0.02)
    return (total() - cpu) / (time.monotonic() - start)


def test_unrelated_reap(folder):
    gate = folder / 'reap.gate'
    helper = subprocess.Popen([sys.argv[1], gate], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              text=True)
    idle = subprocess.Popen(['/bin/sh', '-c', 'read line'], stdin=subprocess.PIPE)
    other = subprocess.Popen([sys.executable, '-c',
                              'import time\nwhile time.process_time() < 0.65: pass'])
    try:
        # Leave the unrelated CPU-intensive child as an unreaped zombie before
        # enabling the limiter, then reap it in the same interval as our root.
        until(lambda: state(other.pid).startswith('Z'))
        assert helper.stdout.readline().strip() == 'ready'
        pct = max(1, round(24 / os.cpu_count()))
        helper.stdin.write(f'{pct} {idle.pid}\n')
        helper.stdin.flush()
        time.sleep(0.1)
        os.kill(helper.pid, signal.SIGSTOP)
        until(lambda: state(helper.pid).startswith('T'))
        other.wait(timeout=2)
        idle.stdin.close()
        idle.wait(timeout=2)
        helper.stdin.write(f'{pct}\n')
        helper.stdin.flush()
        os.kill(helper.pid, signal.SIGCONT)
        time.sleep(0.08)
        start = time.monotonic()
        subprocess.run([sys.argv[1], 'exec', gate, '/usr/bin/true'], check=True, timeout=5)
        delay = time.monotonic() - start
        assert delay < 0.45, f'unrelated child CPU delayed the next task by {delay:.2f}s'
    finally:
        if helper.poll() is None:
            os.kill(helper.pid, signal.SIGCONT)
        helper.stdin.close()
        helper.wait(timeout=3)
        for job in (idle, other):
            job.kill()
            job.wait()


def test_system_process(folder):
    # The OS decides per target. A protected process must either actually
    # throttle or leave the helper with a visible error and the process runnable.
    job = subprocess.Popen(['/usr/bin/yes'], stdout=subprocess.DEVNULL)
    helper = subprocess.Popen([sys.argv[1], folder / 'system.gate'], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        assert helper.stdout.readline().strip() == 'ready'
        helper.stdin.write(f'1 {job.pid}\n')
        helper.stdin.flush()
        until(lambda: helper.poll() is not None or mach_suspended(job.pid))
        if helper.poll() is not None:
            assert helper.returncode == 1
            assert 'denied task read access' in helper.stderr.read()
        helper.stdin.close()
        helper.wait(timeout=3)
        until(lambda: not mach_suspended(job.pid))
        assert job.poll() is None
    finally:
        if not helper.stdin.closed:
            helper.stdin.close()
        helper.wait(timeout=3)
        job.kill()
        job.wait()


def test(folder):
    program = folder / 'worker'
    helper = subprocess.Popen([sys.argv[1], folder / 'task.gate'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              text=True, start_new_session=True)
    shell, terminal = pty.fork()
    if shell == 0:
        os.environ['PS1'] = 'TASK-SHELL> '
        os.execl('/bin/bash', 'bash', '--noprofile', '--norc', '-i')
    # Keep reading the shell's output. A macOS PTY queues only about 1 KB, and
    # bash blocks writing its prompt, echo or job notices once it is full.
    transcript = bytearray()

    def drain():
        while True:
            try:
                chunk = os.read(terminal, 4096)
            except OSError:
                return
            if not chunk:
                return
            transcript.extend(chunk)

    reader = threading.Thread(target=drain, daemon=True)
    reader.start()
    first = folder / 'pty.cpu'
    second = folder / 'other.cpu'
    other = subprocess.Popen([program, 'churn', second])
    stopped = subprocess.Popen(['sleep', '60'])
    foreground = None
    try:
        assert helper.stdout.readline().strip() == 'ready'
        os.kill(stopped.pid, signal.SIGSTOP)
        until(lambda: state(stopped.pid).startswith('T'))
        command = shlex.join([str(program), 'busy', str(first)])
        os.write(terminal, ("stty susp '^]'; " + command + '\n').encode())
        until(lambda: all(p.exists() and p.stat().st_size == 8 for p in (first, second)))
        foreground = int(ps_field(shell, 'tpgid'))
        assert foreground != shell
        baseline = measure([first, second], 1)
        # Aim for a quarter of one logical CPU split between both roots.
        pct = max(1, round(25 / os.cpu_count()))
        target = pct * os.cpu_count() / 100
        assert baseline > 1.5 * target, (baseline, target)
        helper.stdin.write(f'{pct} {shell} {other.pid} {stopped.pid}\n')
        helper.stdin.flush()
        time.sleep(0.8)
        # Register/unregister an extra root faster than the 80 ms control
        # period. Configuration churn must not starve the throttling timer.
        def update(sequence):
            extra = str(stopped.pid) if sequence % 2 else ''
            helper.stdin.write(f'{pct} {shell} {other.pid} {extra}\n')
            helper.stdin.flush()

        limited = measure([first, second], 3, update)
        assert target * 0.35 < limited < target * 1.65, (baseline, limited, target)
        assert int(ps_field(shell, 'tpgid')) == foreground, 'shell reclaimed the foreground job'
        assert state(stopped.pid).startswith('T'), 'resumed an unrelated job-control stop'
        # A concurrent external stop must survive release of our Mach hold.
        until(lambda: mach_suspended(foreground))
        os.kill(foreground, signal.SIGSTOP)
        until(lambda: int(ps_field(shell, 'tpgid')) == shell)
        time.sleep(0.35)
        assert state(foreground).startswith('T')
        os.write(terminal, b'fg\n')
        until(lambda: int(ps_field(shell, 'tpgid')) == foreground)
        # Deliver the configured suspend character directly during another hold.
        until(lambda: mach_suspended(foreground))
        os.write(terminal, b'\x1d')
        until(lambda: int(ps_field(shell, 'tpgid')) == shell)
        time.sleep(0.35)
        assert state(foreground).startswith('T'), 'resumed the user-suspended foreground job'
        os.write(terminal, b'fg\n')
        until(lambda: int(ps_field(shell, 'tpgid')) == foreground)
        # The kernel automatically releases held tokens after an unclean exit.
        until(lambda: mach_suspended(foreground))
        helper.kill()
        helper.wait(timeout=3)
        until(lambda: not mach_suspended(foreground))
        assert measure([first, second], 1) > limited * 1.5
        assert state(stopped.pid).startswith('T')
        # After recovery the same foreground job must still support its suspend key and fg.
        os.write(terminal, b'\x1d')
        until(lambda: int(ps_field(shell, 'tpgid')) == shell)
        os.write(terminal, b'fg\n')
        until(lambda: int(ps_field(shell, 'tpgid')) == foreground)
        print(f'{baseline:.2f} CPU cores unrestricted, {limited:.2f} at target {target:.2f}')
    except BaseException:
        print('Shell transcript:\n' + transcript.decode(errors='replace'), file=sys.stderr)
        raise
    finally:
        helper.stdin.close()
        helper.wait(timeout=3)
        other.kill()
        stopped.kill()
        other.wait(timeout=3)
        stopped.wait(timeout=3)
        if foreground and foreground != shell:
            try:
                os.killpg(foreground, signal.SIGKILL)
            except ProcessLookupError:
                pass
        os.kill(shell, signal.SIGKILL)
        os.waitpid(shell, 0)
        reader.join(timeout=3)
        os.close(terminal)


def test_orphan(folder):
    cpu_file = folder / 'orphan.cpu'
    owner = subprocess.Popen(
        ['/bin/sh', '-c', '"$@" </dev/null >/dev/null & echo $!; read hold', 'sh',
         folder / 'worker', 'busy', cpu_file],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    orphan = int(owner.stdout.readline())
    helper = subprocess.Popen([sys.argv[1], folder / 'orphan.gate'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        assert helper.stdout.readline().strip() == 'ready'
        helper.stdin.write(f'1 {owner.pid}\n')
        helper.stdin.flush()
        until(lambda: mach_suspended(orphan))
        owner.stdin.close()
        owner.wait(timeout=5)
        helper.stdin.write('1\n')
        helper.stdin.flush()
        time.sleep(0.5)
        target = os.cpu_count() / 100
        assert measure([cpu_file], 2) < target * 1.65
        helper.stdin.write('off\n')
        helper.stdin.flush()
        assert helper.stdout.readline().strip() == 'off'
        assert measure([cpu_file], 0.5) > target * 1.5
        helper.stdin.write('1\n')
        helper.stdin.flush()
        time.sleep(0.5)
        assert measure([cpu_file], 2) < target * 1.65
        helper.stdin.close()
        helper.wait(timeout=5)
        assert measure([cpu_file], 0.5) > target * 1.5
    finally:
        if not helper.stdin.closed:
            helper.stdin.close()
        helper.wait(timeout=3)
        os.kill(orphan, signal.SIGKILL)
        if owner.poll() is None:
            owner.kill()
            owner.wait(timeout=3)


def test_fast_background(folder):
    task_cpu = [folder / 'fast-background.cpu', folder / 'after-leader-exit.cpu']
    unrelated_cpu = folder / 'unrelated.cpu'
    program = folder / 'worker'
    # The task-owned shell waits while its short-lived intermediary starts a
    # worker and exits. Both the unrelated worker and a registered sleep share
    # this test runner's ordinary session.
    intermediary = '"$@" </dev/null >/dev/null & echo $!'
    launcher = 'echo $$; while read path; do /bin/sh -c "$1" sh "$2" busy "$path"; done'
    owner = subprocess.Popen(
        ['/bin/sh', '-c', '/bin/sh -c "$@"; :', 'sh', launcher, 'sh', intermediary,
         program],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, start_new_session=True)
    launcher_pid = int(owner.stdout.readline())
    shared = subprocess.Popen(['sleep', '60'])
    unrelated = int(subprocess.check_output(
        ['/bin/sh', '-c', intermediary, 'sh', program, 'busy', unrelated_cpu],
        text=True))
    helper = subprocess.Popen([sys.argv[1], folder / 'background.gate'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    orphans = []
    try:
        assert helper.stdout.readline().strip() == 'ready'
        assert os.getsid(unrelated) == os.getsid(shared.pid) != owner.pid
        target = os.cpu_count() / 100
        helper.stdin.write(f'1 {owner.pid} {shared.pid}\n')
        for i, cpu in enumerate(task_cpu):
            # The standby acknowledgement releases holds and stops discovery.
            helper.stdin.write('off\n')
            helper.stdin.flush()
            assert helper.stdout.readline().strip() == 'off'
            if i:
                # The known launcher now witnesses the original session.
                owner.kill()
                owner.wait(timeout=3)
            owner.stdin.write(str(cpu) + '\n')
            owner.stdin.flush()
            orphan = int(owner.stdout.readline())
            orphans.append(orphan)
            until(lambda: ps_field(orphan, 'ppid') == ps_field(unrelated, 'ppid'))
            assert os.getsid(orphan) == owner.pid
            until(lambda: cpu.exists() and cpu.stat().st_size == 8)
            # No sample could have observed this worker's immediate parent.
            roots = str(shared.pid) if i else f'{owner.pid} {shared.pid}'
            helper.stdin.write(f'1 {roots}\n')
            helper.stdin.flush()
            time.sleep(0.8)
            limited = measure(task_cpu[:i + 1], 2)
            assert 0 < limited < target * 1.65, (limited, target)
        unrestricted = measure([unrelated_cpu], 1)
        assert unrestricted > target * 1.65, (unrestricted, target)
    finally:
        helper.stdin.close()
        helper.wait(timeout=3)
        for pid in [*orphans, unrelated, launcher_pid]:
            os.kill(pid, signal.SIGKILL)
        for process in (owner, shared):
            process.kill()
            process.wait(timeout=3)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as directory:
        folder = Path(directory)
        build_worker(folder)
        test_unrelated_reap(folder)
        test_system_process(folder)
        test_short_roots(folder)
        test_short_roots(folder, ['/usr/bin/true'], waves=250)
        test(folder)
        test_orphan(folder)
        test_fast_background(folder)
