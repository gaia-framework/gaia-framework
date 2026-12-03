'Current source-Q-only original clean image owners; not recipient admission.'
'Source-Q-only original clean guest owners; isolated implementation, unqualified.'
import errno
import datetime
import math
import array
import base64
import ctypes
import fcntl
import hashlib
import json
import os
import platform
import re
import resource
import select
import selectors
import signal
import socket
import stat
import struct
import subprocess
import sys
import termios
import threading
import time
import uuid
CONTROL_LIMIT = 131072
CONTROL_TOTAL = 1048576
CONTROL_COUNT = 128
FRAME_LIMIT = 1048576
WIRE_LIMIT = 16777216
COLLECTOR_MAGIC = b'GCOBS002'
PROFILE = '/opt/gaia-recovery/profiles/bootstrap.json'
FIXED_NODE = '/opt/gaia/node/bin/node'
FIXED_PYTHON = '/opt/gaia-recovery/python/bin/python3'
FIXED_COLLECTOR = '/opt/gaia-recovery/collector/current.cjs'
PROC_ROOT = '/proc/'
PROC_SELF_FD = '/proc/self/fd/'
FIXED_SOURCE = '/opt/gaia-recovery/bootstrap/cold_recovery_guest_bootstrap.py'
FIXED_UNIT = '/etc/systemd/system/gaia-cold-recovery-bootstrap.service'
RECORDS = (('engine', 'actual-original-collector', 1048576), ('catalog', 'sourceProjection.catalog', 2097152), ('indices', 'sourceProjection.indices', 1048576), ('slots', 'sourceProjection.slots', 10485760), ('effects', 'sourceProjection.effects', 1048576))


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def canonical(value):

    def validate(item):
        if type(item) is str:
            require('\x00' not in item and (not any((55296 <= ord(c) <= 57343 for c in item))), 'Invalid cold metadata string')
        elif item is None or type(item) is bool:
            return
        elif type(item) is int:
            require(0 <= item <= 9007199254740991, 'Safe unsigned metadata required')
        elif type(item) is list:
            for child in item:
                validate(child)
        elif type(item) is dict:
            for key, child in item.items():
                require(type(key) is str, 'String metadata key required')
                validate(key)
                validate(child)
        else:
            raise RuntimeError('Unsupported cold metadata type')
    validate(value)
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), sort_keys=True, allow_nan=False).encode('utf-8')


def object_exact(raw, keys):

    def pairs(values):
        result = {}
        for key, value in values:
            require(key not in result, 'Duplicate JSON field')
            result[key] = value
        return result
    value = json.loads(raw.decode('utf-8', 'strict'), object_pairs_hook=pairs, parse_constant=lambda _: require(False, 'Nonfinite JSON'))
    require(type(value) is dict and set(value) == set(keys), 'Closed object required')
    require(canonical(value) == raw, 'Canonical JSON required')
    return value


def digest(value):
    require(type(value) is str and len(value) == 64 and all((c in '0123456789abcdef' for c in value)), 'SHA256 required')
    return value


def native_no_fd(error):
    try:
        kinds = ((FileNotFoundError, (errno.ENOENT,)), (FileExistsError, (errno.EEXIST,)), (PermissionError, (errno.EACCES, errno.EPERM)), (NotADirectoryError, (errno.ENOTDIR,)), (IsADirectoryError, (errno.EISDIR,)), (OSError, (errno.EMFILE, errno.ENFILE, errno.ENAMETOOLONG, errno.ELOOP)))
        kind = type(error)
        allowed = next((codes for native, codes in kinds if kind is native), None)
        if allowed is None:
            return False
        code = error.errno
        return type(code) is int and code in allowed
    except BaseException:
        return False


class Custody:

    def __init__(self):
        self.files = []
        self.children = []
        self.sockets = []
        self.mounts = []
        self.directories = []
        self.namespaces = []
        self.preparations = []
        self.first = None
        self.has_first = False
        self.secondary = []
        self.failed = threading.Event()
        self.deadline = None
        self.service_effect_owner = None

    def remember(self, error):
        if not self.has_first:
            self.first, self.has_first = (error, True)
        else:
            self.secondary.append(error)
        self.failed.set()

    def hold(self, error):
        self.remember(error)
        while True:
            try:
                threading.Event().wait(0.25)
            except BaseException as later:
                self.secondary.append(later)

    def live(self):
        require(getattr(self, 'backend_startup_clock', None) is None, 'Source Q cannot carry recipient service custody')
        if self.has_first:
            self.hold(self.first)
        if self.deadline is not None and time.monotonic() >= self.deadline:
            self.hold(TimeoutError('Original cold operation deadline expired'))

    def effect_current(self):
        require(getattr(self, 'backend_startup_clock', None) is None, 'Source Q cannot carry recipient service custody')
        require(not self.has_first and (self.deadline is None or time.monotonic() < self.deadline), 'Original custody clock/refusal changed before native effect')
        service = self.service_effect_owner
        require(service is None, 'Source Q cannot carry recipient service effect custody')

    def open(self, path, flags, mode=384):
        item = {'path': path, 'entered': False, 'fd': None, 'returned': False, 'closeEntered': False, 'closeReturned': False, 'noFd': False}
        self.files.append(item)
        try:
            self.effect_current()
            item['entered'] = True
            item['fd'] = os.open(path, flags | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
            item['returned'] = True
            item['stat'] = os.fstat(item['fd'])
            return item
        except BaseException as error:
            if not item['entered']:
                item['noFd'] = True
                raise
            if not item['returned'] and native_no_fd(error):
                item['noFd'] = True
                raise
            self.hold(error)

    def close(self, item):
        require(item in self.files and item['returned'] and (not item['closeEntered']), 'SAME original FD sole close required')
        item['closeEntered'] = True
        try:
            os.close(item['fd'])
            item['closeReturned'] = True
        except BaseException as error:
            self.hold(error)

    def spawn(self, argv, **options):
        require(type(argv) is list and options.get('shell', False) is False, 'Fixed argv only')
        item = {'argv': tuple(argv), 'entered': False, 'process': None, 'returned': False, 'closed': False, 'pipes': {}}
        self.children.append(item)
        try:
            self.effect_current()
            item['entered'] = True
            item['process'] = subprocess.Popen(argv, shell=False, close_fds=True, **options)
            item['returned'] = True
            process = item['process']
            item['pipes'] = {name: getattr(process, name) for name in ('stdin', 'stdout', 'stderr')}
            return item
        except BaseException as error:
            if not item['entered']:
                raise
            self.hold(error)

    def connect(self, path):
        item = {'path': path, 'socket': None, 'entered': True, 'returned': False, 'connected': False, 'closeEntered': False, 'closeReturned': False}
        self.sockets.append(item)
        try:
            item['socket'] = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            item['returned'] = True
            item['socket'].connect(path)
            item['connected'] = True
            item['stat'] = os.fstat(item['socket'].fileno())
            return item
        except BaseException as error:
            self.hold(error)

    def mkdir(self, path, uid=0, gid=0):
        require(type(path) is str and path.startswith('/run/gaia-recovery/') and (os.path.normpath(path) == path), 'Fixed new recovery namespace required')
        item = {'path': path, 'entered': True, 'returned': False, 'ownerEntered': False, 'ownerReturned': False, 'directory': None}
        self.directories.append(item)
        try:
            self.effect_current()
            os.mkdir(path, 0o700)
            item['returned'] = True
            item['ownerEntered'] = True
            self.effect_current()
            os.chown(path, uid, gid, follow_symlinks=False)
            item['ownerReturned'] = True
            item['directory'] = self.open(path, os.O_RDONLY | os.O_DIRECTORY)
            info = item['directory']['stat']
            require(stat.S_ISDIR(info.st_mode) and info.st_uid == uid and (info.st_gid == gid) and (info.st_mode & 511 == 448), 'Actual exclusive recovery directory differs')
            return item
        except BaseException as error:
            self.hold(error)

    def close_socket(self, original):
        require(original in self.sockets and original['returned'] and original['connected'] and (not original['closeEntered']), 'SAME original socket sole close required')
        original['closeEntered'] = True
        try:
            original['socket'].close()
            original['closeReturned'] = True
        except BaseException as error:
            self.hold(error)


def identity(value):
    return (value.st_dev, value.st_ino, value.st_mode, value.st_uid, value.st_gid, value.st_nlink, value.st_size, value.st_mtime_ns, value.st_ctime_ns)


def install_original_custody_signals(owner):

    def requested(number, _frame):
        owner.remember(InterruptedError('Original native custody interrupted by signal ' + str(number)))
    for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(number, requested)


def protected_file(owner, path, expected, maximum, executable=False):
    require(path.startswith('/') and os.path.normpath(path) == path, 'Canonical fixed file required')
    parts = path.split('/')
    current = ''
    for part in parts[1:-1]:
        current += '/' + part
        observed = os.lstat(current)
        require(stat.S_ISDIR(observed.st_mode) and observed.st_uid == 0 and (not observed.st_mode & 18), 'Protected canonical parent required')
    before = os.lstat(path)
    require(stat.S_ISREG(before.st_mode) and before.st_uid == 0 and (before.st_nlink == 1) and (not before.st_mode & 18) and (before.st_size <= maximum) and (not executable or before.st_mode & 73), 'Protected fixed file required')
    original = owner.open(path, os.O_RDONLY)
    require(identity(before) == identity(original['stat']), 'Original file changed at open')
    actual_hash = hashlib.sha256()
    offset = 0
    while offset < before.st_size:
        owner.live()
        block = os.pread(original['fd'], min(65536, before.st_size - offset), offset)
        require(block, 'Original file short read')
        actual_hash.update(block)
        offset += len(block)
    require(not os.pread(original['fd'], 1, offset), 'Original file grew')
    require(identity(before) == identity(os.fstat(original['fd'])) == identity(os.lstat(path)), 'Original file identity changed')
    require(expected is None or actual_hash.hexdigest() == digest(expected), 'Fixed original file hash differs')
    original['sha256'] = actual_hash.hexdigest()
    return original


def recheck(original):
    require(identity(original['stat']) == identity(os.fstat(original['fd'])) == identity(os.lstat(original['path'])), 'Held original file changed')


def kernel_text(owner, path, maximum):
    original = owner.open(path, os.O_RDONLY)
    raw = bytearray()
    while True:
        block = os.read(original['fd'], min(4096, maximum + 1 - len(raw)))
        if not block:
            break
        raw.extend(block)
        require(len(raw) <= maximum, 'Bounded original kernel metadata required')
    return bytes(raw).decode('utf-8', 'strict')


def assert_clean_serial_image(owner):
    require(platform.system() == 'Linux', 'Fixed clean Linux guest required')
    mask = '/etc/systemd/system/serial-getty@ttyS0.service'
    observed = os.lstat(mask)
    require(stat.S_ISLNK(observed.st_mode) and observed.st_uid == 0 and (os.readlink(mask) == '/dev/null'), 'COM1 getty must already be masked in clean image')
    commandline = kernel_text(owner, '/proc/cmdline', 16384)
    require(not any((token.startswith('console=ttyS0') for token in commandline.split())), 'Kernel console cannot share original control COM1')
    active = kernel_text(owner, '/sys/class/tty/console/active', 4096)
    require('ttyS0' not in active.split(), 'Actual active kernel console shares COM1')


class Serial:

    def __init__(self, owner):
        self.owner = owner
        assert_clean_serial_image(owner)
        self.original = owner.open('/dev/ttyS0', os.O_RDWR | os.O_NOCTTY)
        require(stat.S_ISCHR(self.original['stat'].st_mode), 'Original COM1 device required')
        self.fd = self.original['fd']
        fcntl.ioctl(self.fd, termios.TIOCEXCL)
        original_settings = termios.tcgetattr(self.fd)
        self.original_settings = original_settings
        settings = list(original_settings)
        settings[0] = 0
        settings[1] = 0
        settings[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
        settings[3] = 0
        settings[4] = settings[5] = termios.B115200
        settings[6] = list(original_settings[6])
        settings[6][termios.VMIN] = 1
        settings[6][termios.VTIME] = 0
        termios.tcsetattr(self.fd, termios.TCSANOW, settings)
        self.count = self.total = 0
        self.output_count = self.output_total = 0
        self.output_lock = threading.Lock()

    def read(self, length):
        require(type(length) is int and 0 <= length <= FRAME_LIMIT, 'Bounded serial read')
        result = bytearray()
        while len(result) < length:
            self.owner.live()
            ready, _, _ = select.select([self.fd], [], [], 0.25)
            if not ready:
                continue
            block = os.read(self.fd, length - len(result))
            require(block, 'Original serial EOF')
            result.extend(block)
        return bytes(result)

    def write(self, raw):
        require(type(raw) is bytes and len(raw) <= FRAME_LIMIT + 4, 'Bounded original serial write')
        with self.output_lock:
            offset = 0
            while offset < len(raw):
                self.owner.live()
                count = os.write(self.fd, raw[offset:])
                require(count > 0, 'Original serial short write')
                offset += count
            termios.tcdrain(self.fd)

    def control(self, keys):
        length = struct.unpack('>I', self.read(4))[0]
        require(1 < length <= CONTROL_LIMIT and self.count < CONTROL_COUNT, 'Original control limit')
        self.total += length - 1
        self.count += 1
        require(self.total <= CONTROL_TOTAL, 'Original control lifetime budget')
        raw = self.read(length)
        require(raw[0] == 1, 'Fixed guest CONTROL tag required')
        return object_exact(raw[1:], keys)

    def phase_command(self):
        """Only this shipped recovery protocol, not an arbitrary JSON selector."""
        length = struct.unpack('>I', self.read(4))[0]
        require(1 < length <= CONTROL_LIMIT and self.count < CONTROL_COUNT, 'Original phase control limit')
        self.total += length - 1
        self.count += 1
        require(self.total <= CONTROL_TOTAL, 'Original phase control lifetime budget')
        framed = self.read(length)
        require(framed[0] == 1, 'Fixed original guest CONTROL tag required')
        raw = framed[1:]
        inspected = json.loads(raw.decode('utf-8', 'strict'))
        require(type(inspected) is dict and type(inspected.get('phase')) is str, 'Closed original phase required')
        choices = {'reserve-original-input': ('phase', 'sourceDeploymentInput'), 'install-original-input': ('phase', 'sourceDeploymentInput', 'file'), 'collector-begin': ('phase', 'begin', 'programSha256'), 'consumer-END': ('phase', 'version', 'type', 'nonce', 'streamSha256'), 'close-observations': ('phase', 'nonce', 'streamSha256'), 'reserve-source-normal-inputs': ('phase', 'references'), 'install-source-normal-input': ('phase', 'ordinal', 'reference', 'file'), 'prepare-source-normal-view': ('phase', 'begin', 'programSha256'), 'assert-source-normal-phase': ('phase', 'sha256'), 'source-normal-phase-END': ('phase', 'sha256'), 'reserve-source-phase-execution': ('phase', 'sha256', 'reference'), 'install-source-phase-execution': ('phase', 'sha256', 'reference', 'file'), 'execute-source-normal-view': ('phase', 'sha256')}
        require(inspected['phase'] in choices, 'Unknown original recovery phase refused')
        keys = choices[inspected['phase']]
        return object_exact(raw, keys)

    def reply(self, value):
        raw = canonical(value)
        require(len(raw) < CONTROL_LIMIT and self.output_count < CONTROL_COUNT and (self.output_total + len(raw) <= CONTROL_TOTAL), 'Bounded control reply lifetime required')
        self.output_count += 1
        self.output_total += len(raw)
        self.write(struct.pack('>I', len(raw) + 1) + b'\x01' + raw)

    def collector_bytes(self, raw):
        require(type(raw) is bytes and 0 < len(raw) <= 65536, 'Fixed bounded original collector raw chunk required')
        self.write(struct.pack('>I', len(raw) + 1) + b'\x02' + raw)


class CollectorFrames:
    """Streaming verifier; complete raw data is forwarded with bounded buffering."""

    def __init__(self):
        self.wire_hash = hashlib.sha256()
        self.wire_bytes = 0
        self.ordinal = 0
        self.record = None
        self.total = 0
        self.complete = False
        self.stream_sha256 = None

    def accept_magic(self, raw):
        require(raw == COLLECTOR_MAGIC, 'Original collector magic differs')
        self.wire_hash.update(raw)
        self.wire_bytes += len(raw)

    def accept(self, framed):
        require(not self.complete and len(framed) >= 5, 'Unexpected collector bytes')
        length = struct.unpack('>I', framed[:4])[0]
        require(1 <= length <= FRAME_LIMIT and len(framed) == length + 4, 'Original collector physical frame differs')
        self.wire_bytes += len(framed)
        require(self.wire_bytes <= WIRE_LIMIT, 'Original collector wire budget')
        tag, payload = (framed[4], framed[5:])
        if tag == 1:
            require(self.record is None and self.ordinal < 5, 'Unexpected START')
            row = object_exact(payload, ('version', 'ordinal', 'kind', 'identity'))
            expected = RECORDS[self.ordinal]
            require(row == {'version': 2, 'ordinal': self.ordinal + 1, 'kind': expected[0], 'identity': expected[1]}, 'Original collector membership differs')
            self.ordinal += 1
            self.record = {'bytes': 0, 'hash': hashlib.sha256(), 'maximum': expected[2]}
        elif tag == 2:
            require(self.record is not None and 5 <= len(payload) <= 65540, 'Unexpected DATA')
            require(struct.unpack('>I', payload[:4])[0] == self.ordinal, 'Original collector ordinal differs')
            self.record['bytes'] += len(payload) - 4
            require(self.record['bytes'] <= self.record['maximum'], 'Logical record budget')
            self.record['hash'].update(payload[4:])
            self.total += len(payload) - 4
        elif tag == 3:
            require(self.record is not None, 'Unexpected END')
            row = object_exact(payload, ('version', 'ordinal', 'bytes', 'sha256'))
            require(row == {'version': 2, 'ordinal': self.ordinal, 'bytes': str(self.record['bytes']), 'sha256': self.record['hash'].hexdigest()}, 'Original collector record digest differs')
            self.record = None
        elif tag == 4:
            require(self.record is None and self.ordinal == 5, 'Incomplete collection')
            row = object_exact(payload, ('version', 'records', 'totalBytes', 'sha256'))
            self.stream_sha256 = self.wire_hash.hexdigest()
            require(row == {'version': 2, 'records': 5, 'totalBytes': str(self.total), 'sha256': self.stream_sha256}, 'Original stream digest differs')
            self.complete = True
        else:
            raise RuntimeError('Unknown collector tag')
        if tag != 4:
            self.wire_hash.update(framed)


class OriginalMount:
    """Original guest kernel block FD + original mount, never a UUID-only loan.

    The enrolled image/profile supports one Hyper-V synthetic SCSI controller.
    H2 binds the actual attachment slot and file before this fixed bootstrap may
    match the sole kernel SCSI LUN. The guest UUID corroborates that association;
    it cannot construct host membership or replace the H2 file/birth proof.
    """

    def __init__(self, owner, association, root, working=False):
        require(root['scope'] in ('source-full', 'quarantine-original'), 'Only protected source observation/engine mounts')
        self.owner = owner
        self.association = association
        self.root = root
        self.working = working
        self.original = None
        self.entered = self.returned = self.unmount_entered = self.unmount_returned = False
        self.readonly_entered = self.readonly_returned = False
        self.target = root['mountpoint']
        if working:
            require(root['scope'] != 'recipient-effective' and type(root['ordinal']) is int and (0 <= root['ordinal'] < 16), 'Distinct Q engine leg required; R may not measure a clone')
            self.target = '/mnt/gaia-cold-recovery/engine-' + str(root['ordinal'])
        owner.mounts.append(self)

    def acquire(self):
        association = self.association
        require(type(association['source']) is dict and association['source']['participant'] == self.root['participant'], 'Selected root belongs to the SAME actual source participant')
        require(type(association['controllerNumber']) is int and association['controllerNumber'] == 0 and (type(association['controllerLocation']) is int) and (1 <= association['controllerLocation'] <= 63), 'Original enrolled sole-controller attachment required')
        matches = []
        entries = os.listdir('/sys/class/block')
        require(len(entries) <= 256, 'Bounded original block inventory required')
        for name in entries:
            if not (name.startswith('sd') and name[2:].isalpha() and (len(name) <= 5)):
                continue
            device = os.path.realpath('/sys/class/block/' + name + '/device')
            scsi = device.rsplit('/', 1)[-1].split(':')
            if len(scsi) == 4 and all((x.isdecimal() for x in scsi)) and (int(scsi[3]) == association['controllerLocation']):
                require(scsi[1] == '0' and scsi[2] == '0', 'Unexpected SCSI channel/target')
                matches.append(name)
        require(len(matches) == 1, 'Ambiguous/missing actual original SCSI LUN')
        disk = matches[0]
        candidates = [disk]
        for name in entries:
            if name.startswith(disk) and name[len(disk):].isdecimal():
                require(os.path.exists('/sys/class/block/' + name + '/partition'), 'Kernel partition association required')
                candidates.append(name)
        require(len(candidates) <= 129, 'Original partition inventory bound')
        found = []
        for name in candidates:
            original = self.owner.open('/dev/' + name, os.O_RDWR)
            require(stat.S_ISBLK(original['stat'].st_mode), 'Original block descriptor required')
            superblock = os.pread(original['fd'], 1024, 1024)
            if len(superblock) == 1024 and superblock[56:58] == b'S\xef':
                fsuuid = str(uuid.UUID(bytes=superblock[104:120]))
                if fsuuid == self.root['filesystemUuid']:
                    found.append(original)
                    continue
            self.owner.close(original)
        require(len(found) == 1, 'Original EXT4 filesystem/partition association differs')
        self.original = found[0]
        readonly = not self.working
        require(association['leg'] == ('engine-working' if self.working else 'observation-working'), 'Original native copy leg differs')
        require(self.target.startswith('/mnt/gaia-cold-recovery/') and os.path.normpath(self.target) == self.target, 'Fixed enrolled mount namespace required')
        os.mkdir(self.target, 0o700)
        before = os.lstat(self.target)
        require(stat.S_ISDIR(before.st_mode) and before.st_uid == 0 and (before.st_mode & 511 == 448), 'Original root-only mount directory required')
        self.directory_before = before
        self.libc = ctypes.CDLL(None, use_errno=True)
        self.libc.mount.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_ulong, ctypes.c_char_p]
        self.libc.mount.restype = ctypes.c_int
        self.libc.umount2.argtypes = [ctypes.c_char_p, ctypes.c_int]
        self.libc.umount2.restype = ctypes.c_int
        self.libc.syncfs.argtypes = [ctypes.c_int]
        self.libc.syncfs.restype = ctypes.c_int
        self.entered = True
        flags = 2 | 4 | 1024
        if readonly or self.working:
            flags |= 8
        result = self.libc.mount((PROC_SELF_FD + str(self.original['fd'])).encode(), self.target.encode(), b'ext4', flags, b'')
        self.returned = True
        if result != 0:
            self.owner.hold(OSError(ctypes.get_errno(), 'Original mount refused'))
        after = os.stat(self.target)
        require(after.st_dev == self.original['stat'].st_rdev, 'Actual mounted root does not belong to original block FD')
        self.mounted_device = after.st_dev
        if readonly:
            directory = self.owner.open(self.target, os.O_RDONLY | os.O_DIRECTORY)
            require(self.libc.syncfs(directory['fd']) == 0, 'Original recovered view syncfs refused')
            require(self.libc.mount(None, self.target.encode(), None, flags | 1 | 32, None) == 0, 'Original recovered view readonly remount refused')
            self.readonly_entered = True
            fcntl.ioctl(self.original['fd'], 4701, array.array('i', [1]), True)
            self.readonly_returned = True
            actual = array.array('i', [0])
            fcntl.ioctl(self.original['fd'], 4702, actual, True)
            require(actual[0] == 1, 'Original recovered view block-RO ACK required')
            require(os.statvfs(self.target).f_flag & os.ST_RDONLY, 'Actual recovered view must remain readonly')
        return self

    def assert_original(self):
        require(self.returned and (not self.unmount_entered) and (self.original is not None), 'SAME live original mount required')
        require(os.fstat(self.original['fd']).st_rdev == self.mounted_device == os.stat(self.target).st_dev, 'Original mounted device changed')

    def close(self):
        self.assert_original()
        require(all((child.get('settled') is True for child in self.owner.children)), 'Every original child/pipes must settle before data unmount')
        for original in self.owner.files:
            if original['returned'] and (not original['closeEntered']):
                actual = os.fstat(original['fd'])
                if actual.st_dev == self.mounted_device:
                    self.owner.close(original)
        self.unmount_entered = True
        result = self.libc.umount2(self.target.encode(), 0)
        self.unmount_returned = True
        if result != 0:
            self.owner.hold(OSError(ctypes.get_errno(), 'Original unmount refused'))
        after = os.lstat(self.target)
        require((after.st_dev, after.st_ino) == (self.directory_before.st_dev, self.directory_before.st_ino), 'Original mount directory was replaced')


def held_bytes(original, maximum):
    require(original['stat'].st_size <= maximum, 'Original input byte bound')
    raw = os.pread(original['fd'], original['stat'].st_size, 0)
    require(len(raw) == original['stat'].st_size and (not os.pread(original['fd'], 1, len(raw))), 'Original input EOF required')
    recheck(original)
    return raw


def exact_dict(value, keys):
    require(type(value) is dict and set(value) == set(keys), 'Closed descriptor required')
    return value


def canonical_uuid(value):
    require(type(value) is str and str(uuid.UUID(value)) == value, 'Canonical original UUID required')
    return value


def relative_path(value):
    require(type(value) is str and 0 < len(value.encode('utf-8')) <= 1024 and (not value.startswith('/')) and ('\\' not in value) and (os.path.normpath(value) == value) and all((part not in ('', '.', '..') for part in value.split('/'))) and (not any((ord(c) < 32 for c in value))), 'Closed relative layout required')
    return value


def parse_original_clean_layout(raw):
    """Closed asset codec only; parsed source roles never grant native authority."""
    require(type(raw) is bytes and 0 < len(raw) <= 1048576, 'Original raw layout asset byte cap')
    inspected = json.loads(raw.decode('utf-8', 'strict'))
    require(type(inspected) is dict and type(inspected.get('version')) is int and inspected['version'] == 3 and inspected.get('profile') == 'gaia-current-composite-source-layout-v1', 'Closed current composite source layout required')
    keys = ('version', 'profile', 'roots', 'postgres', 'redis', 'protectedSourceRoles')
    layout = object_exact(raw, keys)
    require(layout['version'] == 3 and type(layout['roots']) is list and (1 <= len(layout['roots']) <= 16), 'Complete bounded root profile required')
    ordinals, mountpoints = ([], set())
    for root in layout['roots']:
        exact_dict(root, ('ordinal', 'participant', 'originalMountpoint', 'scope', 'filesystemUuid', 'mountpoint', 'nativeAttachmentOrdinal'))
        require(type(root['ordinal']) is int and 0 <= root['ordinal'] <= 15 and (type(root['nativeAttachmentOrdinal']) is int) and (0 <= root['nativeAttachmentOrdinal'] <= 18) and (root['scope'] in ('source-full', 'quarantine-original')) and root['participant'] in ('azure-backend', 'execution'), 'Closed original root association required')
        canonical_uuid(root['filesystemUuid'])
        require(type(root['originalMountpoint']) is str and root['originalMountpoint'].startswith('/') and os.path.normpath(root['originalMountpoint']) == root['originalMountpoint'] and not root['originalMountpoint'].startswith('//') and '\\' not in root['originalMountpoint'], 'Canonical original participant filesystem prefix required')
        require(type(root['mountpoint']) is str and root['mountpoint'].startswith('/mnt/gaia-cold-recovery/') and (os.path.normpath(root['mountpoint']) == root['mountpoint']) and (root['mountpoint'] not in mountpoints), 'Distinct enrolled mountpoint required')
        ordinals.append(root['ordinal'])
        mountpoints.add(root['mountpoint'])
    require(ordinals == sorted(set(ordinals)) and len({root['filesystemUuid'] for root in layout['roots']}) == len(layout['roots']), 'Complete distinct ordered roots and portable filesystem identities required')
    for engine in ('postgres', 'redis'):
        entry = exact_dict(layout[engine], ('rootOrdinal', 'relativeDataDirectory'))
        require(type(entry['rootOrdinal']) is int and entry['rootOrdinal'] in ordinals, 'Original complete engine root required')
        relative_path(entry['relativeDataDirectory'])
        selected = next(row for row in layout['roots'] if row['ordinal'] == entry['rootOrdinal'])
        require(selected['participant'] == 'azure-backend', 'Original database engines belong only to backend source disks')
    require({row['participant'] for row in layout['roots']} == {'azure-backend', 'execution'}, 'Both actual participants must have protected original roots')
    if layout['version'] == 3:
        role_keys = ('version', 'profile', 'retainedData', 'originalAgentConfiguration', 'signedDistribution')
        if 'backendCarriers' in layout['protectedSourceRoles']:
            role_keys += ('backendCarriers',)
        roles = exact_dict(layout['protectedSourceRoles'], role_keys)
        require(type(roles['version']) is int and roles['version'] == 1 and (roles['profile'] == 'gaia-maintained-agent-retained-file-roles-v1'), 'Closed maintained source-role profile required')
        retained = exact_dict(roles['retainedData'], ('rootOrdinal', 'filesystemUuid', 'originalMountpoint'))
        config = exact_dict(roles['originalAgentConfiguration'], ('rootOrdinal', 'relativePath', 'bytes', 'sha256'))
        distribution = exact_dict(roles['signedDistribution'], ('rootOrdinal', 'descriptorRelativePath', 'signatureRelativePath'))
        require(type(distribution['rootOrdinal']) is int and any(root['ordinal'] == distribution['rootOrdinal'] and root['participant'] == 'execution' for root in layout['roots']), 'Signed original source distribution belongs to execution filesystem')
        for field in ('descriptorRelativePath', 'signatureRelativePath'):
            relative_path(distribution[field])
        for row in (retained, config):
            require(type(row['rootOrdinal']) is int and row['rootOrdinal'] in ordinals, 'Protected source role must join SAME existing original root')
            require(next(root for root in layout['roots'] if root['ordinal'] == row['rootOrdinal'])['participant'] == 'execution', 'Original native agent roles belong only to execution source disks')
        selected = next((root for root in layout['roots'] if root['ordinal'] == retained['rootOrdinal']))
        require(canonical_uuid(retained['filesystemUuid']) == selected['filesystemUuid'], 'Retained-role filesystem UUID differs from selected root')
        original = retained['originalMountpoint']
        require(type(original) is str and original.startswith('/') and (not original.startswith('//')) and (original != '/') and (len(original.encode('utf-8', 'strict')) <= 4096) and (os.path.normpath(original) == original) and ('\\' not in original) and (not any((ord(c) < 32 or ord(c) == 127 for c in original))), 'Canonical original source mountpoint DATA required')
        relative = config['relativePath']
        require(type(relative) is str and 0 < len(relative.encode('utf-8', 'strict')) <= 4096 and (not relative.startswith('/')) and ('\\' not in relative) and (os.path.normpath(relative) == relative) and all((part not in ('', '.', '..') for part in relative.split('/'))) and (not any((ord(c) < 32 or ord(c) == 127 for c in relative))), 'Closed original protected-config role path required')
        require(type(config['bytes']) is int and 0 < config['bytes'] <= 1048576, 'Original protected config byte cap')
        digest(config['sha256'])
        if 'backendCarriers' in roles:
            carriers = roles['backendCarriers']
            require(type(carriers) is list and len(carriers) == 2, 'Complete qualified backend carrier pair required')
            require([row.get('role') for row in carriers] == ['backend-software', 'backend-unit'], 'Closed ordered backend carrier roles required')
            names = set()
            for carrier in carriers:
                exact_dict(carrier, ('role', 'rootOrdinal', 'relativePath', 'bytes', 'sha256', 'unit', 'entrypoint'))
                require(type(carrier['rootOrdinal']) is int and any(root['ordinal'] == carrier['rootOrdinal'] and root['participant'] == 'azure-backend' for root in layout['roots']), 'Backend carrier belongs to an actual original backend filesystem')
                relative_path(carrier['relativePath'])
                identity = (carrier['rootOrdinal'], carrier['relativePath'])
                require(identity not in names, 'Backend carrier aliases refused')
                names.add(identity)
                require(type(carrier['bytes']) is int and 0 < carrier['bytes'] <= 1048576, 'Bounded original backend carrier required')
                digest(carrier['sha256'])
                require(type(carrier['unit']) is str and re.fullmatch(r'[A-Za-z0-9_.@-]+\.service', carrier['unit']) is not None and len(carrier['unit']) <= 255, 'Exact stable original service unit required')
                entry = carrier['entrypoint']
                require(type(entry) is str and entry.startswith('/') and os.path.normpath(entry) == entry and '\\' not in entry and len(entry.encode('utf-8', 'strict')) <= 4096 and not any(ord(character) < 32 or ord(character) == 127 for character in entry), 'Canonical original backend entry carrier join required')
    return layout


class CleanProfile:

    def __init__(self, owner):
        self.owner = owner
        require(os.getuid() == os.geteuid() == os.getgid() == os.getegid() == 0, 'Original root actor required')
        require(sys.version_info[:3] == (3, 12, 10) and platform.machine() == 'x86_64', 'Enrolled exact Python/x64 runtime required')
        require(resource.getrlimit(resource.RLIMIT_NOFILE)[0] >= 8192, 'Actual complete fixed recovery FD budget required')
        self.held = []
        profile_file = protected_file(owner, PROFILE, None, CONTROL_LIMIT)
        self.held.append(profile_file)
        self.profile = object_exact(held_bytes(profile_file, CONTROL_LIMIT), ('version', 'guestBootstrap', 'toolProfileSha256', 'schemaProfileSha256', 'layoutProfileSha256'))
        require(self.profile['version'] == 1, 'Fixed clean profile version required')
        guest = exact_dict(self.profile['guestBootstrap'], ('version', 'os', 'architecture', 'python', 'node', 'bootstrap'))
        require(guest['version'] == 2 and guest['os'] == 'ubuntu-24.04' and (guest['architecture'] == 'x64'), 'Enrolled clean Ubuntu profile required')
        python = exact_dict(guest['python'], ('version', 'path', 'binarySha256'))
        node = exact_dict(guest['node'], ('version', 'path', 'binarySha256'))
        require(python['version'] == '3.12.10' and python['path'] == FIXED_PYTHON and (node['version'] == '24.22.1') and (node['path'] == FIXED_NODE), 'Fixed exact guest executable identities required')
        bootstrap = exact_dict(guest['bootstrap'], ('path', 'sourceSha256', 'unitPath', 'unitSha256'))
        require(bootstrap['path'] == FIXED_SOURCE and bootstrap['unitPath'] == FIXED_UNIT and (os.path.abspath(__file__) == FIXED_SOURCE), 'Shipped original entrypoint required')
        self.python = protected_file(owner, FIXED_PYTHON, python['binarySha256'], 536870912, True)
        self.node = protected_file(owner, FIXED_NODE, node['binarySha256'], 536870912, True)
        self.held.extend((self.python, self.node, protected_file(owner, FIXED_SOURCE, bootstrap['sourceSha256'], CONTROL_TOTAL), protected_file(owner, FIXED_UNIT, bootstrap['unitSha256'], CONTROL_LIMIT)))
        require((os.stat('/proc/self/exe').st_dev, os.stat('/proc/self/exe').st_ino) == (self.python['stat'].st_dev, self.python['stat'].st_ino), 'Actual interpreter differs from original pinned FD')
        self.raw_profiles = {}
        for name, maximum in (('tool', CONTROL_LIMIT), ('schema', CONTROL_TOTAL), ('layout', CONTROL_LIMIT)):
            original = protected_file(owner, '/opt/gaia-recovery/profiles/' + name + '.json', self.profile[name + 'ProfileSha256'], maximum)
            self.held.append(original)
            self.raw_profiles[name] = held_bytes(original, maximum)
        self.tool = object_exact(self.raw_profiles['tool'], ('version', 'collectorSha256', 'runtime', 'filesystemPython', 'postgres', 'redis', 'schemaProfileSha256', 'layoutProfileSha256', 'applicationSchemaSha256', 'semanticProjectionSha256', 'normalConfiguration', 'nativeData'))
        require(self.tool['version'] == 3 and self.tool['schemaProfileSha256'] == self.profile['schemaProfileSha256'] and (self.tool['layoutProfileSha256'] == self.profile['layoutProfileSha256']) and (self.tool['semanticProjectionSha256'] == self.tool['collectorSha256']), 'Original complete tool/schema/projection profile differs')
        for key in ('applicationSchemaSha256', 'collectorSha256', 'semanticProjectionSha256'):
            digest(self.tool[key])
        for key, required, binary in (('runtime', {'engine': 'node', 'version': '24.22.1', 'architecture': 'x64', 'path': FIXED_NODE}, self.node), ('filesystemPython', {'engine': 'python', 'version': '3.12.10', 'architecture': 'x64', 'path': FIXED_PYTHON}, self.python)):
            value = exact_dict(self.tool[key], ('engine', 'version', 'architecture', 'binarySha256', 'path'))
            require(all((value[field] == expected for field, expected in required.items())) and value['binarySha256'] == binary['sha256'], 'Original tool executable differs')
        native_data = exact_dict(self.tool['nativeData'], ('version', 'profile', 'releaseId', 'manifestSha256', 'bootstrapManifestSha256', 'bootstrapVerifierSha256', 'entrySha256', 'entryBytes', 'signedArtifactQualificationSha256', 'sourceSigningKeys'))
        require(type(native_data['version']) is int and native_data['version'] == 1 and native_data['profile'] == 'gaia-current-signed-native-data-reader-v1', 'Closed authenticated current reader selection required')
        canonical_uuid(native_data['releaseId'])
        for field in ('manifestSha256', 'bootstrapManifestSha256', 'bootstrapVerifierSha256', 'entrySha256', 'signedArtifactQualificationSha256'):
            digest(native_data[field])
        require(type(native_data['entryBytes']) is int and 0 < native_data['entryBytes'] <= 1048576, 'Bounded fixed current reader entry required')
        require(type(native_data['sourceSigningKeys']) is list and 1 <= len(native_data['sourceSigningKeys']) <= 8, 'Independently selected source release public key set required')
        key_hashes = set()
        for key in native_data['sourceSigningKeys']:
            exact_dict(key, ('spkiDerBase64', 'sha256')); digest(key['sha256'])
            raw = base64.b64decode(key['spkiDerBase64'], validate=True)
            require(0 < len(raw) <= 4096 and base64.b64encode(raw).decode() == key['spkiDerBase64'] and hashlib.sha256(raw).hexdigest() == key['sha256'] and key['sha256'] not in key_hashes, 'Canonical unique SPKI source key commitment required')
            key_hashes.add(key['sha256'])
        # Code authority is the independently qualified CLEAN image. The fixed
        # collector then runs the maintained full-bootstrap/release verifier
        # before importing any reader from the separately signed reader tree.
        verifier = protected_file(owner, '/opt/gaia-recovery/current-agent-data/trusted-bootstrap/apps/workspace-machine-agent/dist/release/verifyMachineAgentRelease.js', native_data['bootstrapVerifierSha256'], 1048576)
        entry = protected_file(owner, '/opt/gaia-recovery/current-agent-data/recovery-agent/current-native-data.mjs', native_data['entrySha256'], 1048576)
        require(entry['stat'].st_size == native_data['entryBytes'], 'Fixed current reader entry length differs')
        self.held.extend((verifier, entry))
        self.layout = parse_original_clean_layout(self.raw_profiles['layout'])
        pg = exact_dict(self.tool['postgres'], ('major', 'version', 'binarySha256', 'architecture', 'blockBytes', 'walSegmentBytes', 'extensions', 'database', 'loginRole', 'uid', 'gid'))
        require(type(pg['major']) is int and pg['major'] in (16, 17, 18) and (pg['architecture'] == 'x64'), 'Qualified complete PostgreSQL build required')
        for field in ('database', 'loginRole'):
            value = pg[field]
            require(type(value) is str and 1 <= len(value.encode('utf-8')) <= 63 and (not any((ord(c) < 32 or ord(c) == 127 for c in value))), 'Qualified original PostgreSQL name required')
        redis = exact_dict(self.tool['redis'], ('version', 'binarySha256', 'persistenceProfileSha256', 'uid', 'gid', 'databases', 'persistence'))
        for engine in (pg, redis):
            require(type(engine['version']) is str and 0 < len(engine['version'].encode('utf-8')) <= 256, 'Actual qualified engine version required')
            for field in ('uid', 'gid'):
                require(type(engine[field]) is int and 1 <= engine[field] <= 2147483647, 'Qualified original nonroot engine principal required')
        require(type(redis['databases']) is list and redis['databases'] and all((type(n) is int and 0 <= n < 1024 for n in redis['databases'])) and (redis['databases'] == sorted(set(redis['databases']))), 'Complete original Redis database inventory required')
        persistence = exact_dict(redis['persistence'], ('mode', 'rdb', 'aofManifest'))
        require(persistence['mode'] in ('rdb', 'aof-rdb') and persistence['rdb'] == 'dump.rdb' and (persistence['aofManifest'] == (None if persistence['mode'] == 'rdb' else 'appendonly.aof.manifest')), 'Qualified exact Redis persistence profile required')
        digest(redis['persistenceProfileSha256'])
        self.postgres = protected_file(owner, '/opt/gaia-recovery/postgres/bin/postgres', pg['binarySha256'], 536870912, True)
        self.redis = protected_file(owner, '/opt/gaia-recovery/redis/bin/redis-server', redis['binarySha256'], 536870912, True)
        self.collector = protected_file(owner, FIXED_COLLECTOR, self.tool['collectorSha256'], CONTROL_TOTAL)
        self.held.extend((self.postgres, self.redis, self.collector))
        self.normal_modules = []
        normal = exact_dict(self.tool['normalConfiguration'], ('version', 'profile', 'root', 'catalog', 'backendConfigEntry', 'configPackageEntry', 'dotenvEntry'))
        require(normal['version'] == 1 and normal['profile'] == 'gaia-maintained-normal-config-v1' and (normal['root'] == '/opt/gaia-recovery/normal-config') and (normal['backendConfigEntry'] == 'backend/config/config.js') and (normal['configPackageEntry'] == 'config/index.js') and (normal['dotenvEntry'] == 'dotenv/index.js'), 'Required maintained normal configuration profile differs')
        reference = exact_dict(normal['catalog'], ('path', 'sha256', 'bytes'))
        require(reference['path'] == '/opt/gaia-recovery/profiles/normal-config-modules.json' and type(reference['bytes']) is int and (1 <= reference['bytes'] <= CONTROL_TOTAL), 'Fixed bounded complete normal-module catalog required')
        catalog_file = protected_file(owner, reference['path'], reference['sha256'], CONTROL_TOTAL)
        require(catalog_file['stat'].st_size == reference['bytes'], 'Original module catalog length differs')
        self.held.append(catalog_file)
        self.normal_catalog = object_exact(held_bytes(catalog_file, CONTROL_TOTAL), ('version', 'profile', 'packages', 'modules'))
        agent_data_catalog = False
        require(self.normal_catalog['version'] == 1 and self.normal_catalog['profile'] == 'gaia-maintained-normal-config-module-catalog-v1', 'Actual maintained module catalog profile differs')
        packages, modules = (self.normal_catalog['packages'], self.normal_catalog['modules'])
        require(type(packages) is list and 1 <= len(packages) <= 256 and (type(modules) is list) and (1 <= len(modules) <= 512), 'Complete bounded maintained module graph required')
        prior, package_versions = (None, {})
        for package in packages:
            exact_dict(package, ('name', 'version', 'manifestSha256', 'exportConditionsSha256', 'lockIdentitySha256'))
            require(type(package['name']) is str and 1 <= len(package['name'].encode('utf-8')) <= 256 and (type(package['version']) is str) and (1 <= len(package['version'].encode('utf-8')) <= 128), 'Original package name/version required')
            order = package['name'].encode('utf-8')
            require(prior is None or prior < order, 'Distinct bytewise ordered package catalog required')
            prior = order
            package_versions[package['name']] = package['version']
            for field in ('manifestSha256', 'exportConditionsSha256', 'lockIdentitySha256'):
                digest(package[field])
        require(all((package_versions.get(name) == version for name, version in (('@gaia-framework/config', '0.3.0'), ('dotenv', '18.0.8'), ('js-yaml', '5.5.0'), ('smol-toml', '1.9.1')))), 'Actual required normal config package versions differ')
        ids, paths, prior, total = (set(), set(), None, 0)
        for module in modules:
            exact_dict(module, ('id', 'relativePath', 'format', 'sourceSha256', 'sha256', 'bytes', 'imports'))
            name, path = (relative_path(module['id']), relative_path(module['relativePath']))
            require(re.fullmatch('[A-Za-z0-9@_.-]+(?:/[A-Za-z0-9@_.-]+)*', name) and re.fullmatch('[A-Za-z0-9@_.-]+(?:/[A-Za-z0-9@_.-]+)*', path) and (name != 'original-files') and (name not in ids) and (path not in paths) and (module['format'] in ('module', 'commonjs', 'json')) and (type(module['bytes']) is int) and (1 <= module['bytes'] <= 2097152), 'Closed actual maintained module identity/format required')
            order = name.encode('utf-8')
            require(prior is None or prior < order, 'Bytewise module catalog order required')
            prior = order
            ids.add(name)
            paths.add(path)
            total += module['bytes']
            require(total <= 33554432, 'Complete maintained module closure byte budget exceeded')
            digest(module['sourceSha256'])
            actual = protected_file(owner, normal['root'] + '/' + path, module['sha256'], 2097152)
            require(actual['stat'].st_size == module['bytes'], 'Actual maintained module bytes differ')
            self.held.append(actual)
            self.normal_modules.append(actual)
        builtin = {'node:assert', 'node:assert/strict', 'node:buffer', 'node:crypto', 'node:events', 'node:os', 'node:path', 'node:util', 'node:url'}
        for module in modules:
            require(type(module['imports']) is list and len(module['imports']) <= 128, 'Bounded actual maintained import closure required')
            previous = None
            for edge in module['imports']:
                exact_dict(edge, ('specifier', 'target'))
                require(all((type(edge[field]) is str and 1 <= len(edge[field].encode('utf-8')) <= 4096 for field in ('specifier', 'target'))), 'Closed module edge required')
                order = edge['specifier'].encode('utf-8')
                require(previous is None or previous < order, 'Distinct bytewise import edges required')
                previous = order
                if edge['specifier'] in ('fs', 'node:fs'):
                    require(edge['target'] == 'original-files', 'Original-file-only configuration facade required')
                else:
                    require(edge['target'] != 'original-files' and edge['target'] in ids | builtin, 'Unresolved/foreign maintained configuration import refused')
        require({normal['backendConfigEntry'], normal['configPackageEntry'], normal['dotenvEntry']} <= ids, 'Actual maintained configuration entrypoints missing')

    def assert_original(self):
        self.owner.live()
        for original in self.held:
            recheck(original)
        history = getattr(self, 'native_history_directory', None)
        if history is not None:
            require(history['returned'] and history['directory'] is not None, 'Original DATA-history scratch birth missing')
            held = history['directory']
            current, named = (os.fstat(held['fd']), os.stat(history['path'], follow_symlinks=False))
            before = held['stat']
            require(stat.S_ISDIR(current.st_mode) and identity(current)[:5] == identity(before)[:5] and (identity(named)[:5] == identity(current)[:5]) and (current.st_nlink == before.st_nlink) and (not os.listdir(held['fd'])), 'SAME original DATA-history scratch must be empty after positive child cleanup')


def ensure_original_recovery_logs(owner):
    path = '/run/gaia-recovery/logs'
    rows = [row for row in owner.directories if row['path'] == path]
    if not rows:
        return owner.mkdir(path)
    require(len(rows) == 1 and rows[0]['returned'] and (rows[0]['directory'] is not None), 'Only SAME exclusively born original log directory can be reused')
    original = rows[0]['directory']
    require(not original['closeEntered'], 'Original log directory was already released')
    actual = os.fstat(original['fd'])
    require(stat.S_ISDIR(actual.st_mode) and actual.st_uid == actual.st_gid == 0 and (stat.S_IMODE(actual.st_mode) == 448) and (identity(actual)[:6] == identity(original['stat'])[:6]) and (identity(os.lstat(path)) == identity(actual)), 'Actual original private log directory changed; no adoption')
    return rows[0]


class OriginalEngineChild:
    """One original fixed engine/collector process and its original pipe pair.

    Drainers stay referenced until real EOF. A deadline/error latches refusal
    and retains the actual process, pipe and output handles; it never kills a
    child, restarts an engine or substitutes a PID observation for closure.
    """

    def __init__(self, owner, role, executable, argv, uid, gid, inherited=(), extra_environment=None, stdout_consumer=None, observation_ordinal=None, service_deadline=None):
        choices = {'pg-recovery': '/opt/gaia-recovery/postgres/bin/postgres', 'pg-server': '/opt/gaia-recovery/postgres/bin/postgres', 'redis-server': '/opt/gaia-recovery/redis/bin/redis-server', 'collector': FIXED_NODE, 'normal-configuration': FIXED_PYTHON, 'node-version': FIXED_NODE, 'pg-version': '/opt/gaia-recovery/postgres/bin/postgres', 'redis-version': '/opt/gaia-recovery/redis/bin/redis-server'}
        require(role in choices and executable in owner.files and (executable['path'] == choices[role]) and (type(argv) is list) and argv and (argv[0] == choices[role]), 'Fixed source-Q original executable/role required')
        require(type(uid) is int and type(gid) is int and (role in ('collector', 'normal-configuration', 'node-version', 'pg-version', 'redis-version') and uid == gid == 0 or (role in ('pg-recovery', 'pg-server', 'redis-server') and uid > 0 and (gid > 0))), 'Explicit qualified source engine principal required')
        require(observation_ordinal is None and service_deadline is None, 'No recipient service/observer role in source-only Q')
        self.service_deadline = None
        if role.endswith('-version'):
            require(argv == [choices[role], '--version'], 'Fixed one source tool version argv required')
        if role == 'normal-configuration':
            require(len(argv) == 8 and argv[:6] == [FIXED_PYTHON, '-I', '-S', '-B', FIXED_SOURCE, '--original-normal-configuration-child'] and all((type(value) is str and re.fullmatch('[1-9][0-9]*', value) and (int(value) in inherited) for value in argv[6:])), 'Only original source native-view child FD argv permitted')
        require(type(inherited) is tuple and all((type(fd) is int and fd >= 3 for fd in inherited)) and (len(set(inherited)) == len(inherited)), 'Original inherited FD set required')
        self.owner, self.role, self.executable = (owner, role, executable)
        self.logs, self.threads = ({}, [])
        self.wait_entered = self.wait_returned = self.complete = False
        self.stdout_consumer = stdout_consumer
        environment = {'PATH': '/nonexistent', 'HOME': '/nonexistent', 'LANG': 'C', 'LC_ALL': 'C', 'TZ': 'UTC'}
        if extra_environment is not None:
            require(role == 'collector' and type(extra_environment) is dict and (set(extra_environment) == {'GAIA_COLD_PG_FD', 'GAIA_COLD_REDIS_FD', 'GAIA_COLD_NORMAL_RESULT_FD'}) and all((key in ('GAIA_COLD_PG_FD', 'GAIA_COLD_REDIS_FD', 'GAIA_COLD_NORMAL_RESULT_FD') and type(value) is str and value.isdecimal() and (int(value) in inherited) for key, value in extra_environment.items())), 'Closed original collector descriptor environment required')
            environment.update(extra_environment)
        recheck(executable)
        descriptors = tuple(sorted(set(inherited + (executable['fd'],))))
        self.published_log_outputs = {}
        spawn_mark = None
        try:
            self.original = owner.spawn(argv, executable=PROC_SELF_FD + str(executable['fd']), pass_fds=descriptors, env=environment, user=uid, group=gid, extra_groups=(), cwd='/', bufsize=0, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=False)
        except BaseException as error:
            attempts = owner.children[spawn_mark:] if spawn_mark is not None else []
            raise
        self.original['settled'] = False
        self.process = self.original['process']
        self.pidfd = None
        self.shutdown_entered = self.shutdown_returned = False
        if role == 'pg-server':
            self.pidfd = {'path': None, 'entered': True, 'returned': False, 'fd': None, 'closeEntered': False, 'closeReturned': False}
            owner.files.append(self.pidfd)
            try:
                self.pidfd['fd'] = os.pidfd_open(self.process.pid, 0)
                self.pidfd['returned'] = True
                self.pidfd['stat'] = os.fstat(self.pidfd['fd'])
            except BaseException as error:
                owner.hold(error)
        self.original['stdinCloseEntered'] = self.original['stdinCloseReturned'] = False
        for name in ('stdout', 'stderr'):
            pipe = self.original['pipes'][name]
            record = {'pipe': pipe, 'fd': None, 'eof': False, 'closeEntered': False, 'closeReturned': False, 'bytes': 0, 'hash': hashlib.sha256(), 'output': None, 'reader': None, 'complete': False, **{}}
            self.logs[name] = record
            record['fd'] = pipe.fileno()
            record['stat'] = os.fstat(record['fd'])
            require(stat.S_ISFIFO(record['stat'].st_mode), 'Actual original child pipe required')
            log_role = role + ''
            path = '/run/gaia-recovery/logs/' + log_role + '-' + name + '.bin'
            record['output'] = owner.open(path, os.O_CREAT | os.O_EXCL | os.O_RDWR, 384)
            info = record['output']['stat']
            require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and (info.st_nlink == 1) and (info.st_mode & 511 == 384), 'Exclusive original root-only child log required')
            thread = threading.Thread(target=self._drain, args=(name,), name='cold-original-' + role + '-' + name, daemon=False)
            self.threads.append(thread)
            thread.start()
        recheck(executable)

    def live(self):
        self.owner.live()
        if self.role == 'normal-native-retirement':
            self.owner.service_effect_owner.effect_current()
        require(self.service_deadline is None or time.monotonic() < self.service_deadline, 'SAME original service attempt deadline expired; child/FD custody remains held')

    def _drain(self, name):
        record = self.logs[name]
        limit = WIRE_LIMIT if self.role == 'collector' and name == 'stdout' else 4096 if self.role == 'normal-configuration' and name == 'stdout' else 8388608
        try:
            while True:
                block = os.read(record['fd'], 65536)
                if not block:
                    record['eof'] = True
                    break
                record['bytes'] += len(block)
                require(record['bytes'] <= limit, 'Original child output bound exceeded')
                offset = 0
                while offset < len(block):
                    count = os.write(record['output']['fd'], block[offset:])
                    require(count > 0, 'Original child log short write')
                    offset += count
                record['hash'].update(block)
                if name == 'stdout' and self.stdout_consumer is not None:
                    self.stdout_consumer(block)
            record['closeEntered'] = True
            record['pipe'].close()
            record['closeReturned'] = True
            output = record['output']
            os.fsync(output['fd'])
            actual = os.fstat(output['fd'])
            require(actual.st_size == record['bytes'] and actual.st_nlink == 1, 'Original output file length/identity differs')
            actual_hash = hashlib.sha256()
            at = 0
            while at < record['bytes']:
                block = os.pread(output['fd'], min(65536, record['bytes'] - at), at)
                require(block, 'Original output readback EOF before length')
                actual_hash.update(block)
                at += len(block)
            require(not os.pread(output['fd'], 1, at) and actual_hash.digest() == record['hash'].digest(), 'Original output readback hash differs')
            record['sha256'] = actual_hash.hexdigest()
            record['reader'] = self.owner.open(output['path'], os.O_RDONLY)
            before = record['reader']['stat']
            require(identity(before) == identity(actual), 'Original readonly log identity differs')
            self.owner.close(output)
            record['complete'] = True
        except BaseException as error:
            self.owner.hold(error)

    def write_input(self, raw, final=False):
        self.live()
        require(type(raw) is bytes and len(raw) <= CONTROL_LIMIT and (not self.original['stdinCloseEntered']), 'Bounded sole original stdin required')
        pipe = self.original['pipes']['stdin']
        offset = 0
        try:
            while offset < len(raw):
                self.owner.effect_current()
                count = os.write(pipe.fileno(), raw[offset:])
                require(count > 0, 'Original child stdin short write')
                offset += count
            if final:
                self.original['stdinCloseEntered'] = True
                pipe.close()
                self.original['stdinCloseReturned'] = True
        except BaseException as error:
            self.owner.hold(error)

    def assert_running(self):
        self.live()
        require(self.original['returned'] and self.original['process'] is self.process and (self.process.poll() is None), 'SAME actual live original process required')
        recheck(self.executable)

    def request_postgres_smart_shutdown(self):
        self.assert_running()
        require(self.role == 'pg-server' and self.pidfd is not None and self.pidfd['returned'] and (not self.pidfd['closeEntered']) and (not self.shutdown_entered), 'Original postmaster sole smart shutdown required')
        self.shutdown_entered = True
        try:
            signal.pidfd_send_signal(self.pidfd['fd'], signal.SIGTERM, None, 0)
            self.shutdown_returned = True
        except BaseException as error:
            self.owner.hold(error)

    def wait_natural(self):
        require(not self.wait_entered, 'Original natural wait occurs once')
        self.wait_entered = True
        while self.process.poll() is None:
            self.live()
            self.owner.failed.wait(0.05)
        result = self.process.wait()
        self.wait_returned = True
        self.original['closed'] = True
        for thread in self.threads:
            while thread.is_alive():
                self.live()
                thread.join(0.05)
        self.live()
        require(all((record['eof'] and record['closeReturned'] and record['complete'] for record in self.logs.values())) and self.original['stdinCloseReturned'], 'Actual natural process plus both EOF/sole pipe close ACKs required')
        recheck(self.executable)
        self.complete = True
        require(result == 0, 'Original fixed child failed; no replacement or late qualification')
        self.original['settled'] = True
        if self.pidfd is not None:
            self.owner.close(self.pidfd)
        return {'pid': self.process.pid, 'exitCode': result, 'argvSha256': hashlib.sha256(canonical(list(self.original['argv']))).hexdigest(), 'stdout': {'bytes': self.logs['stdout']['bytes'], 'sha256': self.logs['stdout']['sha256']}, 'stderr': {'bytes': self.logs['stderr']['bytes'], 'sha256': self.logs['stderr']['sha256']}}


def write_original_file(owner, path, raw, mode=256):
    require(type(raw) is bytes and len(raw) <= CONTROL_TOTAL, 'Bounded fixed clean input required')
    original = owner.open(path, os.O_CREAT | os.O_EXCL | os.O_RDWR, mode)
    require(original['stat'].st_uid == 0 and original['stat'].st_nlink == 1 and (original['stat'].st_mode & 511 == mode), 'Exclusive original clean input required')
    offset = 0
    while offset < len(raw):
        owner.live()
        count = os.write(original['fd'], raw[offset:])
        require(count > 0, 'Original fixed input short write')
        offset += count
    os.fsync(original['fd'])
    actual = os.fstat(original['fd'])
    require(actual.st_size == len(raw) and os.pread(original['fd'], len(raw), 0) == raw and (not os.pread(original['fd'], 1, len(raw))), 'Original fixed input readback/EOF differs')
    reader = owner.open(path, os.O_RDONLY)
    require(identity(actual) == identity(reader['stat']), 'Original clean readonly FD differs')
    owner.close(original)
    reader['sha256'] = hashlib.sha256(raw).hexdigest()
    return reader


class OriginalGuestBinding:
    """Sole original COM binding to the independently enrolled clean image.

    This does not authenticate A or grant ordinary work. H2's privately owned
    session supplies already-observed birth/attachment facts over the original
    COM lane. The guest corroborates them against held clean assets and actual
    kernel mounts before it accepts a source reference or engine operation.
    """

    def __init__(self, owner, profile, command):
        require(command.get('purpose') == 'source-Q', 'Current Q owner rejects every recipient/publisher purpose before effects')
        keys = ('version', 'phase', 'purpose', 'operationId', 'sourceCutSha256', 'sourceImagesSha256', 'nativeBindingSha256', 'guestBootstrap', 'toolProfileSha256', 'schemaProfileSha256', 'layoutProfileSha256', 'diskAssociations', 'engineAssociations', 'sourceDisks', 'sourceDiskObservations', 'physicalManifestSha256', 'sourceIdentitySha256', 'source')
        exact_dict(command, keys)
        require(type(command['version']) is int and command['version'] == 2 and (command['phase'] == 'bind-original') and (command['purpose'] in ('source-Q',)), 'Sole fixed original guest binding required')
        canonical_uuid(command['operationId'])
        for key in ('sourceCutSha256', 'sourceImagesSha256', 'nativeBindingSha256'):
            digest(command[key])
        require(command['guestBootstrap'] == profile.profile['guestBootstrap'] and all((command[name + 'ProfileSha256'] == profile.profile[name + 'ProfileSha256'] for name in ('tool', 'schema', 'layout'))), 'Actual clean image/source/unit/tool/layout differ from enrolled original H2 runtime')
        disks = command['sourceDisks']
        require(type(disks) is list and 2 <= len(disks) <= 16, 'Complete current source disk union required')
        identities, participants = set(), set()
        for index, disk in enumerate(disks):
            exact_dict(disk, ('ordinal', 'participant', 'sourceIdentitySha256', 'format', 'vhdType', 'diskBytes', 'bytes', 'sha256'))
            require(type(disk['ordinal']) is int and disk['ordinal'] == index and disk['participant'] in ('azure-backend', 'execution'), 'Contiguous actual participant inputs required')
            digest(disk['sourceIdentitySha256']); digest(disk['sha256'])
            require(disk['sourceIdentitySha256'] not in identities, 'Aliased participant input refused')
            identities.add(disk['sourceIdentitySha256']); participants.add(disk['participant'])
            require(type(disk['bytes']) is int and 1 <= disk['bytes'] <= 1099511627776, 'Bounded original disk payload required')
            if disk['participant'] == 'azure-backend':
                require(type(disk['diskBytes']) is int and 512 <= disk['diskBytes'] <= 1099511627776 and disk['diskBytes'] % 512 == 0 and disk['format'] == 'VHD' and disk['vhdType'] == 'Fixed' and disk['bytes'] == disk['diskBytes'] + 512, 'Actual backend fixed Azure VHD required')
            else:
                require(disk['format'] in ('VHD', 'VHDX') and disk['vhdType'] is None and disk['diskBytes'] is None, 'Actual execution VHD format required')
        require(participants == {'azure-backend', 'execution'} and hashlib.sha256(canonical(disks)).hexdigest() == command['sourceImagesSha256'], 'Complete participant input commitment differs')
        digest(command['physicalManifestSha256']); digest(command['sourceIdentitySha256'])
        source = exact_dict(command['source'], ('assignment', 'bootId', 'publicKeySha256', 'credentialEpoch', 'policy', 'identityStateSha256', 'assignmentStateSha256', 'configurationSha256', 'software', 'native', 'data'))
        canonical_uuid(source['bootId'])
        require(hashlib.sha256(canonical(source)).hexdigest() == command['sourceIdentitySha256'], 'Approved original source identity commitment differs')
        self.source_contract = {'version': 1, 'profile': 'gaia-current-physical-source-contract-v1', 'sourceCutSha256': command['sourceCutSha256'], 'physicalManifestSha256': command['physicalManifestSha256'], 'sourceIdentitySha256': command['sourceIdentitySha256'], 'source': source}
        observed_disks = command['sourceDiskObservations']
        require(type(observed_disks) is list and len(observed_disks) == len(disks), 'Complete actual native disk-parser observations required')
        for index, observed in enumerate(observed_disks):
            exact_dict(observed, ('ordinal', 'format', 'vhdType', 'diskBytes', 'diskIdentifier'))
            require(type(observed['ordinal']) is int and observed['ordinal'] == index and observed['format'] == disks[index]['format'] and observed['vhdType'] in ('Fixed', 'Dynamic') and type(observed['diskBytes']) is int and 512 <= observed['diskBytes'] <= 1099511627776 and observed['diskBytes'] % 512 == 0, 'Actual original native input geometry differs')
            canonical_uuid(observed['diskIdentifier'])
            for field in ('diskBytes', 'vhdType'):
                require(disks[index][field] is None or observed[field] == disks[index][field], 'Known backend geometry differs from actual native observation')
        self.source_disk_observations = observed_disks
        self.source_disks = disks
        self.owner, self.profile, self.command = (owner, profile, dict(command))
        self.mounts, self.engine_mounts = ({}, {})
        self.input = self.engines = self.collector = None
        self.receiver_launch = None
        self.normal_private_inputs = self.normal_configuration = None
        self.reserved_input = self.installed_input = False
        self.context = {key: command[key] for key in ('purpose', 'operationId', 'sourceCutSha256', 'sourceImagesSha256', 'nativeBindingSha256')}
        associations = command['diskAssociations']
        maximum = 19
        require(type(associations) is list and 2 <= len(associations) <= maximum, 'Complete bounded original attachment set required')
        by_ordinal, locations, file_ids = ({}, set(), set())
        for item in associations:
            exact_dict(item, ('ordinal', 'fileId', 'diskIdentifier', 'controllerNumber', 'controllerLocation', 'leg', 'initialSha256', 'source'))
            require(type(item['ordinal']) is int and 0 <= item['ordinal'] < maximum and (item['ordinal'] not in by_ordinal) and (type(item['fileId']) is str) and re.fullmatch('[0-9a-f]{16}', item['fileId']) and (item['fileId'] not in file_ids) and (type(item['controllerNumber']) is int) and (item['controllerNumber'] == 0) and (type(item['controllerLocation']) is int) and (0 <= item['controllerLocation'] <= 63) and (item['controllerLocation'] not in locations), 'Actual original attachment identity/slot alias refused')
            canonical_uuid(item['diskIdentifier'])
            digest(item['initialSha256'])
            require(item['leg'] in ('clean-os', 'observation-working', 'engine-working'), 'Closed original attachment role required')
            require((item['ordinal'] == item['controllerLocation'] == 0) == (item['leg'] == 'clean-os'), 'Actual clean OS must retain original slot zero')
            if item['leg'] == 'clean-os':
                require(item['source'] is None, 'Clean Q OS is not a source disk')
            else:
                source = exact_dict(item['source'], ('ordinal', 'participant', 'sourceIdentitySha256', 'sha256'))
                require(type(source['ordinal']) is int and 0 <= source['ordinal'] < len(disks), 'Actual attachment must name its original immutable input')
                original = disks[source['ordinal']]
                require(all(source[field] == original[field] for field in source), 'Attachment original participant binding differs')
                require(item['leg'] != 'engine-working' or source['participant'] == 'azure-backend', 'Engine working copy cannot belong to execution source')
            by_ordinal[item['ordinal']] = item
            locations.add(item['controllerLocation'])
            file_ids.add(item['fileId'])
        require(set(by_ordinal) == set(range(len(associations))), 'Complete original contiguous attachment ordinals required')
        require(by_ordinal[0]['leg'] == 'clean-os' and by_ordinal[0]['controllerLocation'] == 0 and (sum((item['leg'] == 'clean-os' for item in associations)) == 1), 'One actual original clean OS attachment required')
        observed = [item['source']['ordinal'] for item in associations if item['leg'] == 'observation-working']
        require(sorted(observed) == list(range(len(disks))), 'Every immutable participant disk needs exactly one distinct read-only observation copy')
        engines = command['engineAssociations']
        require(type(engines) is list and len(engines) <= 2, 'Only Q has distinct authenticated engine working attachments')
        engine_ordinals = {}
        for item in engines:
            exact_dict(item, ('rootOrdinal', 'attachmentOrdinal'))
            require(type(item['rootOrdinal']) is int and type(item['attachmentOrdinal']) is int and (item['rootOrdinal'] not in engine_ordinals) and (item['attachmentOrdinal'] in by_ordinal) and (by_ordinal[item['attachmentOrdinal']]['leg'] == 'engine-working'), 'Exact Q recovered engine association required')
            engine_ordinals[item['rootOrdinal']] = item['attachmentOrdinal']
        self.associations = by_ordinal
        self.engine_ordinals = engine_ordinals

    def acquire(self):
        self.profile.assert_original()
        self.host_namespace = enter_original_host_namespace(self.owner)
        runtime = self.owner.open('/run/gaia-recovery', os.O_RDONLY | os.O_DIRECTORY)
        require(stat.S_ISDIR(runtime['stat'].st_mode) and runtime['stat'].st_uid == runtime['stat'].st_gid == 0 and (runtime['stat'].st_mode & 511 == 448) and (not tuple(original_directory_names(self.owner, runtime))), 'Fresh actual root-only runtime namespace required')
        for name in ('incoming', 'work', 'private'):
            self.owner.mkdir('/run/gaia-recovery/' + name)
        self.owner.mkdir('/run/gaia-recovery/incoming/' + self.context['operationId'])
        self.owner.mkdir('/run/gaia-recovery/private/' + self.context['operationId'])
        used = {0}
        for root in self.profile.layout['roots']:
            require(root['scope'] in ('source-full', 'quarantine-original'), 'Q may not bind a normal recipient-effective root')
            ordinal = root['nativeAttachmentOrdinal']
            require(ordinal in self.associations and ordinal != 0, 'Every original root must join actual attached data')
            association = self.associations[ordinal]
            mount = OriginalMount(self.owner, association, root)
            self.mounts[root['ordinal']] = mount
            mount.acquire()
            used.add(ordinal)
        required = {self.profile.layout[name]['rootOrdinal'] for name in ('postgres', 'redis')}
        require(set(self.engine_ordinals) == required, 'Complete Q PostgreSQL/Redis engine-copy roots required')
        for ordinal in sorted(required):
            root = next((row for row in self.profile.layout['roots'] if row['ordinal'] == ordinal))
            attachment = self.engine_ordinals[ordinal]
            mount = OriginalMount(self.owner, self.associations[attachment], root, working=True)
            self.engine_mounts[ordinal] = mount
            mount.acquire()
            used.add(attachment)
        require(used == set(self.associations), 'Unaccounted guest data attachment refused')
        self.assert_original()
        return {'phase': 'bound-original', 'nativeBindingSha256': self.context['nativeBindingSha256']}

    def assert_original(self):
        self.profile.assert_original()
        for mount in (*self.mounts.values(), *self.engine_mounts.values()):
            mount.assert_original()

    def reserve_source_runtime(self, command):
        self.assert_original()
        exact_dict(command, ('phase', 'sourceDeploymentInput'))
        require(command['phase'] == 'reserve-original-input' and (not self.reserved_input) and (self.engines is None), 'Sole original source-reference reservation before engines required')
        self.reserved_input = True
        self.input = OriginalSourceRuntimeInput(self.owner, self.context, command['sourceDeploymentInput'])
        return self.input.reservation()

    def install_source_runtime(self, command):
        self.assert_original()
        require(self.input is not None and self.reserved_input and (not self.installed_input) and (self.engines is None), 'SAME original reserved input before engine startup required')
        result = self.input.install(command)
        self.installed_input = True
        self.assert_original()
        return result

    def prepare_original_source_normal_view(self, command):
        require(type(self) is OriginalGuestBinding, 'SAME original guest binding required')
        self.assert_original()
        require(True and self.input is not None and (type(self.normal_private_inputs) is OriginalSourceNormalPrivateInputs) and (self.normal_configuration is None) and (self.engines is None) and (self.collector is None), 'Sole original prepared Q normal view before engine/collector activation required')
        require(command['programSha256'] == self.profile.collector['sha256'], 'SAME independently enrolled collector required')
        begin = exact_dict(command['begin'], ('version', 'type', 'nonce', 'purpose', 'toolProfileSha256', 'schemaProfileSha256', 'layoutProfileSha256', 'sourceImagesSha256', 'sourceCutSha256', 'actualNativeBindingSha256', 'sourceDeploymentInput', 'expectedStatePolicySha256', 'projectionContext', 'sourceContract'))
        require(type(begin['version']) is int and begin['version'] == 2 and (begin['type'] == 'collector-begin') and begin['purpose'] == 'source-Q' and (type(begin['nonce']) is str) and re.fullmatch('[A-Za-z0-9_-]{43}', begin['nonce']) and (begin['sourceDeploymentInput'] == self.input.reference), 'Closed same original Q phase context/input required')
        require(begin['sourceContract'] == self.source_contract, 'SAME original physical source contract required before normal replay')
        require(begin['expectedStatePolicySha256'] is None, 'Source-Q has no recipient expected policy')
        for key in ('sourceImagesSha256', 'sourceCutSha256'):
            require(begin[key] == self.context[key], 'Original Q phase artifact lineage differs')
        require(begin['actualNativeBindingSha256'] == self.context['nativeBindingSha256'], 'SAME Q native birth association required')
        for key in ('toolProfileSha256', 'schemaProfileSha256', 'layoutProfileSha256'):
            require(begin[key] == self.profile.profile[key], 'Original Q phase selected profile differs')
        projection = exact_dict(begin['projectionContext'], ('version', 'computerId', 'sourceMachineId', 'recipientMachineId', 'operationId'))
        require(type(projection['version']) is int and projection['version'] == 1 and (projection['operationId'] == self.context['operationId']), 'Original Q phase projection differs')
        require(projection['recipientMachineId'] is None, 'Q projection cannot acquire recipient authority')
        for key in ('computerId', 'sourceMachineId'):
            canonical_uuid(projection[key])
        self.normal_configuration = OriginalSourceNormalConfiguration(self, begin)
        phase = self.normal_configuration.prepare_original_configuration_phase()
        observation = phase.assert_original()
        return {'phase': 'prepare-source-normal-view', 'nonce': begin['nonce'], 'nativeBindingSha256': self.context['nativeBindingSha256'], 'observation': observation}

    def assert_original_source_normal_phase(self, sha256, final=False):
        require(type(self) is OriginalGuestBinding, 'SAME original guest binding required')
        require(type(self.normal_configuration) is OriginalSourceNormalConfiguration and type(getattr(self.normal_configuration, 'execution_phase', None)) is OriginalSourceConfigurationExecutionPhase, 'SAME actual privately retained paused Q configuration phase required')
        phase = self.normal_configuration.execution_phase
        observation = phase.assert_original()
        require(hashlib.sha256(canonical(observation)).hexdigest() == digest(sha256), 'SAME original phase observation differs')
        if final:
            require(phase.input_returned and phase.input_reader is not None, 'Actual original phase file delivery/readback/positive writer close required before END')
            original_fd_bytes(self.owner, phase.input_reader, RECIPIENT_NORMAL_INPUT_LIMITS['execution'], phase.input_reference)
            phase.loan_ended = True
        return {'phase': 'source-normal-phase-END' if final else 'assert-source-normal-phase', 'sha256': sha256}

    def start_original_source_collection(self, command, serial):
        """Actual Q-only engine/collector composition under the original COM.

        R deliberately does not enter this source preparation branch: its
        persistent transformations and target service input require the actual
        separate original held transformation before target measurement.
        """
        self.assert_original()
        exact_dict(command, ('phase', 'begin', 'programSha256'))
        require(command['phase'] == 'collector-begin' and True and self.installed_input and (self.input is not None) and self.input.returned and (self.engines is None) and (self.collector is None) and (not getattr(self, 'collection_entered', False)) and (type(serial) is Serial) and (serial.owner is self.owner), 'Sole SAME original source-Q collection before any engine required')
        self.collection_entered = True
        require(command['programSha256'] == self.profile.collector['sha256'], 'SAME independently enrolled clean collector program required')
        begin = command['begin']
        exact_dict(begin, ('version', 'type', 'nonce', 'purpose', 'toolProfileSha256', 'schemaProfileSha256', 'layoutProfileSha256', 'sourceImagesSha256', 'sourceCutSha256', 'actualNativeBindingSha256', 'sourceDeploymentInput', 'expectedStatePolicySha256', 'projectionContext', 'sourceContract'))
        require(type(begin['version']) is int and begin['version'] == 2 and (begin['type'] == 'collector-begin') and begin['purpose'] == 'source-Q' and (type(begin['nonce']) is str) and re.fullmatch('[A-Za-z0-9_-]{43}', begin['nonce']) and (begin['expectedStatePolicySha256'] is None) and (begin['sourceDeploymentInput'] == self.input.reference), 'Closed source collector BEGIN/reference required')
        require(begin['sourceContract'] == self.source_contract, 'SAME original source contract required before collector entry')
        for key in ('sourceImagesSha256', 'sourceCutSha256'):
            require(begin[key] == self.context[key], 'Original source collector cut differs')
        require(begin['actualNativeBindingSha256'] == self.context['nativeBindingSha256'], 'Source collector must retain SAME original BIRTH association')
        for key in ('toolProfileSha256', 'schemaProfileSha256', 'layoutProfileSha256'):
            require(begin[key] == self.profile.profile[key], 'Original source collector profile differs')
        projection = exact_dict(begin['projectionContext'], ('version', 'computerId', 'sourceMachineId', 'recipientMachineId', 'operationId'))
        require(type(projection['version']) is int and projection['version'] == 1 and (projection['operationId'] == self.context['operationId']) and (projection['recipientMachineId'] is None), 'Original source projection purpose differs')
        canonical_uuid(projection['computerId'])
        canonical_uuid(projection['sourceMachineId'])
        recheck(self.input.original)
        require(held_bytes(self.input.original, 262144).endswith(b'\n') and self.input.original['sha256'] == self.input.reference['sha256'], 'SAME held original source-runtime input required')
        require(type(self.normal_configuration) is OriginalSourceNormalConfiguration and self.normal_configuration.begin == begin and self.normal_configuration.returned and (type(getattr(self.normal_configuration, 'execution_phase', None)) is OriginalSourceConfigurationExecutionPhase) and self.normal_configuration.execution_phase.loan_ended, 'SAME phase-delivered and positively completed original Q normal child required')
        self.normal_configuration.assert_original()
        self.approved_pg = OriginalApprovedPostgresFiles(self.owner, self.profile, list(self.mounts.values()), self.input.record['postgres'])
        pg, redis = (self.profile.tool['postgres'], self.profile.tool['redis'])
        ensure_original_recovery_logs(self.owner)
        for path, uid, gid in (('/run/gaia-recovery/work/postgres', 0, 0), ('/run/gaia-recovery/work/postgres/socket', pg['uid'], pg['gid']), ('/run/gaia-recovery/work/redis', redis['uid'], redis['gid'])):
            self.owner.mkdir(path, uid, gid)
        self.pg_socket_parent = next((row['directory'] for row in self.owner.directories if row['path'] == '/run/gaia-recovery/work/postgres/socket'))
        self.redis_socket_parent = next((row['directory'] for row in self.owner.directories if row['path'] == '/run/gaia-recovery/work/redis'))
        pg_layout, redis_layout = (self.profile.layout['postgres'], self.profile.layout['redis'])
        self.pg_directory = OriginalEngineDirectory(self.owner, self.engine_mounts[pg_layout['rootOrdinal']], pg_layout['relativeDataDirectory'], '/run/gaia-recovery/work/postgres/data', pg['uid'], pg['gid'])
        self.redis_directory = OriginalEngineDirectory(self.owner, self.engine_mounts[redis_layout['rootOrdinal']], redis_layout['relativeDataDirectory'], '/run/gaia-recovery/work/redis/data', redis['uid'], redis['gid'])
        original_engine_evidence_budget(self.owner, self.profile, self.approved_pg, self.pg_directory, self.redis_directory, self.normal_configuration)
        self.tool_observations = observe_original_clean_tools(self.owner, self.profile)
        self.q_preparation = OriginalQPostgresPreparation(self.owner, self, self.pg_directory)
        self.pg_clean_inputs = fixed_private_postgres_inputs(self.owner, self.profile)
        self.engines = OriginalColdEngines(self.owner, self.profile, self.pg_directory, self.redis_directory, self.approved_pg, *self.pg_clean_inputs, self.pg_socket_parent, self.redis_socket_parent, self.normal_configuration)
        self.evidence = OriginalEngineEvidence(self.owner, self, self.engines, begin)
        self.collector = OriginalCollectorProcess(self.owner, self.profile, self.engines, serial)
        serial.reply({'phase': 'collector-begin', 'nonce': begin['nonce'], 'programSha256': command['programSha256'], 'nativeBindingSha256': self.context['nativeBindingSha256']})
        self.evidence.assert_original()
        self.collector.start(begin)

    def observe_original_source_collection_complete(self, serial):
        require(True and self.collector is not None and (type(serial) is Serial) and (serial is self.collector.serial) and (not getattr(self, 'collection_report_entered', False)), 'Sole SAME original source stream completion report required')
        self.collection_report_entered = True
        while not self.collector.collection_complete.is_set():
            self.owner.live()
            self.collector.collection_complete.wait(0.05)
        require(self.collector.frames.complete and (not self.collector.pending), 'Complete actual five-record stream required')
        self.evidence.assert_original()
        serial.reply({'phase': 'collection-complete', 'nonce': self.collector.nonce, 'wireBytes': self.collector.frames.wire_bytes, 'streamSha256': self.collector.frames.stream_sha256})

    def finish_original_source_collection(self, end):
        self.assert_original()
        require(True and self.engines is not None and (self.collector is not None) and (not getattr(self, 'collection_finished', False)), 'SAME original source collector required for sole consumer END')
        self.evidence.assert_original()
        closure = self.collector.finish(end)
        self.evidence.assert_original()
        self.engines.finish_after_original_consumer(self.collector)
        self.collection_finished = True
        return {'phase': 'consumer-END', 'nonce': self.collector.nonce, 'streamSha256': self.collector.frames.stream_sha256, 'collector': closure, 'postgres': self.engines.postmaster_closure, 'redis': self.engines.redis_closure}

    def close_original_source_observations(self, command):
        """Positive Q observation release after SAME original consumer END.

        The outer H2 owner separately requires original physical-export END and
        later normal Q shutdown. No source mount/VM or permanent R birth is here.
        """
        exact_dict(command, ('phase', 'nonce', 'streamSha256'))
        self.assert_original()
        require(command['phase'] == 'close-observations' and True and getattr(self, 'collection_finished', False) and (not getattr(self, 'close_entered', False)) and self.collector.complete and self.engines.finished and (command['nonce'] == self.collector.nonce) and (command['streamSha256'] == self.collector.frames.stream_sha256), 'SAME positively settled source collection required before release')
        self.close_entered = True
        aliases = [item for item in self.owner.mounts if type(item) is OriginalEngineDirectory]
        for alias in reversed(aliases):
            alias.close()
        selected = [item for item in self.owner.mounts if type(item) is OriginalMount]
        for mount in reversed(selected):
            mount.close()
        require(all((item.unmount_returned for item in aliases + selected)) and all((child.get('settled') is True for child in self.owner.children)) and all((item['closeReturned'] for item in self.owner.sockets if item['returned'])), 'Every SAME original source child/socket/mount must positively settle')
        serial_fd = self.collector.serial.original
        for item in self.owner.files:
            if item is serial_fd or not item['returned'] or item['closeEntered']:
                continue
            self.owner.close(item)
        require(all((item is serial_fd or (item['returned'] and item['closeReturned']) or (not item['returned'] and item.get('noFd', False)) for item in self.owner.files)), 'Actual original Q observation FD close ACK missing')
        self.close_returned = True
        return {'phase': 'observations-closed', 'nonce': self.collector.nonce, 'streamSha256': self.collector.frames.stream_sha256, 'closedChildren': len(self.owner.children), 'closedMounts': len(aliases) + len(selected), 'closedSockets': len(self.owner.sockets), 'closedFiles': sum((item['returned'] and item['closeReturned'] for item in self.owner.files))}
SOURCE_NORMAL_INPUT_LIMITS = {'permission': 65536, 'ancestors': 65536, 'execution': 1048576, 'receiver': 262144}


def source_normal_input_references(value):
    """Closed byte/file membership DATA only; never a native or Host grant."""
    exact_dict(value, tuple(SOURCE_NORMAL_INPUT_LIMITS))
    result = {}
    for role, maximum in SOURCE_NORMAL_INPUT_LIMITS.items():
        row = exact_dict(value[role], ('bytes', 'sha256'))
        require(type(row['bytes']) is int and 0 < row['bytes'] <= maximum, 'Fixed original normal input cap')
        result[role] = {'bytes': row['bytes'], 'sha256': digest(row['sha256'])}
    return result


class OriginalSourceNormalPrivateInputs:
    """Four fixed original source-Q inputs, including actual JS execution bytes; no caller path/role."""
    ROLES = (('permission', 'normal-permission', '/run/gaia-recovery/original-normal-permission-qualification.json'), ('ancestors', 'normal-ancestors', '/run/gaia-recovery/original-normal-ancestor-context.json'), ('execution', 'normal-execution', '/run/gaia-recovery/original-normal-execution-template.json'), ('receiver', 'normal-receiver', '/run/gaia-recovery/original-normal-clean-receiver.json'))

    def __init__(self, binding, references):
        require(type(binding) is OriginalGuestBinding and True and binding.installed_input and (binding.engines is None) and (binding.collector is None), 'SAME original source-Q private input delivery before engines required')
        references = source_normal_input_references(references)
        self.binding, self.owner, self.references = (binding, binding.owner, references)
        self.rows = []
        self.owner.preparations.append(self)
        for ordinal, (role, phase, destination) in enumerate(self.ROLES):
            ref = exact_dict(references[role], ('bytes', 'sha256'))
            require(type(ref['bytes']) is int and 0 < ref['bytes'] <= (1048576 if role == 'execution' else 262144 if role == 'receiver' else 65536), 'Actual original fixed source input byte bound')
            digest(ref['sha256'])
            parent_path = '/run/gaia-recovery/incoming/' + binding.context['operationId'] + '/' + phase
            row = {'ordinal': ordinal, 'role': role, 'phase': phase, 'destination': destination, 'reference': dict(ref), 'parentPath': parent_path, 'parent': None, 'entered': False, 'returned': False, 'source': None, 'original': None}
            self.rows.append(row)
            row['parent'] = self.owner.mkdir(parent_path)

    def reservation(self):
        return {'phase': 'source-normal-inputs', 'references': self.references, 'nativeBindingSha256': self.binding.context['nativeBindingSha256'], 'parents': [{'ordinal': row['ordinal'], 'phase': row['phase'], 'path': row['parentPath']} for row in self.rows]}

    def install(self, command):
        exact_dict(command, ('phase', 'ordinal', 'reference', 'file'))
        require(command['phase'] == 'install-source-normal-input' and type(command['ordinal']) is int and (0 <= command['ordinal'] < 4), 'Fixed original source normal input role required')
        row = self.rows[command['ordinal']]
        require(not row['entered'] and command['reference'] == row['reference'] and all((prior['returned'] for prior in self.rows[:row['ordinal']])), 'Original private role order/once-only delivery required')
        row['entered'] = True
        copied = exact_dict(command['file'], ('ordinal', 'path', 'bytes', 'sha256'))
        path = row['parentPath'] + '/file-00000.bin'
        require(type(copied['ordinal']) is int and copied['ordinal'] == 0 and (copied['path'] == path) and (copied['bytes'] == row['reference']['bytes']) and (copied['sha256'] == row['reference']['sha256']), 'Actual fixed copied private input differs')
        parent = row['parent']['directory']
        actual_parent = os.fstat(parent['fd'])
        require(identity(actual_parent)[:6] == identity(parent['stat'])[:6] and identity(os.lstat(row['parentPath'])) == identity(actual_parent), 'SAME exclusive incoming private parent required')
        row['source'] = self.owner.open(path, os.O_RDONLY)
        info = row['source']['stat']
        require(stat.S_ISREG(info.st_mode) and info.st_uid == info.st_gid == 0 and (info.st_nlink == 1) and (info.st_mode & 63 == 0) and (info.st_size == row['reference']['bytes']), 'Actual protected original copied private input metadata differs')
        raw = held_bytes(row['source'], 1048576 if row['role'] == 'execution' else 262144 if row['role'] == 'receiver' else 65536)
        require(hashlib.sha256(raw).hexdigest() == row['reference']['sha256'] and identity(os.fstat(row['source']['fd'])) == identity(info) and (identity(os.lstat(path)) == identity(info)), 'Actual copied private input hash/EOF/native identity differs')
        if row['role'] == 'receiver':
            receiver = object_exact(raw, ('purpose', 'runtime', 'sha256'))
            require(True, 'Actual source-Q selected receiver required')
            digest(receiver['sha256'])
            require(hashlib.sha256(canonical({'version': 1, 'profile': 'gaia-cold-normal-configuration-clean-receiver-v1', 'purpose': 'source-Q', 'runtime': receiver['runtime']})).hexdigest() == receiver['sha256'], 'Actual selected receiver canonical runtime/purpose digest differs')
        else:
            require(raw.endswith(b'\n') and (not raw.endswith(b'\n\n')), 'Original typed private JSON+ONE LF required')
        row['original'] = write_original_file(self.owner, row['destination'], raw, 256)
        require(row['original']['sha256'] == row['reference']['sha256'], 'Actual protected private input readback differs')
        row['returned'] = True
        self.binding.assert_original()
        return {'phase': 'source-normal-input-delivered', 'ordinal': row['ordinal'], 'reference': row['reference'], 'nativeBindingSha256': self.binding.context['nativeBindingSha256'], 'writerCloseReturned': True}

    def assert_original(self):
        require(all((row['returned'] for row in self.rows)), 'All four actual original private inputs required')
        self.binding.assert_original()
        for row in self.rows:
            recheck(row['source'])
            recheck(row['original'])
            require(hashlib.sha256(held_bytes(row['original'], 1048576 if row['role'] == 'execution' else 262144 if row['role'] == 'receiver' else 65536)).hexdigest() == row['reference']['sha256'], 'Original qualification/ancestor bytes changed')
RECIPIENT_NORMAL_INPUT_LIMITS = {'permission': 65536, 'ancestors': 65536, 'receiver': 262144, 'configuration': 393217, 'service': 1048576, 'execution': 1048576}


class OriginalSourceRuntimeInput:
    """One fixed delivered source-reference file; never target normal env.

    The original A file is independently authenticated outside this process.
    This receiver checks its actual post-birth wrapper/FD transport. It cannot
    manufacture source approval from a guest hash or a parsed JSON object.
    """

    def __init__(self, owner, context, reference):
        exact_dict(context, ('purpose', 'operationId', 'sourceCutSha256', 'sourceImagesSha256', 'nativeBindingSha256'))
        require(context['purpose'] in ('source-Q',), 'Fixed source-reference role')
        canonical_uuid(context['operationId'])
        for name in ('sourceCutSha256', 'sourceImagesSha256', 'nativeBindingSha256'):
            digest(context[name])
        exact_dict(reference, ('profile', 'sha256', 'bytes'))
        require(reference['profile'] == 'gaia-original-source-runtime-wrapper-v1' and type(reference['bytes']) is int and (0 < reference['bytes'] <= 262144), 'Fixed bounded original-input reference required')
        digest(reference['sha256'])
        self.owner, self.context, self.reference = (owner, dict(context), dict(reference))
        self.entered = self.returned = False
        self.incoming = self.original = self.source = None
        self.wrapper = self.record = None
        self.parent_path = '/run/gaia-recovery/incoming/' + context['operationId'] + '/source-runtime'
        self.parent = owner.mkdir(self.parent_path)

    def reservation(self):
        return {'phase': 'source-runtime', 'path': self.parent_path, 'nativeBindingSha256': self.context['nativeBindingSha256'], 'sourceDeploymentInput': dict(self.reference)}

    def install(self, command):
        require(not self.entered, 'Original source-reference delivery is once only')
        self.entered = True
        exact_dict(command, ('phase', 'sourceDeploymentInput', 'file'))
        require(command['phase'] == 'install-original-input' and command['sourceDeploymentInput'] == self.reference, 'SAME original input delivery required')
        row = command['file']
        exact_dict(row, ('ordinal', 'path', 'bytes', 'sha256'))
        path = self.parent_path + '/file-00000.bin'
        require(type(row['ordinal']) is int and row['ordinal'] == 0 and (row['path'] == path) and (row['bytes'] == self.reference['bytes']) and (row['sha256'] == self.reference['sha256']), 'Fixed original copied file identity differs')
        directory = self.parent['directory']
        current = os.fstat(directory['fd'])
        require(identity(current)[:6] == identity(directory['stat'])[:6] and identity(os.lstat(self.parent_path)) == identity(current), 'Original incoming parent changed')
        self.source = self.owner.open(path, os.O_RDONLY)
        info = self.source['stat']
        require(stat.S_ISREG(info.st_mode) and info.st_uid == info.st_gid == 0 and (info.st_nlink == 1) and (info.st_mode & 63 == 0) and (info.st_size == self.reference['bytes']), 'Actual protected root copied file differs')
        raw = held_bytes(self.source, 262144)
        require(len(raw) == info.st_size and (not os.pread(self.source['fd'], 1, info.st_size)) and (hashlib.sha256(raw).hexdigest() == self.reference['sha256']) and (identity(os.fstat(self.source['fd'])) == identity(info)) and (identity(os.lstat(path)) == identity(info)), 'Original copied input bytes/EOF/identity differ')
        self.wrapper, self.record = self.decode(raw)
        self.original = write_original_file(self.owner, '/run/gaia-recovery/original-backend-deployment-input.json', raw, 256)
        require(self.original['sha256'] == self.reference['sha256'], 'Original root wrapper readback differs')
        self.returned = True
        return {'phase': 'original-input-delivered', 'sourceDeploymentInput': dict(self.reference), 'nativeBindingSha256': self.context['nativeBindingSha256'], 'writerCloseReturned': True}

    def decode(self, raw):
        require(type(raw) is bytes and raw.endswith(b'\n') and (not raw.endswith(b'\n\n')) and (0 < len(raw) <= 262144), 'Exact source wrapper JSON+ONE LF required')

        def pairs(items):
            result = {}
            for key, value in items:
                require(key not in result, 'Duplicate source-reference JSON field')
                result[key] = value
            return result
        value = json.loads(raw[:-1].decode('utf-8', 'strict'), object_pairs_hook=pairs, parse_constant=lambda _: require(False, 'Nonfinite original-input JSON'))
        keys = ('version', 'profile', 'purpose', 'operationId', 'sourceCutSha256', 'sourceImagesSha256', 'actualNativeBirthBindingSha256', 'originalInputReference', 'originalInputSha256', 'originalInputBytes', 'privateOriginalInput')
        exact_dict(value, keys)
        require(tuple(value) == keys and type(value['version']) is int and (value['version'] == 1) and (value['profile'] == 'gaia-original-source-runtime-wrapper-v1') and (value['purpose'] == self.context['purpose']) and (value['operationId'] == self.context['operationId']) and (value['sourceCutSha256'] == self.context['sourceCutSha256']) and (value['sourceImagesSha256'] == self.context['sourceImagesSha256']) and (value['actualNativeBirthBindingSha256'] == self.context['nativeBindingSha256']), 'Original source reference must join SAME current native birth/cut')
        require(json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8') + b'\n' == raw, 'Exact original wrapper serialization required')
        require(type(value['privateOriginalInput']) is str, 'Exact original raw Base64 required')
        original = base64.b64decode(value['privateOriginalInput'], validate=True)
        require(base64.b64encode(original).decode('ascii') == value['privateOriginalInput'] and type(value['originalInputBytes']) is int and (value['originalInputBytes'] == len(original)) and original.endswith(b'\n') and (not original.endswith(b'\n\n')) and (hashlib.sha256(original).hexdigest() == digest(value['originalInputSha256'])), 'Actual original A file length/hash/encoding differs')
        reference = value['originalInputReference']
        require(type(reference) is dict and reference.get('bytes') == len(original) and (type(reference.get('reference')) is dict) and (reference['reference'].get('sha256') == value['originalInputSha256']), 'Original enrolled physical file reference differs')
        record = json.loads(original[:-1].decode('utf-8', 'strict'), object_pairs_hook=pairs, parse_constant=lambda _: require(False, 'Nonfinite original source record'))
        require(type(record) is dict and type(record.get('version')) is int and (record['version'] == 1 and record.get('profile') == 'gaia-original-source-runtime-input-v1' or (record['version'] == 2 and record.get('profile') == 'gaia-original-source-runtime-input-v2')), 'Original independently qualified source input profile required')
        if record['version'] == 2:
            exact_dict(record, ('version', 'profile', 'deploymentId', 'sourceVmId', 'sourceDatabaseProfile', 'backend', 'postgres'))
            backend = record['backend']
            exact_dict(backend, ('service', 'record', 'filesystemNamespace', 'permissionQualifier', 'ancestorContext', 'executionContext'))
            context = backend['executionContext']
            exact_dict(context, ('version', 'profile', 'backendRecordSha256', 'unit', 'bootId', 'invocationId', 'controlGroup', 'systemdExecTask', 'nodeTask', 'stdout', 'stderr', 'journal'))
            service = backend['service']
            require(context['version'] == 1 and context['profile'] == 'gaia-qualified-original-backend-environment-context-v1' and (context['unit'] == service['serviceId']) and (context['bootId'] == service['processBootId']) and (context['invocationId'] == service['invocationId']), 'Original runtime V2 context/service DATA differs')
            digest(context['backendRecordSha256'])
            for task in (context['systemdExecTask'], context['nodeTask']):
                exact_dict(task, ('pid', 'startTimeTicks'))
                require(type(task['pid']) is int and task['pid'] == service['processId'] == backend['record']['process']['pid'] and (task['startTimeTicks'] == service['processStartTicks']), 'Original runtime V2 direct task DATA differs')
        return (value, record)


class OriginalEngineDirectory:
    """A new fixed alias of the SAME selected engine directory, never a clone.

    Q selects its separately recovered engine leg. R selects its actual
    persistent recipient directory. Every bind/remount has one original owner;
    no source chown, recursive copy or substitute directory is performed here.
    """

    def __init__(self, owner, mount, relative, target, uid, gid):
        mount.assert_original()
        relative_path(relative)
        require(target in ('/run/gaia-recovery/work/postgres/data', '/run/gaia-recovery/work/redis/data'), 'Fixed engine alias required')
        self.owner, self.mount, self.target = (owner, mount, target)
        self.sync_barrier = {'entered': False, 'returned': False, 'result': None, 'errno': None, 'complete': False}
        self.entered = self.returned = self.unmount_entered = self.unmount_returned = False
        owner.mounts.append(self)
        source = mount.target + '/' + relative
        current = mount.target
        for part in relative.split('/'):
            current += '/' + part
            info = os.lstat(current)
            require(stat.S_ISDIR(info.st_mode) and info.st_dev == mount.mounted_device, 'Canonical engine path on SAME original mount required')
        self.source = owner.open(source, os.O_RDONLY | os.O_DIRECTORY)
        before = self.source['stat']
        require(before.st_uid == uid and before.st_gid == gid and (not before.st_mode & 7), 'Qualified original engine owner/private directory required')
        self.directory = owner.mkdir(target)
        self.libc = ctypes.CDLL(None, use_errno=True)
        self.libc.mount.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_ulong, ctypes.c_char_p]
        self.libc.mount.restype = ctypes.c_int
        self.libc.umount2.argtypes = [ctypes.c_char_p, ctypes.c_int]
        self.libc.umount2.restype = ctypes.c_int
        self.entered = True
        result = self.libc.mount((PROC_SELF_FD + str(self.source['fd'])).encode(), target.encode(), None, 4096, None)
        self.returned = True
        if result != 0:
            owner.hold(OSError(ctypes.get_errno(), 'Original engine bind refused'))
        self.actual = owner.open(target, os.O_RDONLY | os.O_DIRECTORY)
        self.assert_original()

    def assert_original(self):
        self.owner.live()
        self.mount.assert_original()
        require(self.returned and (not self.unmount_entered), 'Live original engine bind required')
        source = os.fstat(self.source['fd'])
        target = os.fstat(self.actual['fd'])
        path = os.stat(self.target, follow_symlinks=False)
        require((source.st_dev, source.st_ino) == (target.st_dev, target.st_ino) == (path.st_dev, path.st_ino), 'Original persistent engine association changed')

    def close(self):
        self.assert_original()
        require(all((child.get('settled') is True for child in self.owner.children)), 'Every original child/pipes must settle before engine unmount')
        self.owner.close(self.actual)
        self.owner.close(self.source)
        self.unmount_entered = True
        result = self.libc.umount2(self.target.encode(), 0)
        self.unmount_returned = True
        if result != 0:
            self.owner.hold(OSError(ctypes.get_errno(), 'Original engine unmount refused'))
        before = self.directory['directory']['stat']
        after = os.lstat(self.target)
        require((before.st_dev, before.st_ino) == (after.st_dev, after.st_ino), 'Original engine alias parent changed')

    def sync_original_engine_filesystem(self):
        require(type(self) is OriginalEngineDirectory and type(self.mount) is OriginalMount and (self.mount.owner is self.owner) and (self.mount in self.owner.mounts) and (self.mount.working and self.mount.association['leg'] == 'engine-working'), 'Only actual task-owned engine copy or SAME persistent R filesystem may sync')
        require(not self.sync_barrier['entered'], 'Original pre-engine syncfs is one-use; no retry or observation-copy result')
        self.assert_original()
        require(self.actual in self.owner.files and self.source in self.owner.files and self.actual['returned'] and self.source['returned'] and (not self.actual['closeEntered']) and (not self.source['closeEntered']), 'SAME retained actual engine source and alias descriptors required')
        before = os.fstat(self.actual['fd'])
        require(stat.S_ISDIR(before.st_mode) and before.st_dev == self.mount.mounted_device and (identity(before)[:2] == identity(os.fstat(self.source['fd']))[:2]), 'Original retained engine FD is not the selected mounted filesystem')
        self.sync_barrier['entered'] = True
        try:
            ctypes.set_errno(0)
            result = self.mount.libc.syncfs(self.actual['fd'])
            actual_errno = ctypes.get_errno()
            self.sync_barrier.update(returned=True, result=result, errno=actual_errno)
            if result != 0:
                raise OSError(actual_errno, 'Original task-owned pre-engine syncfs refused')
            self.assert_original()
            after = os.fstat(self.actual['fd'])
            require(identity(after) == identity(before) and after.st_dev == self.mount.mounted_device, 'Original engine FD/mount changed across syncfs')
            self.owner.live()
            self.sync_barrier['complete'] = True
        except BaseException as error:
            self.sync_barrier.setdefault('first', error)
            self.owner.hold(self.sync_barrier['first'])


def original_mount_namespace(owner, host=False):
    path = '/proc/1/ns/mnt' if host else '/proc/self/ns/mnt'
    item = {'path': path, 'entered': True, 'returned': False, 'fd': None, 'closeEntered': False, 'closeReturned': False, 'noFd': False, 'kernelNamespace': True}
    owner.files.append(item)
    try:
        item['fd'] = os.open(path, os.O_RDONLY | os.O_CLOEXEC)
        item['returned'] = True
        item['stat'] = os.fstat(item['fd'])
        require(os.readlink(path) == 'mnt:[' + str(item['stat'].st_ino) + ']', 'Actual original kernel mount namespace differs')
        return item
    except BaseException as error:
        owner.hold(error)


def enter_original_host_namespace(owner):
    require(not owner.mounts and (not owner.children) and (not owner.namespaces), 'Enter original host namespace before mounts or accepted children')
    current, host = (original_mount_namespace(owner), original_mount_namespace(owner, True))
    state = {'original': current, 'host': host, 'entered': False, 'returned': False}
    owner.namespaces.append(state)
    if (current['stat'].st_dev, current['stat'].st_ino) != (host['stat'].st_dev, host['stat'].st_ino):
        libc = ctypes.CDLL(None, use_errno=True)
        libc.setns.argtypes = [ctypes.c_int, ctypes.c_int]
        libc.setns.restype = ctypes.c_int
        state['entered'] = True
        result = libc.setns(host['fd'], 131072)
        state['returned'] = True
        if result != 0:
            owner.hold(OSError(ctypes.get_errno(), 'Original PID1 mount namespace refused'))
    actual = os.stat('/proc/self/ns/mnt')
    require((actual.st_dev, actual.st_ino) == (host['stat'].st_dev, host['stat'].st_ino), 'SAME actual PID1 host namespace required')
    return host


def original_directory_names(owner, original):
    """Read a complete Linux-x64 directory through its SAME original FD.

    getdents64 owns no hidden DIR*/duplicate descriptor and returns a positive
    zero-length EOF. No readdir wrapper/finalizer can dispose an unknown cursor.
    """
    require(platform.machine() == 'x86_64' and original in owner.files and original['returned'] and stat.S_ISDIR(original['stat'].st_mode), 'Original Linux-x64 directory FD required')
    libc = ctypes.CDLL(None, use_errno=True)
    libc.syscall.restype = ctypes.c_long
    require(os.lseek(original['fd'], 0, os.SEEK_SET) == 0, 'Original directory cursor reset refused')
    buffer = ctypes.create_string_buffer(65536)
    names = set()
    while True:
        owner.live()
        count = libc.syscall(ctypes.c_long(217), ctypes.c_int(original['fd']), ctypes.byref(buffer), ctypes.c_uint(65536))
        if count < 0:
            owner.hold(OSError(ctypes.get_errno(), 'Original directory read refused'))
        if count == 0:
            return
        require(count <= 65536, 'Original directory native bound')
        raw, offset = (buffer.raw[:count], 0)
        while offset < count:
            require(offset + 20 <= count, 'Truncated native directory record')
            inode, _, length, kind = struct.unpack_from('=QqHB', raw, offset)
            require(length >= 24 and length % 8 == 0 and (offset + length <= count), 'Native directory record bound')
            name_raw = raw[offset + 19:offset + length]
            end = name_raw.find(b'\x00')
            require(end >= 0, 'Native directory name lacks terminator')
            name = name_raw[:end].decode('utf-8', 'strict')
            if name not in ('.', '..'):
                relative_path(name)
                require('/' not in name and name not in names and (len(names) < 100000), 'Unique bounded native directory name required')
                names.add(name)
                yield (name, inode, kind)
            offset += length
        require(offset == count, 'Native directory trailing bytes')


def observe_original_clean_tools(owner, profile):
    require(profile.owner is owner, 'Same original clean-image profile required')
    results = {}
    for role, original in (('node-version', profile.node), ('pg-version', profile.postgres), ('redis-version', profile.redis)):
        profile.assert_original()
        child = OriginalEngineChild(owner, role, original, [original['path'], '--version'], 0, 0)
        child.write_input(b'', final=True)
        closure = child.wait_natural()
        raw = held_bytes(child.logs['stdout']['reader'], 16384)
        require(child.logs['stderr']['bytes'] == 0, 'Original version command stderr refused')
        text = raw.decode('utf-8', 'strict')
        if role == 'node-version':
            require(text == 'v24.22.1\n', 'Actual original Node version differs')
            value = '24.22.1'
        elif role == 'pg-version':
            prefix = 'postgres (PostgreSQL) '
            require(text.startswith(prefix) and text.endswith('\n') and (text.count('\n') == 1), 'Original PostgreSQL version banner differs')
            value = text[len(prefix):-1]
            require(value == profile.tool['postgres']['version'], 'Parsed actual PostgreSQL version differs from approved full build')
        else:
            matched = re.fullmatch('Redis server v=([^\\s]+) sha=[0-9a-f]+:[01] malloc=[^\\s]+ bits=64 build=[0-9a-f]+\\n', text)
            require(matched is not None, 'Original Redis version banner differs')
            value = matched.group(1)
            require(value == profile.tool['redis']['version'], 'Actual Redis version differs from approved build')
        results[role] = {'version': value, 'binarySha256': original['sha256'], 'closure': closure}
        profile.assert_original()
    return results


def original_pg_argv(owner, profile, directory, config, hba, ident, socket_directory, single):
    require(profile.owner is owner and directory.owner is owner and (type(single) is bool), 'Same original PG profile/directory required')
    directory.assert_original()
    profile.assert_original()
    for original in (config, hba, ident, socket_directory):
        require(original in owner.files and original['returned'] and (not original['closeEntered']), 'Actual original PG clean input FD required')
    for original in (config, hba, ident):
        actual = os.fstat(original['fd'])
        require(stat.S_ISREG(actual.st_mode) and actual.st_uid == 0 and (actual.st_nlink == 1) and (not actual.st_mode & 146), 'Original read-only root-owned clean PG input required')
        recheck(original)
    data_path = PROC_SELF_FD + str(directory.actual['fd'])
    socket_path = PROC_SELF_FD + str(socket_directory['fd'])
    settings = (('data_directory', data_path), ('config_file', PROC_SELF_FD + str(config['fd'])), ('hba_file', PROC_SELF_FD + str(hba['fd'])), ('ident_file', PROC_SELF_FD + str(ident['fd'])), ('external_pid_file', ''), ('listen_addresses', ''), ('port', '5432'), ('unix_socket_directories', socket_path), ('unix_socket_permissions', '0700'), ('unix_socket_group', ''), ('ssl', 'off'), ('ssl_passphrase_command', ''), ('shared_preload_libraries', ''), ('session_preload_libraries', ''), ('local_preload_libraries', ''), ('dynamic_library_path', ''), ('archive_mode', 'off'), ('archive_library', ''), ('archive_command', ''), ('archive_cleanup_command', ''), ('restore_command', ''), ('recovery_end_command', ''), ('primary_conninfo', ''), ('primary_slot_name', ''), ('logging_collector', 'off'), ('log_destination', 'stderr'), ('log_line_prefix', ''), ('autovacuum', 'off'), ('max_worker_processes', '0'), ('max_logical_replication_workers', '0'), ('max_parallel_workers', '0'), ('max_parallel_maintenance_workers', '0'), ('restart_after_crash', 'off'), ('jit', 'off'), ('fsync', 'on'), ('full_page_writes', 'on'), ('synchronous_commit', 'on'), ('synchronous_standby_names', ''), ('track_commit_timestamp', 'on'))
    major = profile.tool['postgres']['major']
    require(type(major) is int and major in (16, 17, 18), 'Supported original PostgreSQL major required')
    if major in (17, 18):
        settings += (('summarize_wal', 'off'),)
    argv = [profile.postgres['path']]
    if single:
        argv.append('--single')
    argv += ['-D', data_path]
    for key, value in settings:
        argv += ['-c', key + '=' + value]
    if single:
        argv.append(profile.tool['postgres']['database'])
    return argv


def fixed_private_postgres_inputs(owner, profile):
    """NEW clean-root files only; never rewrite captured PGDATA configuration.

    The map permits this actual root collector to request exactly the existing
    independently qualified login role. No role/database creation, trust HBA,
    public TCP listener or source authentication file is used.
    """
    profile.assert_original()
    role = profile.tool['postgres']['loginRole']
    require(type(role) is str and 1 <= len(role.encode('utf-8')) <= 63 and (not any((ord(char) < 32 or ord(char) == 127 for char in role))), 'Qualified original existing PostgreSQL login role required')
    escaped = ''.join(('\\' + char if char in '\\.^$|?*+(){}[]' else char for char in role))
    target = '"/^' + escaped.replace('"', '""') + '$"'
    raw_hba = b'local all all peer map=gaia_cold_original\n'
    raw_ident = ('gaia_cold_original root ' + target + '\n').encode('utf-8')
    config = write_original_file(owner, '/run/gaia-recovery/work/postgres/postgresql.conf', b'# Fixed clean recovery server; source configuration preserved separately.\n', 292)
    hba = write_original_file(owner, '/run/gaia-recovery/work/postgres/pg_hba.conf', raw_hba, 292)
    ident = write_original_file(owner, '/run/gaia-recovery/work/postgres/pg_ident.conf', raw_ident, 292)
    return (config, hba, ident)


def original_configuration_path(value):
    require(type(value) is str and 0 < len(value.encode('utf-8')) <= 4096 and (not value.startswith('/')) and ('\\' not in value) and all((part not in ('', '.', '..') for part in value.split('/'))) and (not any((ord(c) < 32 or ord(c) == 127 for c in value))), 'Canonical selected-root original PostgreSQL path required')
    return value


class OriginalApprovedPostgresFiles:
    """Compare actual originals to the externally qualified complete closure.

    This owner does not parse PostgreSQL include syntax or grant approval. Its
    expectation comes only from the original protected source-runtime input
    after the fixed dispatcher has checked the same cut/native-bound wrapper.
    Exact original bytes bind the independently qualified edge inventory.
    """

    def __init__(self, owner, profile, mounts, expected):
        self.owner, self.profile = (owner, profile)
        self.rows = []
        self.directories = []
        exact_dict(expected, ('profile', 'toolProfileSha256', 'schemaProfileSha256', 'qualification', 'files', 'directories', 'includes'))
        require(expected['profile'] == 'independently-approved-original-postgres-configuration-v1' and expected['toolProfileSha256'] == profile.profile['toolProfileSha256'] and (expected['schemaProfileSha256'] == profile.profile['schemaProfileSha256']), 'Original independently approved PostgreSQL profile differs')
        qualification = exact_dict(expected['qualification'], ('profile', 'postgresBuildSha256', 'parserProfileSha256', 'configurationSha256', 'maxIdentifierLength', 'input'))
        require(qualification['profile'] == 'gaia-qualified-original-postgres-configuration-v1' and qualification['postgresBuildSha256'] == profile.postgres['sha256'] and (qualification['maxIdentifierLength'] == 63), 'Original independent qualification must bind SAME actual PostgreSQL binary/build')
        digest(qualification['parserProfileSha256'])
        digest(qualification['configurationSha256'])
        rows = expected['files']
        require(type(rows) is list and 4 <= len(rows) <= 4096 and (type(expected['directories']) is list) and (len(expected['directories']) <= 4096), 'Complete bounded original PG configuration closure required')
        actual_open = sum((1 for item in owner.files if item['returned'] and (not item['closeReturned'])))
        require(actual_open + 2 * len(rows) + 2 * len(expected['directories']) + 64 <= resource.getrlimit(resource.RLIMIT_NOFILE)[0], 'Actual remaining descriptor budget must cover complete original configuration closure')
        self.mounts = {}
        for mount in mounts:
            require(mount.owner is owner and (not mount.working), 'Actual original observation mounts required')
            mount.assert_original()
            ordinal = mount.root['ordinal']
            require(ordinal not in self.mounts, 'Distinct original configuration roots required')
            self.mounts[ordinal] = mount
        keys, roles, prior = (set(), {}, None)
        for value in rows:
            row = exact_dict(value, ('rootOrdinal', 'relativePath', 'role', 'present', 'filesystemUuid', 'inode', 'mtimeNs', 'ctimeNs', 'uid', 'gid', 'mode', 'nlink', 'bytes', 'sha256'))
            ordinal, path = (row['rootOrdinal'], original_configuration_path(row['relativePath']))
            require(type(ordinal) is int and ordinal in self.mounts and (type(row['present']) is bool) and (row['role'] in ('postgresql-main', 'postgresql-auto', 'postgresql-hba', 'postgresql-ident', 'postgresql-include')), 'Closed original PG configuration membership required')
            key, order = ((ordinal, path), (ordinal, path.encode('utf-8')))
            require(key not in keys and (prior is None or prior < order), 'Bytewise ordered distinct complete PG configuration required')
            keys.add(key)
            prior = order
            if row['role'] != 'postgresql-include':
                require(row['role'] not in roles, 'Exactly four original PG configuration roles required')
                roles[row['role']] = key
            held = {'expected': row, 'file': None, 'parent': None, 'absent': False}
            self.rows.append(held)
            mount = self.mounts[ordinal]
            current = mount.target
            for part in path.split('/')[:-1]:
                owner.live()
                current += '/' + part
                actual = os.lstat(current)
                require(stat.S_ISDIR(actual.st_mode) and actual.st_dev == mount.mounted_device, 'Canonical original PG configuration parents required')
            held['parent'] = owner.open(current, os.O_RDONLY | os.O_DIRECTORY)
            held['path'] = current + '/' + path.rsplit('/', 1)[-1]
            if row['present']:
                canonical_uuid(row['filesystemUuid'])
                require(row['filesystemUuid'] == mount.root['filesystemUuid'], 'Original PG configuration filesystem UUID differs')
                for field in ('inode', 'mtimeNs', 'ctimeNs'):
                    require(type(row[field]) is str and re.fullmatch('(?:0|[1-9][0-9]*)', row[field]) and (len(row[field]) <= 20), 'Canonical original native integer required')
                for field in ('uid', 'gid', 'mode', 'nlink', 'bytes'):
                    require(type(row[field]) is int and 0 <= row[field] <= 9007199254740991, 'Safe original configuration metadata required')
                require(row['nlink'] >= 1 and row['mode'] <= 4095 and (row['bytes'] <= 1099511627776), 'Original regular configuration link count required')
                digest(row['sha256'])
                held['file'] = owner.open(held['path'], os.O_RDONLY)
                self._assert_present(held)
            else:
                require(row['bytes'] == 0 and all((row[field] is None for field in ('filesystemUuid', 'inode', 'mtimeNs', 'ctimeNs', 'uid', 'gid', 'mode', 'nlink', 'sha256'))), 'Known absence cannot contain invented native/content facts')
                self._assert_absent(held)
        pg = profile.layout['postgres']
        require(set(roles) == {'postgresql-main', 'postgresql-auto', 'postgresql-hba', 'postgresql-ident'}, 'Exactly four original resolved PostgreSQL configuration roles required')
        require(roles['postgresql-auto'] == (pg['rootOrdinal'], pg['relativeDataDirectory'] + '/postgresql.auto.conf'), 'Original PGDATA auto-configuration association differs')
        directory_keys = set()
        require(type(expected['directories']) is list and len(expected['directories']) <= 4096, 'Complete bounded qualified PG include-directory inventory required')
        prior = None
        for row in expected['directories']:
            exact_dict(row, ('rootOrdinal', 'relativePath', 'present', 'filesystemUuid', 'inode', 'mtimeNs', 'ctimeNs', 'uid', 'gid', 'mode', 'nlink', 'entries', 'selectedFiles'))
            ordinal, path = (row['rootOrdinal'], original_configuration_path(row['relativePath']))
            key, order = ((ordinal, path), (ordinal, path.encode('utf-8')))
            require(type(ordinal) is int and ordinal in self.mounts and (type(row['present']) is bool) and (key not in directory_keys) and (key not in keys) and (prior is None or prior < order), 'Ordered distinct original include-directory membership required')
            directory_keys.add(key)
            prior = order
            mount, current = (self.mounts[ordinal], self.mounts[ordinal].target)
            for part in path.split('/')[:-1]:
                owner.live()
                current += '/' + part
                observed = os.lstat(current)
                require(stat.S_ISDIR(observed.st_mode) and observed.st_dev == mount.mounted_device, 'Canonical original include-directory parents required')
            held = {'expected': row, 'parent': owner.open(current, os.O_RDONLY | os.O_DIRECTORY), 'path': current + '/' + path.rsplit('/', 1)[-1], 'directory': None, 'absent': False}
            self.directories.append(held)
            require(type(row['entries']) is list and len(row['entries']) <= 100000 and (type(row['selectedFiles']) is list) and (len(row['selectedFiles']) <= 1024), 'Complete bounded original directory contents required')
            entry_kinds, previous_name = ({}, None)
            for entry in row['entries']:
                exact_dict(entry, ('name', 'kind'))
                name = relative_path(entry['name'])
                require('/' not in name and len(name.encode('utf-8')) <= 255 and (entry['kind'] in ('regular', 'directory', 'symlink', 'special')) and (name not in entry_kinds) and (previous_name is None or previous_name < name.encode('utf-8')), 'Exact bytewise original directory entry required')
                entry_kinds[name], previous_name = (entry['kind'], name.encode('utf-8'))
            selected_order = []
            for name in row['selectedFiles']:
                relative_path(name)
                require('/' not in name and entry_kinds.get(name) == 'regular' and ((ordinal, path + '/' + name) in keys), 'Every qualified include child must join an actual regular file row')
                selected = next((value for value in rows if (value['rootOrdinal'], value['relativePath']) == (ordinal, path + '/' + name)))
                require(selected['role'] == 'postgresql-include' and selected['present'], 'Qualified include-directory selected child must be a present include file')
                selected_order.append(name.encode('utf-8'))
            require(len(selected_order) == len(set(selected_order)), 'Unique exact qualified include child order required')
            if row['present']:
                canonical_uuid(row['filesystemUuid'])
                require(row['filesystemUuid'] == mount.root['filesystemUuid'], 'Original include-directory filesystem differs')
                for field in ('inode', 'mtimeNs', 'ctimeNs'):
                    require(type(row[field]) is str and re.fullmatch('(?:0|[1-9][0-9]*)', row[field]) and (len(row[field]) <= 20), 'Canonical original directory integer required')
                for field in ('uid', 'gid', 'mode', 'nlink'):
                    require(type(row[field]) is int and 0 <= row[field] <= 9007199254740991, 'Safe original include-directory metadata required')
                require(row['nlink'] >= 1 and row['mode'] <= 4095, 'Original directory mode/link metadata required')
                held['directory'] = owner.open(held['path'], os.O_RDONLY | os.O_DIRECTORY)
                self._assert_directory(held)
            else:
                require(not row['entries'] and (not row['selectedFiles']) and all((row[field] is None for field in ('filesystemUuid', 'inode', 'mtimeNs', 'ctimeNs', 'uid', 'gid', 'mode', 'nlink'))), 'Absent include directory cannot contain invented metadata/membership')
                self._assert_absent(held)
        edges, reached = (expected['includes'], set(roles.values()))
        require(type(edges) is list and len(edges) <= 4096, 'Complete bounded qualified include graph required')
        edge_keys = set()
        for edge in edges:
            exact_dict(edge, ('fromRootOrdinal', 'fromRelativePath', 'kind', 'targetRootOrdinal', 'targetRelativePath', 'ordinal', 'present'))
            source = (edge['fromRootOrdinal'], original_configuration_path(edge['fromRelativePath']))
            target = (edge['targetRootOrdinal'], original_configuration_path(edge['targetRelativePath']))
            require(type(edge['fromRootOrdinal']) is int and type(edge['targetRootOrdinal']) is int and (source in keys) and (edge['kind'] in ('include', 'include_if_exists', 'include_dir')) and (target in (directory_keys if edge['kind'] == 'include_dir' else keys)) and (type(edge['ordinal']) is int) and (0 <= edge['ordinal'] <= 9007199254740991) and (type(edge['present']) is bool), 'Exact independently qualified original include edge required')
            edge_key = (source, edge['ordinal'])
            require(edge_key not in edge_keys, 'Duplicate original include edge')
            edge_keys.add(edge_key)
            source_row = next((row for row in rows if (row['rootOrdinal'], row['relativePath']) == source))
            require(source_row['present'] and (edge['kind'] != 'include' or edge['present']), 'Qualified include owner/required file is absent')
            require(source != roles['postgresql-auto'], 'Original auto-configuration includes require a separately qualified namespace profile')
            targets = expected['directories'] if edge['kind'] == 'include_dir' else rows
            require(next((row['present'] for row in targets if (row['rootOrdinal'], row['relativePath']) == target)) == edge['present'], 'Qualified include/absence membership differs')
        reached_directories, changed = (set(), True)
        while changed:
            changed = False
            for edge in edges:
                source = (edge['fromRootOrdinal'], edge['fromRelativePath'])
                target = (edge['targetRootOrdinal'], edge['targetRelativePath'])
                if source not in reached:
                    continue
                if edge['kind'] == 'include_dir':
                    if target not in reached_directories:
                        reached_directories.add(target)
                        changed = True
                    directory = next((row for row in expected['directories'] if (row['rootOrdinal'], row['relativePath']) == target))
                    for name in directory['selectedFiles']:
                        child = (target[0], target[1] + '/' + name)
                        if child not in reached:
                            reached.add(child)
                            changed = True
                elif target not in reached:
                    reached.add(target)
                    changed = True
        require(reached == keys and reached_directories == directory_keys, 'Orphan/unreachable original PG configuration file/directory')
        self.assert_original()

    def _assert_absent(self, held):
        self._assert_parent(held)
        try:
            os.lstat(held['path'])
        except FileNotFoundError as error:
            require(type(error) is FileNotFoundError and error.errno == errno.ENOENT, 'Typed original absence required')
            held['absent'] = True
            return
        require(False, 'Independently approved absent PG configuration now exists')

    def _assert_present(self, held):
        self._assert_parent(held)
        row, original = (held['expected'], held['file'])
        actual = os.fstat(original['fd'])
        require(stat.S_ISREG(actual.st_mode) and actual.st_dev == self.mounts[row['rootOrdinal']].mounted_device and (str(actual.st_ino) == row['inode']) and (str(actual.st_mtime_ns) == row['mtimeNs']) and (str(actual.st_ctime_ns) == row['ctimeNs']) and (actual.st_uid == row['uid']) and (actual.st_gid == row['gid']) and (stat.S_IMODE(actual.st_mode) == row['mode']) and (actual.st_nlink == row['nlink']) and (actual.st_size == row['bytes']), 'Actual held original PG configuration metadata differs from independent approval')
        recheck(original)
        measured, offset = (hashlib.sha256(), 0)
        while offset < row['bytes']:
            self.owner.live()
            raw = os.pread(original['fd'], min(65536, row['bytes'] - offset), offset)
            require(raw, 'Original PG configuration short read')
            measured.update(raw)
            offset += len(raw)
        require(not os.pread(original['fd'], 1, offset) and measured.hexdigest() == row['sha256'], 'Actual original PG configuration bytes/EOF differ from independent approval')
        recheck(original)

    def _assert_parent(self, held):
        parent = held['parent']
        actual, named = (os.fstat(parent['fd']), os.stat(parent['path'], follow_symlinks=False))
        require(stat.S_ISDIR(actual.st_mode) and stat.S_ISDIR(named.st_mode) and ((actual.st_dev, actual.st_ino) == (parent['stat'].st_dev, parent['stat'].st_ino) == (named.st_dev, named.st_ino)), 'Actual original PG configuration parent changed')

    def _assert_directory(self, held):
        self._assert_parent(held)
        row, original = (held['expected'], held['directory'])
        actual = os.fstat(original['fd'])
        require(stat.S_ISDIR(actual.st_mode) and actual.st_dev == self.mounts[row['rootOrdinal']].mounted_device and (str(actual.st_ino) == row['inode']) and (str(actual.st_mtime_ns) == row['mtimeNs']) and (str(actual.st_ctime_ns) == row['ctimeNs']) and (actual.st_uid == row['uid']) and (actual.st_gid == row['gid']) and (stat.S_IMODE(actual.st_mode) == row['mode']) and (actual.st_nlink == row['nlink']), 'Actual approved include-directory native metadata differs')
        recheck(original)
        require(os.lseek(original['fd'], 0, os.SEEK_SET) == 0, 'Original include-directory observation cursor reset refused')
        entries = []
        for name, inode, _ in original_directory_names(self.owner, original):
            info = os.lstat(held['path'] + '/' + name)
            require(info.st_ino == inode and info.st_dev == actual.st_dev, 'Original include-directory entry changed during enumeration')
            kind = 'regular' if stat.S_ISREG(info.st_mode) else 'directory' if stat.S_ISDIR(info.st_mode) else 'symlink' if stat.S_ISLNK(info.st_mode) else 'special'
            entries.append({'name': name, 'kind': kind})
        entries.sort(key=lambda entry: entry['name'].encode('utf-8'))
        require(entries == row['entries'], 'Complete original include-directory membership differs')
        recheck(original)

    def assert_original(self):
        self.owner.live()
        self.profile.assert_original()
        for mount in self.mounts.values():
            mount.assert_original()
        for held in self.rows:
            self._assert_parent(held)
            if held['file'] is not None:
                self._assert_present(held)
            else:
                self._assert_absent(held)
        for held in self.directories:
            if held['directory'] is not None:
                self._assert_directory(held)
            else:
                self._assert_absent(held)


def original_redis_argv(owner, profile, directory, socket_directory):
    require(profile.owner is owner and directory.owner is owner and (socket_directory in owner.files) and socket_directory['returned'] and (not socket_directory['closeEntered']), 'Same original Redis inputs required')
    directory.assert_original()
    profile.assert_original()
    value = profile.tool['redis']
    databases = value['databases']
    require(databases == list(range(databases[-1] + 1)), 'Complete original Redis database range required')
    actual = os.fstat(socket_directory['fd'])
    require(stat.S_ISDIR(actual.st_mode) and actual.st_uid == value['uid'] and (actual.st_gid == value['gid']) and (actual.st_mode & 511 == 448), 'Original private Redis socket directory required')
    return [profile.redis['path'], '--daemonize', 'no', '--supervised', 'no', '--port', '0', '--protected-mode', 'yes', '--logfile', '', '--loglevel', 'notice', '--dir', PROC_SELF_FD + str(directory.actual['fd']), '--unixsocket', PROC_SELF_FD + str(socket_directory['fd']) + '/redis.sock', '--unixsocketperm', '700', '--databases', str(len(databases)), '--dbfilename', 'dump.rdb', '--save', '', '--maxmemory', '0', '--maxmemory-policy', 'noeviction', '--cluster-enabled', 'no', '--appendonly', 'yes' if value['persistence']['mode'] == 'aof-rdb' else 'no', '--appendfilename', 'appendonly.aof', '--appenddirname', 'appendonlydir', '--appendfsync', 'no', '--auto-aof-rewrite-percentage', '0', '--aof-load-truncated', 'no']


class OriginalQPostgresPreparation:
    """Preserve source runtime files, clear only a distinct Q working copy.

    A stale captured PID is DATA, never proof of a live or dead process. No PID
    lookup, adoption, signal, source unlink or R persistent sanitation is here.
    """

    def __init__(self, owner, binding, directory):
        self.owner, self.binding, self.directory = (owner, binding, directory)
        self.rows = []
        self.complete = False
        owner.preparations.append(self)
        require(type(binding) is OriginalGuestBinding and binding.owner is owner and True and (directory.owner is owner) and directory.mount.working, 'Only SAME original Q engine-working copy may be sanitized')
        binding.assert_original()
        directory.assert_original()
        ordinal = directory.mount.root['ordinal']
        observation = binding.mounts[ordinal]
        require(not observation.working and observation.readonly_returned and (observation.mounted_device != directory.mount.mounted_device), 'Separate positive readonly source observation required')
        relative = binding.profile.layout['postgres']['relativeDataDirectory']
        path = observation.target
        for component in relative.split('/'):
            path += '/' + component
            info = os.lstat(path)
            require(stat.S_ISDIR(info.st_mode) and info.st_dev == observation.mounted_device, 'Canonical source PostgreSQL history parent required')
        self.observation_parent = owner.open(path, os.O_RDONLY | os.O_DIRECTORY)
        require(os.fstat(self.observation_parent['fd']).st_dev == observation.mounted_device, 'Original readonly PG history parent differs')
        self.history_parent = owner.mkdir('/run/gaia-recovery/work/source-engine-history')
        for name in ('postmaster.pid', 'postmaster.opts'):
            row = {'name': name, 'source': None, 'working': None, 'saved': None, 'present': False, 'unlinkEntered': False, 'unlinkReturned': False}
            self.rows.append(row)
            source_path = PROC_SELF_FD + str(self.observation_parent['fd']) + '/' + name
            working_path = PROC_SELF_FD + str(directory.actual['fd']) + '/' + name
            try:
                row['source'] = owner.open(source_path, os.O_RDONLY)
            except FileNotFoundError as error:
                require(type(error) is FileNotFoundError and error.errno == errno.ENOENT, 'Typed source history absence required')
                try:
                    row['working'] = owner.open(working_path, os.O_RDONLY)
                except FileNotFoundError as absent:
                    require(type(absent) is FileNotFoundError and absent.errno == errno.ENOENT, 'Typed Q working history absence required')
                else:
                    require(False, 'Source-absent Q runtime file unexpectedly exists')
                continue
            row['working'] = owner.open(working_path, os.O_RDONLY)
            source_stat, working_stat = (os.fstat(row['source']['fd']), os.fstat(row['working']['fd']))
            for info in (source_stat, working_stat):
                require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and (info.st_uid == binding.profile.tool['postgres']['uid']) and (info.st_gid == binding.profile.tool['postgres']['gid']) and (0 < info.st_size <= 131072) and (not info.st_mode & 18), 'Original regular private PG runtime history required')
            require(source_stat.st_dev == observation.mounted_device and working_stat.st_dev == directory.mount.mounted_device and (identity(source_stat)[1:] == identity(working_stat)[1:]), 'Q runtime preparation must join exact original-derived metadata')
            raw = bytearray()
            while len(raw) < source_stat.st_size:
                owner.live()
                piece = os.pread(row['source']['fd'], min(65536, source_stat.st_size - len(raw)), len(raw))
                require(piece, 'Original PG history short read')
                actual = os.pread(row['working']['fd'], len(piece), len(raw))
                require(actual == piece, 'Q working PG history bytes differ from source')
                raw.extend(piece)
            require(not os.pread(row['source']['fd'], 1, len(raw)) and (not os.pread(row['working']['fd'], 1, len(raw))) and (identity(os.fstat(row['source']['fd'])) == identity(source_stat)) and (identity(os.fstat(row['working']['fd'])) == identity(working_stat)) and (identity(os.lstat(source_path)) == identity(source_stat)) and (identity(os.lstat(working_path)) == identity(working_stat)), 'Actual PG history EOF/named identity changed')
            row['saved'] = write_original_file(owner, '/run/gaia-recovery/work/source-engine-history/' + name, bytes(raw), 256)
            row['present'], row['bytes'], row['sha256'] = (True, len(raw), hashlib.sha256(raw).hexdigest())
            row['sourceStat'], row['workingStat'] = (source_stat, working_stat)
        for row in self.rows:
            if not row['present']:
                continue
            name, before = (row['name'], row['workingStat'])
            require(identity(os.stat(name, dir_fd=directory.actual['fd'], follow_symlinks=False)) == identity(before), 'SAME actual Q working file required before sole unlink')
            row['unlinkEntered'] = True
            try:
                os.unlink(name, dir_fd=directory.actual['fd'])
                row['unlinkReturned'] = True
            except BaseException as error:
                owner.hold(error)
            require(os.fstat(row['working']['fd']).st_nlink == 0, 'Original Q unlinked FD must remain held')
            try:
                os.stat(name, dir_fd=directory.actual['fd'], follow_symlinks=False)
            except FileNotFoundError as error:
                require(type(error) is FileNotFoundError and error.errno == errno.ENOENT, 'Positive original Q preparation absence required')
            else:
                require(False, 'Original Q working PID/options path remains present')
            recheck(row['source'])
            recheck(row['saved'])
        require(os.fsync(directory.actual['fd']) is None, 'Original Q preparation parent fsync required')
        binding.assert_original()
        directory.assert_original()
        self.complete = True


class OriginalColdEngines:
    """Actual one-shot private engines, sockets and normal shutdown owners.

    The dispatcher creates this only after current-A original approval, exact
    original source configuration comparison and any approved R preparation.
    Neither ready log output nor this object's presence grants that approval.
    """

    def __init__(self, owner, profile, pg_directory, redis_directory, approved_files, config, hba, ident, pg_socket_directory, redis_socket_directory, normal_configuration):
        require(type(approved_files) is OriginalApprovedPostgresFiles and approved_files.owner is owner and (approved_files.profile is profile), 'SAME actual approved original configuration observation required')
        require(pg_socket_directory in owner.files and redis_socket_directory in owner.files and (pg_socket_directory['path'] == '/run/gaia-recovery/work/postgres/socket') and (redis_socket_directory['path'] == '/run/gaia-recovery/work/redis'), 'Exact enrolled original private socket paths required')
        self.owner, self.profile, self.approved = (owner, profile, approved_files)
        require(type(normal_configuration) in (OriginalSourceNormalConfiguration,) and normal_configuration.owner is owner and (normal_configuration.binding.profile is profile), 'SAME actual successful purpose-specific normal child result required before engines')
        normal_configuration.assert_original()
        self.normal_configuration = normal_configuration
        self.pg_directory, self.redis_directory = (pg_directory, redis_directory)
        self.pg_socket_directory, self.redis_socket_directory = (pg_socket_directory, redis_socket_directory)
        self.postmaster = self.redis = self.recovery = None
        self.pg_socket = self.redis_socket = None
        self.started = self.finished = False
        self.inputs = (config, hba, ident)
        approved_files.assert_original()
        pg_directory.assert_original()
        redis_directory.assert_original()
        for name in ('postmaster.pid', 'postmaster.opts', 'recovery.signal', 'standby.signal'):
            path = pg_directory.target + '/' + name
            try:
                os.lstat(path)
            except FileNotFoundError as error:
                require(type(error) is FileNotFoundError and error.errno == errno.ENOENT, 'Typed original prestart absence required')
            else:
                require(False, 'Original PG engine preparation is incomplete; no PID adoption/deletion/recovery source')
        self.evidence_budget = original_engine_evidence_budget(owner, profile, approved_files, pg_directory, redis_directory, normal_configuration)
        pg = profile.tool['postgres']
        inherited = tuple((row['fd'] for row in (pg_directory.actual, config, hba, ident, pg_socket_directory)))
        recovery_argv = original_pg_argv(owner, profile, pg_directory, config, hba, ident, pg_socket_directory, True)
        pg_directory.sync_original_engine_filesystem()
        redis_directory.sync_original_engine_filesystem()
        require(pg_directory.sync_barrier['complete'] and redis_directory.sync_barrier['complete'], 'Both original engine filesystem barriers must settle before any engine child')
        approved_files.assert_original()
        pg_directory.assert_original()
        redis_directory.assert_original()
        self.recovery = OriginalEngineChild(owner, 'pg-recovery', profile.postgres, recovery_argv, pg['uid'], pg['gid'], inherited)
        self.recovery.write_input(b'CHECKPOINT;\n', final=True)
        self.recovery_closure = self.recovery.wait_natural()
        approved_files.assert_original()
        server_argv = original_pg_argv(owner, profile, pg_directory, config, hba, ident, pg_socket_directory, False)
        self.postmaster = OriginalEngineChild(owner, 'pg-server', profile.postgres, server_argv, pg['uid'], pg['gid'], inherited)
        self.postmaster.write_input(b'', final=True)
        self._wait_ready(self.postmaster, 'stderr', b'database system is ready to accept connections\n')
        self.pg_socket = self._connect_original(self.postmaster, pg_socket_directory, '.s.PGSQL.5432', pg['uid'], pg['gid'])
        redis = profile.tool['redis']
        redis_argv = original_redis_argv(owner, profile, redis_directory, redis_socket_directory)
        self.redis = OriginalEngineChild(owner, 'redis-server', profile.redis, redis_argv, redis['uid'], redis['gid'], (redis_directory.actual['fd'], redis_socket_directory['fd']))
        self.redis.write_input(b'', final=True)
        self._wait_ready(self.redis, 'stdout', b'Ready to accept connections unix')
        self.redis_socket = self._connect_original(self.redis, redis_socket_directory, 'redis.sock', redis['uid'], redis['gid'])
        self.started = True
        self.assert_original()

    def _wait_ready(self, child, stream, marker):
        record = child.logs[stream]
        while True:
            self.owner.live()
            child.assert_running()
            length = os.fstat(record['output']['fd']).st_size
            require(length <= 8388608, 'Original engine readiness output bound')
            raw = os.pread(record['output']['fd'], length, 0)
            if marker in raw:
                return
            self.owner.failed.wait(0.05)

    def _connect_original(self, child, directory, name, uid, gid):
        actual = os.fstat(directory['fd'])
        require(stat.S_ISDIR(actual.st_mode) and actual.st_uid == uid and (actual.st_gid == gid) and (actual.st_mode & 511 == 448), 'Actual original private engine socket parent required')
        path = directory['path'] + '/' + name
        before = os.lstat(path)
        require(stat.S_ISSOCK(before.st_mode) and before.st_uid == uid and (before.st_gid == gid), 'Original native private engine socket required')
        original = self.owner.connect(path)
        peer = struct.unpack('3i', original['socket'].getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        require(peer == (child.process.pid, uid, gid), 'Actual original engine socket peer differs')
        after = os.lstat(path)
        require(identity(before) == identity(after), 'Original engine socket path changed')
        original['endpointStat'], original['peer'] = (after, peer)
        child.assert_running()
        return original

    def assert_original(self):
        self.owner.live()
        require(self.started and (not self.finished), 'Live original engines required')
        self.profile.assert_original()
        self.approved.assert_original()
        self.pg_directory.assert_original()
        self.redis_directory.assert_original()
        for child in (self.postmaster, self.redis):
            child.assert_running()
        for original in (self.pg_socket, self.redis_socket):
            require(original in self.owner.sockets and original['connected'] and (not original['closeEntered']) and (identity(os.lstat(original['path'])) == identity(original['endpointStat'])), 'SAME actual original engine socket lifetime required')

    def finish_after_original_consumer(self, collector):
        self.assert_original()
        require(type(collector) is OriginalCollectorProcess and collector.engines is self and collector.complete and collector.child.complete and (collector.child.original['settled'] is True), 'Consumer END and SAME original collector natural closure required')
        self.owner.close_socket(self.pg_socket)
        self.owner.close_socket(self.redis_socket)
        self.postmaster.request_postgres_smart_shutdown()
        self.postmaster_closure = self.postmaster.wait_natural()
        value = self.profile.tool['redis']
        closing = self._connect_original(self.redis, self.redis_socket_directory, 'redis.sock', value['uid'], value['gid'])
        closing['shutdownEntered'], closing['shutdownReturned'] = (True, False)
        try:
            closing['socket'].sendall(b'*2\r\n$8\r\nSHUTDOWN\r\n$6\r\nNOSAVE\r\n')
            closing['shutdownReturned'] = True
            require(closing['socket'].recv(1) == b'', 'Original Redis shutdown must close protocol naturally')
        except BaseException as error:
            self.owner.hold(error)
        self.owner.close_socket(closing)
        self.redis_closure = self.redis.wait_natural()
        self.redis_shutdown_socket = closing
        self.final_collector = collector
        self.finished = True

    def assert_final_consumer_settlement(self, collector):
        self.owner.live()
        require(type(collector) is OriginalCollectorProcess and getattr(self, 'final_collector', None) is collector and (collector.engines is self) and self.finished and collector.complete and collector.child.complete and (collector.child.original['settled'] is True) and (collector.child.original['process'] is collector.child.process) and collector.frames.complete and (not collector.pending) and self.pg_socket['closeReturned'] and self.redis_socket['closeReturned'], 'SAME original final collector/clients positive natural closure required')
        for child, receipt in ((self.postmaster, self.postmaster_closure), (self.redis, self.redis_closure)):
            require(type(child) is OriginalEngineChild and child.complete and (child.original['process'] is child.process) and (child.original['settled'] is True) and child.wait_entered and child.wait_returned and (receipt['pid'] == child.process.pid) and (receipt['exitCode'] == 0) and child.original['stdinCloseReturned'] and all((log['eof'] and log['closeReturned'] and log['complete'] for log in child.logs.values())), 'SAME actual original engine task/logs/EOF/soleclose required; no PID adoption')
            recheck(child.executable)
        require(self.postmaster.shutdown_entered and self.postmaster.shutdown_returned and self.postmaster.pidfd['closeReturned'] and self.redis_shutdown_socket['shutdownEntered'] and self.redis_shutdown_socket['shutdownReturned'] and self.redis_shutdown_socket['closeReturned'], 'Original smart/NOSAVE shutdown syscall/socket closures required')
        self.profile.assert_original()
        self.approved.assert_original()
        self.pg_directory.assert_original()
        self.redis_directory.assert_original()


class OriginalCollectorProcess:
    """The one fixed shipped collector, with original BEGIN/END pipe lifetime."""

    def __init__(self, owner, profile, engines, serial):
        require(type(engines) is OriginalColdEngines and engines.owner is owner and (engines.profile is profile) and (serial.owner is owner), 'SAME original engines/serial/profile required')
        engines.assert_original()
        self.owner, self.profile, self.engines, self.serial = (owner, profile, engines, serial)
        self.frames = CollectorFrames()
        self.pending = bytearray()
        self.magic_received = self.started = self.complete = False
        self.collection_complete = threading.Event()
        self.nonce = None
        self.begin = None
        engines.normal_configuration.assert_original()
        descriptors = (engines.pg_socket['socket'].fileno(), engines.redis_socket['socket'].fileno(), engines.normal_configuration.output_reader['fd'])
        require(fcntl.fcntl(descriptors[2], fcntl.F_GETFL) & os.O_ACCMODE == os.O_RDONLY, 'Actual original normal result must remain readonly for root collector')
        self.child = OriginalEngineChild(owner, 'collector', profile.node, [FIXED_NODE, FIXED_COLLECTOR], 0, 0, descriptors, {'GAIA_COLD_PG_FD': str(descriptors[0]), 'GAIA_COLD_REDIS_FD': str(descriptors[1]), 'GAIA_COLD_NORMAL_RESULT_FD': str(descriptors[2])}, self._consume)

    def _forward(self, raw):
        for offset in range(0, len(raw), 65536):
            self.serial.collector_bytes(raw[offset:offset + 65536])

    def _consume(self, raw):
        require(self.started and (not self.complete) and (not self.frames.complete), 'Unexpected original collector output lifetime')
        self.pending.extend(raw)
        require(len(self.pending) <= FRAME_LIMIT + 65540, 'Original collector incremental buffer bound')
        if not self.magic_received:
            if len(self.pending) < 8:
                return
            magic = bytes(self.pending[:8])
            self.frames.accept_magic(magic)
            del self.pending[:8]
            self.magic_received = True
            self._forward(magic)
        while len(self.pending) >= 4:
            length = struct.unpack('>I', self.pending[:4])[0]
            require(1 <= length <= FRAME_LIMIT, 'Original collector physical frame bound')
            if len(self.pending) < length + 4:
                return
            framed = bytes(self.pending[:length + 4])
            del self.pending[:length + 4]
            self.frames.accept(framed)
            self._forward(framed)
            if self.frames.complete:
                require(not self.pending, 'Unexpected trailing original collector bytes')
                self.collection_complete.set()
                return

    def start(self, begin):
        require(not self.started and self.nonce is None, 'Sole original collector BEGIN required')
        exact_dict(begin, ('version', 'type', 'nonce', 'purpose', 'toolProfileSha256', 'schemaProfileSha256', 'layoutProfileSha256', 'sourceImagesSha256', 'sourceCutSha256', 'actualNativeBindingSha256', 'sourceDeploymentInput', 'expectedStatePolicySha256', 'projectionContext', 'sourceContract'))
        require(begin['version'] == 2 and begin['type'] == 'collector-begin' and (type(begin['nonce']) is str) and re.fullmatch('[A-Za-z0-9_-]{43}', begin['nonce']), 'Actual closed original collector BEGIN required')
        for name in ('toolProfileSha256', 'schemaProfileSha256', 'layoutProfileSha256'):
            require(begin[name] == self.profile.profile[name], 'Original collector enrolled profile differs')
        self.engines.assert_original()
        recheck(self.profile.collector)
        self.begin, self.nonce, self.started = (begin, begin['nonce'], True)
        raw = canonical(begin) + b'\n'
        require(len(raw) <= 65536, 'Original collector-specific BEGIN byte limit')
        self.child.write_input(raw)

    def finish(self, end):
        self.owner.live()
        require(self.started and (not self.complete) and self.collection_complete.is_set() and self.frames.complete and (not self.pending), 'Complete actual original collection required before END')
        require(end == {'version': 2, 'type': 'consumer-end', 'nonce': self.nonce, 'streamSha256': self.frames.stream_sha256}, 'Original same-consumer END differs')
        self.child.write_input(canonical(end) + b'\n', final=True)
        self.closure = self.child.wait_natural()
        require(self.child.logs['stdout']['bytes'] == self.frames.wire_bytes, 'Original collector stdout contains unexpected trailing bytes')
        recheck(self.profile.collector)
        self.complete = True
        return self.closure


class OriginalEngineEvidence:
    """Exclusive evidence from these SAME originals, never a received witness.

    Named Unix endpoint inodes and connected sockfs inodes are different kernel
    objects. Both are recorded and checked against their own original reference.
    The fixed collector checks its inherited connected FD against connectionStat.
    """
    PATH = '/run/gaia-recovery/original-engine-evidence.json'
    MAXIMUM = 1048576

    def __init__(self, owner, binding, engines, begin, preparation=None):
        require(preparation is None and type(self) is OriginalEngineEvidence, 'Only original Q engine evidence, no transformation owner')
        self.owner, self.binding, self.engines = (owner, binding, engines)
        self.parent = self.original = None
        self.raw = None
        self.preparation, self.retired_clients = (preparation, None)
        self.pg_original, self.redis_original = (engines.pg_socket, engines.redis_socket)
        require(type(binding) is OriginalGuestBinding and binding.owner is owner and (type(engines) is OriginalColdEngines) and (engines.owner is owner) and (engines.profile is binding.profile) and (binding.engines is engines) and binding.installed_input and (binding.input is not None), 'SAME original installed input/binding/engine evidence owner required')
        binding.assert_original()
        engines.assert_original()
        require(type(begin) is dict and begin.get('version') == 2 and (begin.get('type') == 'collector-begin') and (type(begin.get('nonce')) is str) and re.fullmatch('[A-Za-z0-9_-]{43}', begin['nonce']), 'Original collector nonce required before evidence creation')
        for name in ('purpose', 'sourceCutSha256', 'sourceImagesSha256'):
            require(begin.get(name) == binding.context[name], 'Original evidence cut/purpose differs from native binding')
        require(begin.get('actualNativeBindingSha256') == binding.context['nativeBindingSha256'], 'Original evidence must bind SAME stable native BIRTH')
        self.begin = dict(begin)
        self.parent = owner.open(os.path.dirname(self.PATH), os.O_RDONLY | os.O_DIRECTORY)
        before = os.fstat(self.parent['fd'])
        require(stat.S_ISDIR(before.st_mode) and before.st_uid == before.st_gid == 0 and (stat.S_IMODE(before.st_mode) == 448), 'SAME root-private evidence parent required')
        self.value = self._observe()
        self.raw = canonical(self.value)
        require(len(self.raw) <= engines.evidence_budget <= self.MAXIMUM, 'Complete original engine evidence exceeds fixed pre-start file budget')
        self.original = write_original_file(owner, self.PATH, self.raw, 256)
        os.fsync(self.parent['fd'])
        self.sha256 = hashlib.sha256(self.raw).hexdigest()
        self.assert_original()

    def _directory(self, directory):
        directory.assert_original()
        info = os.fstat(directory.actual['fd'])
        return {'path': directory.target, 'dev': str(info.st_dev), 'ino': str(info.st_ino)}

    def _socket(self, child, original):
        child.assert_running()
        require(original in self.owner.sockets and original['connected'] and (not original['closeEntered']), 'SAME connected original socket required')
        endpoint = os.lstat(original['path'])
        connection = os.fstat(original['socket'].fileno())
        require(stat.S_ISSOCK(endpoint.st_mode) and stat.S_ISSOCK(connection.st_mode) and (identity(endpoint) == identity(original['endpointStat'])) and (identity(connection) == identity(original['stat'])), 'Original endpoint/connected-FD identity changed')
        peer = struct.unpack('3i', original['socket'].getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        require(peer == original['peer'] and peer[0] == child.process.pid, 'SAME actual original retained engine peer required')
        return {'path': original['path'], 'endpointStat': {'dev': str(endpoint.st_dev), 'ino': str(endpoint.st_ino)}, 'connectionStat': {'dev': str(connection.st_dev), 'ino': str(connection.st_ino)}, 'peerPid': peer[0], 'peerUid': peer[1], 'peerGid': peer[2]}

    def _process(self, child, original):
        child.assert_running()
        return {'pid': child.process.pid, 'argvSha256': hashlib.sha256(canonical(list(child.original['argv']))).hexdigest(), 'socket': self._socket(child, original)}

    def _configuration(self):
        actual = []
        self.engines.approved.assert_original()
        for held in self.engines.approved.rows:
            expected = held['expected']
            if held['file'] is None:
                self.engines.approved._assert_absent(held)
                actual.append({'rootOrdinal': expected['rootOrdinal'], 'relativePath': expected['relativePath'], 'present': False, 'bytes': 0, 'sha256': None})
                continue
            self.engines.approved._assert_present(held)
            original = held['file']
            info = os.fstat(original['fd'])
            measured, offset = (hashlib.sha256(), 0)
            while offset < info.st_size:
                self.owner.live()
                raw = os.pread(original['fd'], min(65536, info.st_size - offset), offset)
                require(raw, 'Original evidence configuration short read')
                measured.update(raw)
                offset += len(raw)
            require(not os.pread(original['fd'], 1, offset) and identity(os.fstat(original['fd'])) == identity(info), 'Original evidence configuration EOF/identity changed')
            actual.append({'rootOrdinal': expected['rootOrdinal'], 'relativePath': expected['relativePath'], 'present': True, 'bytes': offset, 'sha256': measured.hexdigest()})
        return actual

    def _mounts(self):
        originals = list(self.binding.mounts.values())
        originals.extend((m for m in self.binding.engine_mounts.values() if not any((m is other for other in originals))))
        originals.sort(key=lambda m: (m.root['ordinal'], m.association['leg'].encode('utf-8')))
        rows = []
        for mount in originals:
            mount.assert_original()
            root = self.owner.open(mount.target, os.O_RDONLY | os.O_DIRECTORY)
            actual = os.fstat(root['fd'])
            require(actual.st_dev == mount.mounted_device and (actual.st_dev, actual.st_ino) == (os.stat(mount.target, follow_symlinks=False).st_dev, os.stat(mount.target, follow_symlinks=False).st_ino), 'Actual held original mounted root changed')
            if not hasattr(self, 'mount_roots'):
                self.mount_roots = []
            self.mount_roots.append(root)
            block = os.fstat(mount.original['fd'])
            readonly = bool(os.statvfs(mount.target).f_flag & os.ST_RDONLY)
            require(readonly == (mount.association['leg'] == 'observation-working'), 'Actual original mount readonly state differs from its leg')
            rows.append({'rootOrdinal': mount.root['ordinal'], 'scope': mount.root['scope'], 'attachmentOrdinal': mount.association['ordinal'], 'controllerNumber': mount.association['controllerNumber'], 'controllerLocation': mount.association['controllerLocation'], 'leg': mount.association['leg'], 'filesystemUuid': mount.root['filesystemUuid'], 'device': str(os.major(block.st_rdev)) + ':' + str(os.minor(block.st_rdev)), 'rootDev': str(actual.st_dev), 'rootIno': str(actual.st_ino), 'readonly': readonly, 'originalFileId': mount.association['fileId'], 'initialSha256': mount.association['initialSha256']})
        return rows

    def _observe(self):
        self.engines.assert_original()
        closure = self.engines.recovery_closure
        require(self.engines.recovery.original['settled'] is True and self.engines.recovery.complete and (closure['exitCode'] == 0), 'SAME original single-user child/EOF/positive closure required')
        pg, redis = (self.binding.profile.tool['postgres'], self.binding.profile.tool['redis'])
        return {'version': 3, 'nonce': self.begin['nonce'], 'purpose': self.begin['purpose'], 'normalConfiguration': self.engines.normal_configuration.native_result_evidence(), 'sourceImagesSha256': self.begin['sourceImagesSha256'], 'sourceCutSha256': self.begin['sourceCutSha256'], 'actualNativeBindingSha256': self.begin['actualNativeBindingSha256'], 'mounts': self._mounts(), 'postgres': {'binarySha256': self.binding.profile.postgres['sha256'], 'uid': pg['uid'], 'gid': pg['gid'], 'sourceConfiguration': self._configuration(), 'workingDirectory': self._directory(self.engines.pg_directory), 'singleUser': {'pid': closure['pid'], 'argvSha256': closure['argvSha256'], 'exitCode': closure['exitCode'], 'stdoutSha256': closure['stdout']['sha256'], 'stderrSha256': closure['stderr']['sha256'], 'stdoutBytes': closure['stdout']['bytes'], 'stderrBytes': closure['stderr']['bytes']}, 'postmaster': self._process(self.engines.postmaster, self.engines.pg_socket)}, 'redis': {'binarySha256': self.binding.profile.redis['sha256'], 'uid': redis['uid'], 'gid': redis['gid'], 'persistenceProfileSha256': redis['persistenceProfileSha256'], 'workingDirectory': self._directory(self.engines.redis_directory), 'process': self._process(self.engines.redis, self.engines.redis_socket)}}

    def assert_original(self):
        self.binding.assert_original()
        self.engines.assert_original()
        require(self.original is not None and self.original in self.owner.files and (not self.original['closeEntered']), 'Original evidence FD must remain held')
        info = os.fstat(self.original['fd'])
        require(stat.S_ISREG(info.st_mode) and info.st_uid == info.st_gid == 0 and (info.st_nlink == 1) and (stat.S_IMODE(info.st_mode) == 256) and (info.st_size == len(self.raw)) and (held_bytes(self.original, self.MAXIMUM) == self.raw), 'Actual original evidence bytes/native identity changed')
        recheck(self.original)
        for root in self.mount_roots:
            require(not root['closeEntered'] and (os.fstat(root['fd']).st_dev, os.fstat(root['fd']).st_ino) == (root['stat'].st_dev, root['stat'].st_ino), 'SAME evidence mounted root FD must remain held')
        require(self.retired_clients is None, 'Source Q evidence cannot be retired by a target partition')
        self._socket(self.engines.postmaster, self.pg_original)
        self._socket(self.engines.redis, self.redis_original)
        self.engines.normal_configuration.assert_original()


def original_engine_evidence_budget(owner, profile, approved, pg_directory, redis_directory, normal_configuration):
    """Canonical maximum serialization model, not future native observations.

    All paths/membership are already actual selected originals; only finite
    native numeric widths and not-yet-born process facts use explicit maxima.
    This budget is never written into evidence or accepted as a process receipt.
    """
    require(type(approved) is OriginalApprovedPostgresFiles and approved.owner is owner, 'SAME actual complete configuration closure required before engine allocation')
    approved.assert_original()
    maximum64, sha = ('18446744073709551615', 'f' * 64)
    mounts = []
    for mount in owner.mounts:
        if type(mount) is not OriginalMount:
            continue
        mount.assert_original()
        association = mount.association
        mounts.append({'rootOrdinal': mount.root['ordinal'], 'scope': mount.root['scope'], 'attachmentOrdinal': association['ordinal'], 'controllerNumber': association['controllerNumber'], 'controllerLocation': association['controllerLocation'], 'leg': association['leg'], 'filesystemUuid': mount.root['filesystemUuid'], 'device': '4294967295:4294967295', 'rootDev': maximum64, 'rootIno': maximum64, 'readonly': False, 'originalFileId': association['fileId'], 'initialSha256': association['initialSha256']})
    require(1 <= len(mounts) <= 32, 'Fixed complete evidence mount budget required')
    configurations = []
    for held in approved.rows:
        row = held['expected']
        configurations.append({'rootOrdinal': row['rootOrdinal'], 'relativePath': row['relativePath'], 'present': False, 'bytes': row['bytes'], 'sha256': sha})
    socket_model = {'endpointStat': {'dev': maximum64, 'ino': maximum64}, 'connectionStat': {'dev': maximum64, 'ino': maximum64}, 'peerPid': 2147483647, 'peerUid': 4294967295, 'peerGid': 4294967295}
    pg, redis = (profile.tool['postgres'], profile.tool['redis'])

    def process(path):
        return {'pid': 2147483647, 'argvSha256': sha, 'socket': {'path': path, **socket_model}}

    def directory(value):
        return {'path': value.target, 'dev': maximum64, 'ino': maximum64}
    require(type(normal_configuration) in (OriginalSourceNormalConfiguration,) and normal_configuration.owner is owner, 'SAME settled original purpose-specific normal child before engine evidence budget required')
    model = {'version': 3, 'nonce': 'n' * 43, 'purpose': normal_configuration.binding.context['purpose'], 'normalConfiguration': normal_configuration.native_result_evidence(), 'sourceImagesSha256': sha, 'sourceCutSha256': sha, 'actualNativeBindingSha256': sha, 'mounts': mounts, 'postgres': {'binarySha256': sha, 'uid': pg['uid'], 'gid': pg['gid'], 'sourceConfiguration': configurations, 'workingDirectory': directory(pg_directory), 'singleUser': {'pid': 2147483647, 'argvSha256': sha, 'exitCode': 0, 'stdoutSha256': sha, 'stderrSha256': sha, 'stdoutBytes': 8388608, 'stderrBytes': 8388608}, 'postmaster': process('/run/gaia-recovery/work/postgres/socket/.s.PGSQL.5432')}, 'redis': {'binarySha256': sha, 'uid': redis['uid'], 'gid': redis['gid'], 'persistenceProfileSha256': sha, 'workingDirectory': directory(redis_directory), 'process': process('/run/gaia-recovery/work/redis/redis.sock')}}
    length = len(canonical(model))
    require(length <= OriginalEngineEvidence.MAXIMUM, 'Complete original evidence cannot fit before any engine child')
    return length


def original_inherited_file(owner, fd, role, directory=False, writable=False):
    require(type(fd) is int and fd >= 3 and (type(role) is str), 'Actual fixed inherited FD/role required')
    record = {'path': None, 'role': role, 'fd': fd, 'entered': True, 'returned': True, 'inherited': True, 'closeEntered': False, 'closeReturned': False, 'noFd': False}
    owner.files.append(record)
    record['stat'] = os.fstat(fd)
    flags = fcntl.fcntl(fd, fcntl.F_GETFL)
    require((stat.S_ISDIR(record['stat'].st_mode) if directory else stat.S_ISREG(record['stat'].st_mode)) and flags & os.O_ACCMODE == (os.O_RDWR if writable else os.O_RDONLY), 'Actual inherited FD kind/access differs from fixed role')
    return record


def original_fd_bytes(owner, original, maximum, expected=None):
    require(original in owner.files and original['returned'] and (not original['closeEntered']) and (type(maximum) is int) and (maximum > 0), 'SAME actual held input FD required')
    before = os.fstat(original['fd'])
    require(identity(before) == identity(original['stat']), 'Original inherited input changed since acquisition')
    require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and (0 < before.st_size <= maximum), 'Fixed input byte/link bound required')
    value = bytearray()
    while len(value) < before.st_size:
        owner.live()
        raw = os.pread(original['fd'], min(65536, before.st_size - len(value)), len(value))
        require(raw, 'Original inherited input short read')
        value.extend(raw)
    require(not os.pread(original['fd'], 1, len(value)) and identity(os.fstat(original['fd'])) == identity(before), 'Original inherited input EOF/identity changed')
    if expected is not None:
        exact_dict(expected, ('sha256', 'bytes'))
        require(expected['bytes'] == len(value) and digest(expected['sha256']) == hashlib.sha256(value).hexdigest(), 'Original inherited input byte/hash reference differs')
    return bytes(value)
RECEIVER_STATIC_PROPERTIES = ('Id', 'Names', 'LoadState', 'FragmentPath', 'SourcePath', 'DropInPaths', 'Transient', 'NeedDaemonReload', 'Type', 'User', 'Group', 'UMask', 'WorkingDirectory', 'RootDirectory', 'RootImage', 'ExecStartPre', 'ExecStartPost', 'ExecCondition', 'Environment', 'EnvironmentFiles', 'PassEnvironment', 'UnsetEnvironment', 'NoNewPrivileges', 'SystemCallFilter', 'SystemCallArchitectures', 'SystemCallErrorNumber', 'SystemCallLog', 'ProtectKernelTunables', 'ProtectKernelModules', 'ProtectControlGroups', 'PrivateTmp', 'ProtectHome', 'PrivateUsers', 'PrivateNetwork', 'ProtectSystem', 'RestrictAddressFamilies', 'RestrictNamespaces', 'MemoryDenyWriteExecute', 'RestrictRealtime', 'RestrictSUIDSGID', 'LockPersonality', 'Personality', 'ProtectKernelLogs', 'ProtectClock', 'PrivateDevices', 'AppArmorProfile', 'SELinuxContext', 'SmackProcessLabel', 'CapabilityBoundingSet', 'AmbientCapabilities', 'SecureBits', 'RestrictFileSystems', 'InaccessiblePaths', 'ReadOnlyPaths', 'ReadWritePaths', 'BindPaths', 'BindReadOnlyPaths', 'RuntimeDirectory', 'RuntimeDirectoryMode')
RECEIVER_DYNAMIC_PROPERTIES = ('MainPID', 'ExecMainPID', 'ExecMainStartTimestampMonotonic', 'InvocationID', 'ControlGroup', 'ActiveState', 'SubState', 'ExecStartEx')
RECEIVER_OMITTED_ARRAYS = frozenset(('ExecStartPre', 'ExecStartPost', 'ExecCondition', 'EnvironmentFiles', 'BindPaths', 'BindReadOnlyPaths'))
RECEIVER_SYSTEMCTL_ARGV = ['/usr/bin/systemctl', '--system', '--no-pager', '--full', '--all', '--property=' + ','.join(RECEIVER_STATIC_PROPERTIES + RECEIVER_DYNAMIC_PROPERTIES), 'show', '--', 'gaia-cold-recovery-bootstrap.service']
RECEIVER_UNIT_SEARCH_ROOTS = ('/etc/systemd/system.control', '/run/systemd/system.control', '/run/systemd/transient', '/run/systemd/generator.early', '/etc/systemd/system', '/etc/systemd/system.attached', '/run/systemd/system', '/run/systemd/system.attached', '/run/systemd/generator', '/usr/local/lib/systemd/system', '/usr/lib/systemd/system', '/run/systemd/generator.late')
RECEIVER_MANAGER_ROOTS = ('/etc/systemd', '/run/systemd', '/usr/local/lib/systemd', '/usr/lib/systemd')


def require_original_receiver_config_coverage(configuration):
    files = {row['path']: row for row in configuration['files']}
    directories = {row['path']: row for row in configuration['directories']}
    require(len(files) == len(configuration['files']) and len(directories) == len(configuration['directories']) and (not set(files) & set(directories)), 'Distinct complete launch config roles required')

    def directory(path, unit):
        if path in directories:
            require(not unit or directories[path]['entries'] == [], 'Fixed receiver admits no unit drop-in files')
        else:
            row = files.get(path)
            require(row is not None and row['role'] == 'manager-dropin' and (row['present'] is False) and (row['bytes'] == 0) and (row['sha256'] is None), 'Explicit qualified absence of config search directory required')
    for root in RECEIVER_MANAGER_ROOTS:
        require(root + '/system.conf' in files and files[root + '/system.conf']['role'] == 'manager-main', 'Every supported manager main-file candidate must be explicitly qualified')
        directory(root + '/system.conf.d', False)
    names = ('service.d', 'gaia-.service.d', 'gaia-cold-.service.d', 'gaia-cold-recovery-.service.d', 'gaia-cold-recovery-bootstrap.service.d')
    for root in RECEIVER_UNIT_SEARCH_ROOTS:
        path = root + '/gaia-cold-recovery-bootstrap.service'
        require(path in files and (path == FIXED_UNIT or files[path]['present'] is False), 'Unknown alternate/transient/generated unit candidate refused')
        for name in names:
            directory(root + '/' + name, True)
    for parent in configuration['directories']:
        if parent['path'].endswith('/system.conf.d'):
            for entry in parent['entries']:
                if entry['name'].endswith('.conf'):
                    path = parent['path'] + '/' + entry['name']
                    require(entry['kind'] == 'regular' and path in files and files[path]['present'], 'Every effective manager drop-in must join actual qualified bytes')


def parse_original_receiver_properties(raw, expected):
    """Parse ONLY the pinned systemd255 native property printer, not unit syntax.

    Explicitly qualified omitted empty arrays are its native representation;
    no unknown or missing property is silently interpreted as a default.
    """
    require(type(raw) is bytes and 0 < len(raw) <= 65536 and raw.endswith(b'\n') and (b'\r' not in raw) and (b'\x00' not in raw), 'Complete bounded native systemctl output required')
    require(type(expected) is list and len(expected) == len(RECEIVER_STATIC_PROPERTIES), 'Exact static property membership required')
    actual = {}
    for line in raw.decode('utf-8', 'strict').splitlines():
        require('=' in line, 'Native property line required')
        name, value = line.split('=', 1)
        require(name in RECEIVER_STATIC_PROPERTIES + RECEIVER_DYNAMIC_PROPERTIES and name not in actual and (len(value.encode('utf-8')) <= 4096), 'Unknown, duplicate or oversized native property')
        actual[name] = value
    rows = []
    for name, row in zip(RECEIVER_STATIC_PROPERTIES, expected):
        exact_dict(row, ('name', 'representation', 'value'))
        require(row['name'] == name, 'Original property order differs')
        if row['representation'] == 'omitted-empty-native':
            require(name in RECEIVER_OMITTED_ARRAYS and row['value'] is None and (name not in actual), 'Only the qualified known-empty native array may omit output')
        else:
            require(row['representation'] == 'line' and type(row['value']) is str and (name in actual) and (actual[name] == row['value']), 'Actual effective property differs from independent qualification')
        rows.append(dict(row))
    require(all((name in actual for name in RECEIVER_DYNAMIC_PROPERTIES)), 'Complete original invocation properties required')
    fixed = {row['name']: row['value'] for row in rows}
    require(fixed['Id'] == 'gaia-cold-recovery-bootstrap.service' and fixed['LoadState'] == 'loaded' and (fixed['FragmentPath'] == FIXED_UNIT) and (fixed['SourcePath'] == fixed['DropInPaths'] == '') and (fixed['Transient'] == fixed['NeedDaemonReload'] == 'no') and (fixed['Type'] == 'exec') and (fixed['NoNewPrivileges'] == fixed['ProtectKernelTunables'] == fixed['ProtectKernelModules'] == 'yes') and (fixed['SystemCallArchitectures'] == 'native') and (fixed['SystemCallFilter'] == '~'), 'Independent property data cannot weaken the unchanged hardened unit')
    return (rows, {name: actual[name] for name in RECEIVER_DYNAMIC_PROPERTIES})


def original_receiver_task(text, expected_pid):
    require(type(text) is str and len(text.encode('utf-8')) <= 65536 and text.endswith('\n'), 'Complete original task stat required')
    end = text.rfind(') ')
    require(end > 0 and text.split(' ', 1)[0] == str(expected_pid), 'Original task PID differs')
    fields = text[end + 2:].split()
    require(len(fields) >= 22 and re.fullmatch('(?:0|[1-9][0-9]*)', fields[1]) and re.fullmatch('[1-9][0-9]*', fields[19]), 'Original task parent/start required')
    return {'pid': expected_pid, 'ppid': int(fields[1]), 'startTimeTicks': fields[19]}


def original_receiver_kernel_bytes(owner, path, maximum):
    original = owner.open(path, os.O_RDONLY)
    raw = bytearray()
    while True:
        owner.live()
        block = os.read(original['fd'], min(65536, maximum + 1 - len(raw)))
        if not block:
            break
        raw.extend(block)
        require(len(raw) <= maximum, 'Original launch kernel metadata cap exceeded')
    owner.close(original)
    return bytes(raw)


def original_receiver_file_digest(owner, original, expected):
    recheck(original)
    before = os.fstat(original['fd'])
    require(before.st_size == expected['bytes'], 'Original qualified file length changed')
    result, offset = (hashlib.sha256(), 0)
    while offset < before.st_size:
        owner.live()
        raw = os.pread(original['fd'], min(65536, before.st_size - offset), offset)
        require(raw, 'Original qualified executable/config file truncated')
        result.update(raw)
        offset += len(raw)
    require(not os.pread(original['fd'], 1, offset) and identity(os.fstat(original['fd'])) == identity(before), 'Original qualified file EOF/native identity changed')
    recheck(original)
    return result.hexdigest()


class OriginalReceiverLaunch:
    """Actual clean PID1 launch proof retained by this original root parent.

    The serialized observation is a reference under this lifetime, never a
    public capability. No ptrace/filter dump or filter installation occurs.
    """

    def __init__(self, binding, qualification, qualifier_file, receiver):
        require(type(binding) is OriginalGuestBinding and qualifier_file in binding.owner.files, 'SAME private guest binding and actual qualifier FD required')
        require(os.getuid() == os.geteuid() == os.getgid() == os.getegid() == 0, 'Original fixed root receiver actor required')
        require(qualification.get('version') == 2 and qualification.get('profile') == 'gaia-original-service-native-permission-qualification-v2', 'Hardened receiver requires explicit v2; historical v1 is not promoted')
        self.binding, self.owner, self.qualification = (binding, binding.owner, qualification)
        self.qualifier_file, self.receiver = (qualifier_file, receiver)
        self.qualified = exact_dict(qualification['receiverLaunch'], ('version', 'profile', 'purpose', 'cleanReceiverProfileSha256', 'kernel', 'files', 'configuration', 'expectedUnitProperties', 'manager', 'expectedReceiverFilters'))
        self.files, self.config_files, self.config_dirs, self.observations = ([], [], [], [])
        self.snapshot = self.systemctl = None
        self.owner.preparations.append(self)
        q = self.qualified
        require(q['version'] == 1 and q['profile'] == 'gaia-clean-systemd255-native-deny-v1' and (q['purpose'] == binding.context['purpose'] == receiver['purpose']) and (q['cleanReceiverProfileSha256'] == receiver['sha256'] == qualification['cleanReceiverProfileSha256']) and (qualification['seccomp'] == {'sourceMode': 0, 'sourceFilters': 0, 'receiverMode': 2, 'receiverFilters': q['expectedReceiverFilters']}) and (type(q['expectedReceiverFilters']) is int) and (q['expectedReceiverFilters'] > 0), 'Same independently selected receiver/source0 qualification required')
        exact_dict(q['kernel'], ('architecture', 'release', 'version', 'notesSha256', 'commandLineSha256'))
        manager = exact_dict(q['manager'], ('systemdVersion', 'pid1CommandLineSha256', 'globalSystemCallArchitectures'))
        require(re.match('^255(?:[ .-]|$)', manager['systemdVersion']) is not None and manager['globalSystemCallArchitectures'] == [], 'Only the qualified255/no-global-filter launch is supported')
        require(type(q['files']) is list and 1 <= len(q['files']) <= 512, 'Complete qualified executable closure required')
        prior, roles = (None, {})
        for row in q['files']:
            exact_dict(row, ('role', 'path', 'bytes', 'sha256'))
            require(row['role'] in ('kernel-boot', 'kernel-config', 'pid1', 'systemd-executor', 'libseccomp', 'systemctl', 'loader', 'shared-library') and type(row['bytes']) is int and (row['bytes'] > 0), 'Closed nonempty executable closure role required')
            path = original_normal_absolute(row['path'])
            require(prior is None or prior < path.encode('utf-8'), 'Unique bytewise executable closure order required')
            prior = path.encode('utf-8')
            original = protected_file(self.owner, path, row['sha256'], row['bytes'], row['role'] in ('pid1', 'systemd-executor', 'systemctl'))
            require(original['stat'].st_size == row['bytes'], 'Original executable closure length differs')
            self.files.append({'expected': row, 'original': original})
            roles.setdefault(row['role'], []).append(original)
        require(all((name in roles for name in ('kernel-boot', 'kernel-config', 'pid1', 'libseccomp', 'systemctl'))) and len(roles['pid1']) == len(roles['systemctl']) == 1 and (roles['systemctl'][0]['path'] == '/usr/bin/systemctl'), 'Fixed clean launch executables missing/aliased')
        self.pid1_file, self.systemctl = (roles['pid1'][0], roles['systemctl'][0])
        config = exact_dict(q['configuration'], ('files', 'directories'))
        require(type(config['files']) is list and 1 <= len(config['files']) <= 128 and (type(config['directories']) is list) and (len(config['directories']) <= 128), 'Bounded complete launch config closure required')
        require_original_receiver_config_coverage(config)
        units, prior = ([], None)
        for row in config['files']:
            exact_dict(row, ('role', 'path', 'present', 'bytes', 'sha256'))
            path = original_normal_absolute(row['path'])
            require(row['role'] in ('bootstrap-unit', 'manager-main', 'manager-dropin') and type(row['present']) is bool and (prior is None or prior < path.encode('utf-8')), 'Exact qualified config file membership required')
            prior = path.encode('utf-8')
            original = None
            if row['present']:
                require(type(row['bytes']) is int and row['bytes'] > 0, 'Complete original config bytes required')
                original = protected_file(self.owner, path, row['sha256'], row['bytes'])
                require(original['stat'].st_size == row['bytes'], 'Original config length differs')
            else:
                require(row['bytes'] == 0 and row['sha256'] is None and (not os.path.lexists(path)), 'Exact independent config absence required')
            self.config_files.append({'expected': row, 'original': original})
            if row['role'] == 'bootstrap-unit':
                units.append(row)
        require(len(units) == 1 and units[0]['path'] == FIXED_UNIT and units[0]['present'] and (units[0]['sha256'] == binding.profile.profile['guestBootstrap']['bootstrap']['unitSha256']), 'Unchanged enrolled whole bootstrap unit required')
        prior = None
        for row in config['directories']:
            exact_dict(row, ('path', 'entries'))
            path = original_normal_absolute(row['path'])
            require(prior is None or prior < path.encode('utf-8'), 'Unique qualified config directory order required')
            prior = path.encode('utf-8')
            original = self.owner.open(path, os.O_RDONLY | os.O_DIRECTORY)
            info = original['stat']
            require(os.path.realpath(path) == path and stat.S_ISDIR(info.st_mode) and (info.st_uid == 0) and (not info.st_mode & 18), 'Protected canonical launch config directory required')
            self.config_dirs.append({'expected': row, 'original': original})
        self.initial_task = original_receiver_task(kernel_text(self.owner, '/proc/self/stat', 65536), os.getpid())
        require(self.initial_task['ppid'] == 1, 'Direct original PID1-owned bootstrap launch required')
        self.pid1_task = original_receiver_task(kernel_text(self.owner, '/proc/1/stat', 65536), 1)
        self.observe()

    def _assert_files(self):
        for row in self.files + self.config_files:
            expected, original = (row['expected'], row['original'])
            if original is None:
                require(not os.path.lexists(expected['path']), 'Original qualified absence changed')
            else:
                recheck(original)
                require(original_receiver_file_digest(self.owner, original, expected) == expected['sha256'], 'Original launch closure bytes changed')
        for row in self.config_dirs:
            original, expected = (row['original'], row['expected'])
            info = os.fstat(original['fd'])
            require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and (not info.st_mode & 18) and (identity(info) == identity(original['stat']) == identity(os.lstat(expected['path']))), 'Original launch directory identity changed')
            actual = []
            for name in sorted(os.listdir(original['fd']), key=lambda x: x.encode('utf-8')):
                require(len(actual) < 512 and name not in ('.', '..') and (len(name.encode('utf-8')) <= 255), 'Bounded config membership required')
                child = os.stat(name, dir_fd=original['fd'], follow_symlinks=False)
                require(stat.S_ISREG(child.st_mode) or stat.S_ISDIR(child.st_mode), 'Unknown/symlink/special config member refused')
                actual.append({'name': name, 'kind': 'regular' if stat.S_ISREG(child.st_mode) else 'directory'})
            require(actual == expected['entries'] and (not expected['path'].endswith('/gaia-cold-recovery-bootstrap.service.d') or not actual), 'Complete qualified config membership/drop-in policy changed')

    def _kernel(self):
        q = self.qualified
        value = {'architecture': platform.machine(), 'release': platform.release(), 'version': platform.version(), 'notesSha256': hashlib.sha256(original_receiver_kernel_bytes(self.owner, '/sys/kernel/notes', 1048576)).hexdigest(), 'commandLineSha256': hashlib.sha256(original_receiver_kernel_bytes(self.owner, '/proc/cmdline', 65536)).hexdigest()}
        require(value == q['kernel'] and value['architecture'] == 'x86_64', 'Actual independently qualified running clean kernel differs')
        boot = kernel_text(self.owner, '/proc/sys/kernel/random/boot_id', 64).strip()
        canonical_uuid(boot)
        return (value, boot)

    def _processes(self):
        current = original_receiver_task(kernel_text(self.owner, '/proc/self/stat', 65536), os.getpid())
        pid1 = original_receiver_task(kernel_text(self.owner, '/proc/1/stat', 65536), 1)
        require(current == self.initial_task and pid1 == self.pid1_task and (current['ppid'] == 1), 'Original PID1/bootstrap task ancestry/start changed')
        require(os.readlink('/proc/1/exe') == self.pid1_file['path'] and identity(os.stat('/proc/1/exe')) == identity(os.fstat(self.pid1_file['fd'])), 'Actual PID1 executable differs')
        require(os.readlink('/proc/self/exe') == self.binding.profile.python['path'] and identity(os.stat('/proc/self/exe')) == identity(os.fstat(self.binding.profile.python['fd'])), 'Actual original bootstrap interpreter differs')
        command = original_receiver_kernel_bytes(self.owner, '/proc/self/cmdline', 65536)
        require(command == b'\x00'.join((x.encode() for x in (FIXED_PYTHON, '-I', '-S', '-B', FIXED_SOURCE, '--cold-control-once'))) + b'\x00', 'Original bootstrap argv differs from genuine fixed systemd entry')
        pid1_command = original_receiver_kernel_bytes(self.owner, '/proc/1/cmdline', 65536)
        require(hashlib.sha256(pid1_command).hexdigest() == self.qualified['manager']['pid1CommandLineSha256'], 'Actual PID1 command differs')
        for pid in (1, os.getpid()):
            status = kernel_text(self.owner, PROC_ROOT + str(pid) + '/status', 65536)
            fields = {}
            for line in status.splitlines():
                if ':' in line:
                    name, value = line.split(':', 1)
                    if name in ('TracerPid', 'Seccomp', 'Seccomp_filters'):
                        require(name not in fields and re.fullmatch('[0-9]+', value.strip()), 'Complete kernel launch status required')
                        fields[name] = int(value.strip())
            require(set(fields) == {'TracerPid', 'Seccomp', 'Seccomp_filters'} and fields['TracerPid'] == 0, 'Unknown/traced launch actor refused')
            require((fields['Seccomp'], fields['Seccomp_filters']) == ((0, 0) if pid == 1 else (2, self.qualified['expectedReceiverFilters'])), 'Ambient/unknown inherited filter policy refused')
        cgroup = kernel_text(self.owner, '/proc/self/cgroup', 65536)
        require(cgroup == '0::/system.slice/gaia-cold-recovery-bootstrap.service\n', 'Actual original fixed unit cgroup required')
        return (current, pid1, command, pid1_command, cgroup[3:-1])

    def _mapped_closure(self):
        allowed = {row['expected']['path']: row['original'] for row in self.files}
        allowed.update({file['path']: file for file in self.binding.profile.held})
        for pid in (1, os.getpid()):
            maps = kernel_text(self.owner, PROC_ROOT + str(pid) + '/maps', 1048576)
            for line in maps.splitlines():
                fields = line.split(None, 5)
                require(len(fields) >= 5, 'Complete original executable map required')
                if 'x' not in fields[1]:
                    continue
                require(len(fields) == 6, 'Anonymous executable mapping is outside this clean receiver profile')
                path = fields[5]
                if path in ('[vdso]', '[vsyscall]'):
                    continue
                require(path in allowed and (not path.endswith(' (deleted)')), 'Unknown mapped clean executable/library refused')
                original = allowed[path]
                recheck(original)
                info = os.fstat(original['fd'])
                device = fields[3].split(':')
                require(len(device) == 2 and all((re.fullmatch('[0-9a-fA-F]+', x) for x in device)) and fields[4].isdecimal() and (int(fields[4]) == info.st_ino) and ((int(device[0], 16), int(device[1], 16)) == (os.major(info.st_dev), os.minor(info.st_dev))), 'Mapped original executable native inode/device differs')

    def observe(self):
        self.owner.live()
        self.binding.assert_original()
        recheck(self.qualifier_file)
        require(original_typed_private_json(held_bytes(self.qualifier_file, 65536)) == self.qualification, 'Original protected qualification DATA changed')
        self._assert_files()
        kernel, boot = self._kernel()
        current, pid1, command, pid1_command, cgroup = self._processes()
        self._mapped_closure()
        require(len(self.observations) < 128, 'Fixed receiver observation lifetime cap exceeded')
        ensure_original_recovery_logs(self.owner)
        ordinal = len(self.observations)
        record = {'entered': True, 'returned': False, 'child': None, 'receipt': None}
        self.observations.append(record)
        child = OriginalEngineChild(self.owner, 'receiver-launch', self.systemctl, list(RECEIVER_SYSTEMCTL_ARGV), 0, 0, observation_ordinal=ordinal)
        record['child'] = child
        child.write_input(b'', final=True)
        record['receipt'] = child.wait_natural()
        require(child.logs['stderr']['bytes'] == 0, 'Original receiver observation stderr refused')
        raw = held_bytes(child.logs['stdout']['reader'], 65536)
        rows, dynamic = parse_original_receiver_properties(raw, self.qualified['expectedUnitProperties'])
        require(dynamic['MainPID'] == dynamic['ExecMainPID'] == str(os.getpid()) and re.fullmatch('[1-9][0-9]*', dynamic['ExecMainStartTimestampMonotonic']) and re.fullmatch('[0-9a-f]{32}', dynamic['InvocationID']) and (dynamic['ControlGroup'] == cgroup) and (dynamic['ActiveState'] == 'active') and (dynamic['SubState'] == 'running'), 'Actual original live PID1 invocation differs')
        prefix = '{ path=' + FIXED_PYTHON + ' ; argv[]=' + ' '.join((FIXED_PYTHON, '-I', '-S', '-B', FIXED_SOURCE, '--cold-control-once')) + ' ; flags= ; start_time=['
        require(dynamic['ExecStartEx'].startswith(prefix) and re.fullmatch(re.escape(prefix) + '[^\\]\\r\\n]{1,256}\\] ; stop_time=\\[[^\\]\\r\\n]{1,256}\\] ; pid=' + str(os.getpid()) + ' ; code=[^ ;\\r\\n]{1,32} ; status=0(?:/[^ ;\\r\\n]{1,32})? \\}', dynamic['ExecStartEx']), 'Only SAME fixed non-prefixed original ExecStartEx is supported')
        self._assert_files()
        require(self._kernel() == (kernel, boot) and self._processes() == (current, pid1, command, pid1_command, cgroup), 'Original launch changed across the actual observation child')
        record['returned'] = True
        snapshot = {'version': 1, 'profile': 'gaia-original-clean-systemd-launch-v1', 'qualificationSha256': self.qualifier_file['sha256'], 'cleanReceiverProfileSha256': self.receiver['sha256'], 'bootId': boot, 'kernel': kernel, 'pid1': {'pid': 1, 'startTimeTicks': pid1['startTimeTicks'], 'executableSha256': self.pid1_file['sha256'], 'commandLineSha256': hashlib.sha256(pid1_command).hexdigest()}, 'bootstrap': {'pid': os.getpid(), 'startTimeTicks': current['startTimeTicks'], 'invocationId': dynamic['InvocationID'], 'controlGroup': cgroup, 'executableSha256': self.binding.profile.python['sha256'], 'commandLineSha256': hashlib.sha256(command).hexdigest()}, 'configurationSha256': hashlib.sha256(canonical(self.qualified['configuration'])).hexdigest(), 'executableClosureSha256': hashlib.sha256(canonical(self.qualified['files'])).hexdigest(), 'effectiveUnitPropertiesSha256': hashlib.sha256(canonical(rows)).hexdigest(), 'observation': {'stdoutBytes': len(raw), 'stdoutSha256': hashlib.sha256(raw).hexdigest(), 'childReceiptSha256': hashlib.sha256(canonical(record['receipt'])).hexdigest()}, 'seccomp': {'mode': 2, 'filters': self.qualified['expectedReceiverFilters']}}
        if self.snapshot is not None:
            require(all((snapshot[key] == self.snapshot[key] for key in snapshot if key != 'observation')), 'Original trusted launch context changed')
        self.snapshot = snapshot
        self.owner.live()
        return snapshot


def original_native_credential_state(owner):
    text = kernel_text(owner, '/proc/self/status', 65536)
    fields = {}
    for line in text.splitlines():
        if ':' not in line:
            continue
        name, value = line.split(':', 1)
        if name in ('Uid', 'Gid', 'Groups', 'CapInh', 'CapPrm', 'CapEff', 'CapAmb', 'NoNewPrivs', 'Seccomp', 'Seccomp_filters'):
            require(name not in fields, 'Duplicate actual kernel credential field')
            fields[name] = value.strip()
    required = {'Uid', 'Gid', 'Groups', 'CapInh', 'CapPrm', 'CapEff', 'CapAmb', 'NoNewPrivs', 'Seccomp', 'Seccomp_filters'}
    require(set(fields) == required, 'Complete actual kernel credential state required')
    result = {}
    for name in ('Uid', 'Gid', 'Groups'):
        words = fields[name].split()
        require(all((re.fullmatch('(?:0|[1-9][0-9]*)', value) and int(value) <= 4294967295 for value in words)), 'Canonical actual kernel credential integer required')
        result[name] = [int(value) for value in words]
    require(len(result['Uid']) == len(result['Gid']) == 4, 'Actual real/effective/saved/fs credential vectors required')
    for name in ('CapInh', 'CapPrm', 'CapEff', 'CapAmb'):
        require(re.fullmatch('[0-9a-fA-F]{16}', fields[name]), 'Actual full native capability width required')
        result[name] = fields[name].lower()
    for name in ('NoNewPrivs', 'Seccomp', 'Seccomp_filters'):
        require(re.fullmatch('(?:0|[1-9][0-9]*)', fields[name]), 'Actual native security integer required')
        result[name] = int(fields[name])
    return result
_original_normal_receiver_children = {}


def accept_original_receiver_launch(owner, channel, descriptor, observed, qualification):
    require(type(owner) is Custody and type(channel) is OriginalNormalConfigurationChannel and (channel.owner is owner) and (channel.sent == channel.received == 1) and (len(channel.records) == 1) and (descriptor in owner.files) and (fcntl.fcntl(descriptor['fd'], fcntl.F_GETFL) & os.O_ACCMODE == os.O_RDONLY) and (os.fstat(descriptor['fd']).st_uid == 0) and (os.fstat(descriptor['fd']).st_mode == 33024) and (owner not in _original_normal_receiver_children), 'Actual once-only original view channel/readonly sealed descriptor required')
    launch = exact_dict(observed['receiverLaunch'], ('version', 'profile', 'qualificationSha256', 'cleanReceiverProfileSha256', 'bootId', 'kernel', 'pid1', 'bootstrap', 'configurationSha256', 'executableClosureSha256', 'effectiveUnitPropertiesSha256', 'observation', 'seccomp'))
    q = qualification['receiverLaunch']
    require(observed['version'] == 2 and observed['profile'] == 'gaia-original-normal-configuration-child-v2' and (qualification['version'] == 2) and (launch['version'] == 1) and (launch['profile'] == 'gaia-original-clean-systemd-launch-v1') and (launch['qualificationSha256'] == observed['credentialQualification']['sha256']) and (launch['cleanReceiverProfileSha256'] == q['cleanReceiverProfileSha256'] == observed['cleanReceiverProfile']['sha256']) and (launch['kernel'] == q['kernel']) and (launch['bootId'] == kernel_text(owner, '/proc/sys/kernel/random/boot_id', 64).strip()) and (launch['configurationSha256'] == hashlib.sha256(canonical(q['configuration'])).hexdigest()) and (launch['executableClosureSha256'] == hashlib.sha256(canonical(q['files'])).hexdigest()) and (launch['effectiveUnitPropertiesSha256'] == hashlib.sha256(canonical(q['expectedUnitProperties'])).hexdigest()) and (launch['seccomp'] == {'mode': 2, 'filters': q['expectedReceiverFilters']}), 'SAME independently qualified exact original receiver launch required')
    parent = exact_dict(launch['bootstrap'], ('pid', 'startTimeTicks', 'invocationId', 'controlGroup', 'executableSha256', 'commandLineSha256'))
    actual = original_receiver_task(kernel_text(owner, PROC_ROOT + str(os.getppid()) + '/stat', 65536), os.getppid())
    peer = struct.unpack('3i', channel.records[0]['socket'].getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    require(parent['pid'] == os.getppid() == peer[0] and peer[1:] == (0, 0) and (actual['ppid'] == 1) and (actual['startTimeTicks'] == parent['startTimeTicks']) and (kernel_text(owner, '/proc/self/cgroup', 65536) == '0::' + parent['controlGroup'] + '\n') and re.fullmatch('[0-9a-f]{32}', parent['invocationId']), 'Actual same root-parent task/start/unit/socket peer must bind sealed original launch')
    _original_normal_receiver_children[owner] = {'qualification': qualification, 'launch': launch, 'channel': channel, 'descriptor': descriptor}


def require_original_credential_state(state, qualification, dropped, owner=None):
    credentials = qualification['credentials']
    if qualification.get('version') == 1:
        require(state['Seccomp'] == state['Seccomp_filters'] == 0, 'Actual historical native no-filter profile required')
    else:
        received = _original_normal_receiver_children.get(owner)
        require(qualification.get('version') == 2 and received is not None and (received['qualification'] is qualification) and (received['launch']['seccomp'] == {'mode': state['Seccomp'], 'filters': state['Seccomp_filters']}) and (state['Seccomp'] == 2), 'Actual inherited mode/count requires SAME original sealed launch custody')
    if dropped:
        require(state['Uid'] == [credentials['uid']] * 4 and state['Gid'] == [credentials['gid']] * 4 and (state['Groups'] == credentials['rawSupplementaryGroups']) and all((state[name] == '0000000000000000' for name in ('CapInh', 'CapPrm', 'CapEff', 'CapAmb'))) and (state['NoNewPrivs'] == 1), 'SAME real native nonroot credentials/raw groups/cap0/nnp required')
    else:
        require(state['Uid'] == state['Gid'] == [0] * 4, 'Original root-only native view preparation actor required')


def original_normal_absolute(value):
    require(type(value) is str and 0 < len(value.encode('utf-8')) <= 4096 and value.startswith('/') and ('\\' not in value) and (not any((ord(c) < 32 or ord(c) == 127 for c in value))) and (value == '/' or all((part not in ('', '.', '..') for part in value[1:].split('/')))), 'Canonical original normal-configuration path required')
    return value


def original_normal_xattrs(original):
    names = os.listxattr(original['fd'])
    require(len(names) == len(set(names)), 'Duplicate actual native xattr name')
    rows = []
    for name in sorted(names, key=lambda item: item.encode('utf-8')):
        require(type(name) is str and 0 < len(name.encode('utf-8')) <= 255 and ('\x00' not in name), 'Exact actual native xattr name required')
        data = os.getxattr(original['fd'], name)
        require(len(data) <= 65536, 'Original native xattr exceeds fixed per-inode bound')
        rows.append({'name': name, 'bytes': len(data), 'valueBase64': base64.b64encode(data).decode('ascii')})
    return rows


def original_open_selected_directory(owner, root, relative):
    require(root in owner.files and root['returned'] and (not root['closeEntered']) and stat.S_ISDIR(os.fstat(root['fd']).st_mode), 'Original selected root FD required')
    if relative == '':
        return root
    relative_path(relative)
    current = root
    for part in relative.split('/'):
        child = owner.open(PROC_SELF_FD + str(current['fd']) + '/' + part, os.O_RDONLY | os.O_DIRECTORY)
        require(stat.S_ISDIR(child['stat'].st_mode), 'Actual selected ancestor directory required')
        if current is not root:
            owner.close(current)
        current = child
    return current


def original_normal_mount_rows(owner, child=None):
    if child is not None:
        require(type(child) is OriginalEngineChild and child.owner is owner and (child.role == 'normal-configuration'), 'SAME original fixed normal child required before kernel mount observation')
        child.assert_running()
    text = kernel_text(owner, PROC_ROOT + ('self' if child is None else str(child.process.pid)) + '/mountinfo', 1048576)
    if child is not None:
        child.assert_running()
    result = []

    def path(value):
        value = re.sub('\\\\(040|011|012|134)', lambda match: chr(int(match.group(1), 8)), value)
        require('\\' not in value and value.startswith('/'), 'Unknown actual mount-path escaping')
        return value
    for line in text.splitlines():
        require(len(result) < 4096 and line.count(' - ') == 1, 'Complete bounded native mount inventory required')
        first, second = line.split(' - ')
        fields, tail = (first.split(' '), second.split(' '))
        require(len(fields) >= 6 and len(tail) == 3 and re.fullmatch('[1-9][0-9]*', fields[0]) and re.fullmatch('[0-9]+:[0-9]+', fields[2]), 'Actual native mount fields required')
        result.append({'id': fields[0], 'device': fields[2], 'root': path(fields[3]), 'path': path(fields[4]), 'options': fields[5].split(','), 'optional': fields[6:], 'filesystem': tail[0]})
    return result


class OriginalNormalReadonlyView:
    """One actual child-only source-Q view, real original DAC/ACL/xattrs.

    No directory is created/chmodded/chowned to imitate source permissions.
    Separately derived NEW R carrier ancestors deliberately require their own
    actual owned loan and branch; they cannot reuse this original-H recipe.
    """

    def __init__(self, owner, context, ancestor, source_namespace, roots, cwd):
        require(True, 'R requires distinct derived clean-root carrier/security loan')
        exact_dict(ancestor, ('version', 'profile', 'backendRecordSha256', 'sourceService', 'filesystemNamespace', 'viewPrefixes', 'rows'))
        require(ancestor['version'] == 1 and ancestor['profile'] == 'gaia-qualified-original-service-ancestor-context-v1' and (ancestor['filesystemNamespace'] == source_namespace), 'SAME independently qualified original source namespace/ancestors required')
        require(type(roots) is dict and 1 <= len(roots) <= 16 and (type(ancestor['viewPrefixes']) is list) and (1 <= len(ancestor['viewPrefixes']) <= 128), 'Finite complete actual root/prefix geometry required')
        self.owner, self.context, self.ancestor = (owner, context, ancestor)
        self.roots, self.cwd = (roots, original_normal_absolute(cwd))
        self.prefixes, self.rows = (ancestor['viewPrefixes'], ancestor['rows'])
        self.bindings, self.source_rows, self.clean_rows = ([], [], [])
        self.entered = self.returned = False
        self.before_namespace = self.namespace = None
        self.state = {'normalReadonlyView': self}
        owner.namespaces.append(self.state)
        expected, previous = ({'/'}, None)
        forbidden = ('/proc', '/sys', '/dev', '/home', '/root', '/run/user', '/run/gaia-recovery', '/opt/gaia/node', '/opt/gaia-recovery', '/opt/gaia/machine-publisher-tools')
        for row in self.prefixes:
            exact_dict(row, ('originalPrefix', 'rootOrdinal', 'relativePrefix', 'filesystemUuid'))
            path = original_normal_absolute(row['originalPrefix'])
            encoded = path.encode('utf-8')
            require(path != '/' and (previous is None or previous < encoded) and (not any((path == bad or path.startswith(bad + '/') or bad.startswith(path + '/') for bad in forbidden))), 'Unsafe or unordered original normal view prefix')
            require(not any((path.startswith(other['originalPrefix'] + '/') for other in self.prefixes if other is not row)), 'Overlapping original normal view prefixes')
            previous = encoded
            mapping = self.mapping(path)
            require((row['rootOrdinal'], row['relativePrefix'], row['filesystemUuid']) == mapping, 'Source view prefix detached from SAME original namespace')
            current = ''
            for part in path[1:].split('/'):
                current += '/' + part
                expected.add(current)
        names = sorted(expected, key=lambda item: item.encode('utf-8'))
        require(type(self.rows) is list and len(self.rows) == len(names), 'Complete exact original ancestor path union required')
        for row, name in zip(self.rows, names):
            exact_dict(row, ('path', 'rootOrdinal', 'relativePath', 'filesystemUuid', 'inode', 'mtimeNs', 'ctimeNs', 'uid', 'gid', 'mode', 'nlink', 'xattrs'))
            require(row['path'] == name and (row['rootOrdinal'], row['relativePath'], row['filesystemUuid']) == self.mapping(name) and (type(row['mode']) is int) and (0 <= row['mode'] <= 65535) and stat.S_ISDIR(row['mode']) and (type(row['nlink']) is int) and (row['nlink'] > 0), 'Exact full original directory security mapping required')
            for key in ('inode', 'mtimeNs', 'ctimeNs'):
                require(type(row[key]) is str and re.fullmatch('(?:0|[1-9][0-9]{0,29})', row[key]), 'Original native decimal identity required')
            for key in ('uid', 'gid'):
                require(type(row[key]) is int and 0 <= row[key] <= 4294967295, 'Original native principal required')
        require(any((self.cwd == row['originalPrefix'] or self.cwd.startswith(row['originalPrefix'] + '/') for row in self.prefixes)), 'Actual original cwd must be covered by complete readonly source view')
        self.assert_original_source()

    def mapping(self, path):
        candidates = [row for row in self.ancestor['filesystemNamespace']['bindings'] if row['originalPrefix'] == '/' or path == row['originalPrefix'] or path.startswith(row['originalPrefix'] + '/')]
        require(candidates, 'Uncaptured original source path')
        selected = max(candidates, key=lambda row: len(row['originalPrefix']))
        suffix = '' if path == selected['originalPrefix'] else path[1 if selected['originalPrefix'] == '/' else len(selected['originalPrefix']) + 1:]
        relative = '/'.join((part for part in (selected['relativePrefix'], suffix) if part))
        return (selected['rootOrdinal'], relative, selected['filesystemUuid'])

    def original_directory(self, row):
        root = self.roots.get(row['rootOrdinal'])
        require(type(root) is dict and root.get('filesystemUuid') == row['filesystemUuid'] and (root.get('file') in self.owner.files), 'SAME actual selected source root/UUID required')
        original = root['file']
        current = os.fstat(original['fd'])
        require(identity(current) == identity(original['stat']) and os.statvfs(PROC_SELF_FD + str(original['fd'])).f_flag & os.ST_RDONLY, 'Actual source root must remain SAME positively readonly mount')
        return original_open_selected_directory(self.owner, original, row['relativePath'])

    def check_security(self, original, row, source):
        before = os.fstat(original['fd'])
        require(stat.S_ISDIR(before.st_mode) and (before.st_uid, before.st_gid, before.st_mode) == (row['uid'], row['gid'], row['mode']) and (original_normal_xattrs(original) == row['xattrs']), 'Actual original directory DAC/ACL/xattrs differ; no permission emulation')
        if source:
            require((str(before.st_ino), str(before.st_mtime_ns), str(before.st_ctime_ns), before.st_nlink) == (row['inode'], row['mtimeNs'], row['ctimeNs'], row['nlink']), 'Source directory native identity differs from independent original observation')
        require(identity(os.fstat(original['fd'])) == identity(before), 'Actual directory changed while observing security')

    def assert_original_source(self):
        for row in self.rows:
            original = self.original_directory(row)
            self.check_security(original, row, True)
            if original is not self.roots[row['rootOrdinal']]['file']:
                self.owner.close(original)

    def enter_original(self):
        require(not self.entered and (not self.owner.children), 'Sole fresh native child view required')
        self.entered = True
        self.before_namespace = original_mount_namespace(self.owner)
        libc = ctypes.CDLL(None, use_errno=True)
        libc.unshare.argtypes = [ctypes.c_int]
        libc.unshare.restype = ctypes.c_int
        libc.mount.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_ulong, ctypes.c_char_p]
        libc.mount.restype = ctypes.c_int
        if libc.unshare(131072) != 0:
            self.owner.hold(OSError(ctypes.get_errno(), 'Original normal child unshare refused'))
        self.returned = True
        self.namespace = original_mount_namespace(self.owner)
        require(self.namespace['stat'].st_ino != self.before_namespace['stat'].st_ino, 'Actual new normal child mount namespace required')
        if libc.mount(None, b'/', None, 16384 | 262144, None) != 0:
            self.owner.hold(OSError(ctypes.get_errno(), 'Original normal child propagation isolation refused'))
        mounts = original_normal_mount_rows(self.owner)
        prefix_names = {row['originalPrefix'] for row in self.prefixes}
        for row in self.rows:
            if row['path'] in prefix_names:
                continue
            original = self.owner.open(row['path'], os.O_RDONLY | os.O_DIRECTORY)
            require(os.path.realpath(row['path']) == row['path'], 'Receiver ancestor is a symlink/alias')
            self.check_security(original, row, False)
            self.clean_rows.append((original, row))
        for prefix in self.prefixes:
            path = prefix['originalPrefix']
            require(not any((row['path'].startswith(path + '/') for row in mounts)), 'Nested receiver mount would be hidden')
            target = self.owner.open(path, os.O_RDONLY | os.O_DIRECTORY)
            require(os.path.realpath(path) == path and (not tuple(original_directory_names(self.owner, target))), 'Exact empty preexisting clean-image mountpoint required; no mkdir/chmod scaffold')
            source_row = next((row for row in self.rows if row['path'] == path))
            original = self.original_directory(source_row)
            self.check_security(original, source_row, True)
            state = {'path': path, 'source': original, 'target': target, 'bindEntered': True, 'bindReturned': False, 'readonlyEntered': False, 'readonlyReturned': False}
            self.bindings.append(state)
            if libc.mount((PROC_SELF_FD + str(original['fd'])).encode(), path.encode(), None, 4096, None) != 0:
                self.owner.hold(OSError(ctypes.get_errno(), 'Original source-prefix bind refused'))
            state['bindReturned'] = True
            state['readonlyEntered'] = True
            if libc.mount(None, path.encode(), None, 4096 | 32 | 1 | 2 | 4 | 8, None) != 0:
                self.owner.hold(OSError(ctypes.get_errno(), 'Original source-prefix readonly remount refused'))
            state['readonlyReturned'] = True
            mounted = self.owner.open(path, os.O_RDONLY | os.O_DIRECTORY)
            state['mounted'] = mounted
            actual = os.fstat(mounted['fd'])
            require((actual.st_dev, actual.st_ino) == (original['stat'].st_dev, original['stat'].st_ino) and os.statvfs(path).f_flag & os.ST_RDONLY, 'Actual readonly prefix is not SAME selected source subtree')
            self.check_security(mounted, source_row, True)
            observed = [row for row in original_normal_mount_rows(self.owner) if row['path'] == path]
            require(len(observed) == 1 and observed[0]['filesystem'] == 'ext4' and ({'ro', 'nosuid', 'nodev', 'noexec'} <= set(observed[0]['options'])), 'Actual native readonly/nosuid/nodev/noexec mount flags required')
        for original, row in self.clean_rows:
            self.check_security(original, row, False)
        return {'mountNamespaceId': os.readlink('/proc/self/ns/mnt'), 'cwd': self.cwd, 'bindings': [{'originalPrefix': row['path'], **{key: self.mapping(row['path'])[index] for index, key in enumerate(('rootOrdinal', 'relativePrefix', 'filesystemUuid'))}, 'dev': str(os.fstat(row['mounted']['fd']).st_dev), 'ino': str(os.fstat(row['mounted']['fd']).st_ino)} for row in self.bindings]}


def original_kernel_filesystem(original, expected_magic):
    require(type(expected_magic) is int and original['returned'] and (not original['closeEntered']), 'Original retained kernel file required')
    libc = ctypes.CDLL(None, use_errno=True)
    libc.fstatfs.argtypes = [ctypes.c_int, ctypes.c_void_p]
    libc.fstatfs.restype = ctypes.c_int
    value = ctypes.create_string_buffer(256)
    if libc.fstatfs(original['fd'], ctypes.byref(value)) != 0:
        raise OSError(ctypes.get_errno(), 'Original kernel filesystem query refused')
    require(ctypes.c_long.from_buffer(value).value == expected_magic, 'Original kernel file is on the wrong actual filesystem')


def original_kernel_fd_bytes(owner, original, maximum):
    require(original in owner.files and original['returned'] and (not original['closeEntered']) and stat.S_ISREG(os.fstat(original['fd']).st_mode), 'Actual retained kernel regular FD required')
    require(os.lseek(original['fd'], 0, os.SEEK_SET) == 0, 'Original kernel cursor reset refused')
    result = bytearray()
    while True:
        owner.live()
        raw = os.read(original['fd'], min(65536, maximum + 1 - len(result)))
        if not raw:
            break
        result.extend(raw)
        require(len(result) <= maximum, 'Original complete kernel bytes exceed fixed cap')
    return bytes(result)


def original_kernel_magic_open(owner, path, magic, directory=False):
    record = {'path': path, 'entered': True, 'returned': False, 'fd': None, 'closeEntered': False, 'closeReturned': False, 'noFd': False, 'kernelMagic': magic}
    owner.files.append(record)
    try:
        record['fd'] = os.open(path, os.O_RDONLY | os.O_CLOEXEC | (os.O_DIRECTORY if directory else 0))
        record['returned'] = True
        record['stat'] = os.fstat(record['fd'])
        require(record['stat'].st_uid == 0 and (stat.S_ISDIR(record['stat'].st_mode) if directory else stat.S_ISREG(record['stat'].st_mode)), 'Original kernel magic FD kind/owner differs')
        original_kernel_filesystem(record, magic)
        return record
    except BaseException as error:
        owner.hold(error)


class OriginalNormalAppArmorProfile:
    """Real original kernel policy FDs; never policy load or an LSM emulator.

    The approved source/receiver qualification remains an independent A input.
    These checks corroborate the SAME already-loaded receiver policy and its
    root namespace before/after the one actual child. Node separately checks
    the applied postexec label before loading any configuration module.
    """
    SECURITYFS, APPARMORFS = (1935894131, 1513908720)
    ROOT = '/sys/kernel/security/apparmor'

    def __init__(self, owner, qualification):
        self.owner, self.qualification = (owner, qualification)
        self.kind = qualification['lsm']['kind']
        self.held, self.links = ([], {})
        self.transition_entered = self.transition_returned = False
        owner.preparations.append({'normalAppArmorProfile': self})
        uname = os.uname()
        require(qualification['receiverKernel'] == {'release': uname.release, 'version': uname.version}, 'Actual qualified receiver kernel differs')
        require(kernel_text(owner, '/proc/self/attr/current', 1024) == 'unconfined\n', 'Native view preparation requires actual unconfined receiver parent, no stacked/namespaced profile')
        if self.kind == 'unconfined':
            exact_dict(qualification['lsm'], ('kind',))
            return
        selected = exact_dict(qualification['lsm'], ('kind', 'profileName', 'profileSha256', 'rawPolicySha256', 'rawPolicyAbi'))
        name = selected['profileName']
        require(self.kind == 'apparmor-enforce' and type(name) is str and (0 < len(name.encode('utf-8')) <= 255) and (not re.search('[\\s:&]', name)) and ('//' not in name) and (not any((ord(char) < 32 or ord(char) == 127 for char in name))), 'One exact enforcing root-namespace profile required')
        digest(selected['profileSha256'])
        digest(selected['rawPolicySha256'])
        require(type(selected['rawPolicyAbi']) is int and 0 <= selected['rawPolicyAbi'] <= 4294967295, 'Exact actual policy ABI required')
        self.security = owner.open(self.ROOT, os.O_RDONLY | os.O_DIRECTORY)
        self.held.append(self.security)
        original_kernel_filesystem(self.security, self.SECURITYFS)
        self.namespace = {}
        for key, expected in (('.stacked', b'no\n'), ('.ns_stacked', b'no\n'), ('.ns_level', b'0\n')):
            original = owner.open(self.ROOT + '/' + key, os.O_RDONLY)
            self.held.append(original)
            original_kernel_filesystem(original, self.SECURITYFS)
            require(original_kernel_fd_bytes(owner, original, 16) == expected, 'Actual root single AppArmor namespace required')
            self.namespace[key] = (original, expected)
        self.policy = original_kernel_magic_open(owner, self.ROOT + '/policy', self.APPARMORFS, True)
        self.held.append(self.policy)
        self.profiles = owner.open(self.ROOT + '/policy/profiles', os.O_RDONLY | os.O_DIRECTORY)
        self.held.append(self.profiles)
        original_kernel_filesystem(self.profiles, self.APPARMORFS)
        matches = []
        for index, (entry, inode, kind) in enumerate(original_directory_names(owner, self.profiles)):
            require(index < 4096 and kind == 4, 'Bounded actual immediate AppArmor profile directories required')
            directory = owner.open(self.ROOT + '/policy/profiles/' + entry, os.O_RDONLY | os.O_DIRECTORY)
            original_kernel_filesystem(directory, self.APPARMORFS)
            require(directory['stat'].st_ino == inode, 'Original loaded policy directory changed')
            label = owner.open(directory['path'] + '/name', os.O_RDONLY)
            original_kernel_filesystem(label, self.APPARMORFS)
            actual = original_kernel_fd_bytes(owner, label, 256)
            if actual == name.encode('utf-8') + b'\n':
                matches.append((entry, directory, label))
            else:
                owner.close(label)
                owner.close(directory)
        require(len(matches) == 1, 'Exactly one actual already-loaded named profile required')
        self.entry, self.directory, self.name = matches[0]
        self.held.extend((self.directory, self.name))
        self.mode = owner.open(self.directory['path'] + '/mode', os.O_RDONLY)
        self.sha = owner.open(self.directory['path'] + '/sha256', os.O_RDONLY)
        self.held.extend((self.mode, self.sha))
        for original in (self.mode, self.sha):
            original_kernel_filesystem(original, self.APPARMORFS)
        load_id = None
        self.raw = {}
        for role, target_file in (('raw_sha256', 'sha256'), ('raw_abi', 'abi'), ('raw_data', 'raw_data')):
            path = self.directory['path'] + '/' + role
            before = os.lstat(path)
            require(stat.S_ISLNK(before.st_mode) and before.st_uid == 0, 'Only original AppArmorfs raw-policy link accepted')
            target = os.readlink(path)
            match = re.fullmatch('\\.\\./\\.\\./raw_data/([A-Za-z0-9_.-]{1,128})/' + target_file, target)
            require(match is not None and match.group(1) not in ('.', '..'), 'Raw link escapes SAME root policy namespace')
            if load_id is None:
                load_id = match.group(1)
            require(match.group(1) == load_id, 'Original raw-policy links refer to different load objects')
            self.links[role] = (path, target, before.st_dev, before.st_ino)
            original = original_kernel_magic_open(owner, path, self.APPARMORFS)
            self.held.append(original)
            self.raw[role] = original
        self.assert_original()

    def assert_original(self):
        require(kernel_text(self.owner, '/proc/self/attr/current', 1024) == 'unconfined\n', 'Original native policy observer parent acquired unexpected confinement')
        uname = os.uname()
        require(self.qualification['receiverKernel'] == {'release': uname.release, 'version': uname.version}, 'Actual receiver kernel changed')
        if self.kind == 'unconfined':
            require(kernel_text(self.owner, '/proc/self/attr/current', 1024) == 'unconfined\n', 'Unconfined profile unexpectedly changed')
            return
        for original in self.held:
            original_kernel_filesystem(original, original.get('kernelMagic', self.APPARMORFS) if original not in (self.security, *[value[0] for value in self.namespace.values()]) else self.SECURITYFS)
            named = os.stat(original['path'], follow_symlinks=True)
            actual = os.fstat(original['fd'])
            require((named.st_dev, named.st_ino, named.st_mode, named.st_uid) == (actual.st_dev, actual.st_ino, actual.st_mode, actual.st_uid), 'Actual current named original kernel policy FD changed')
        for original, expected in self.namespace.values():
            require(original_kernel_fd_bytes(self.owner, original, 16) == expected, 'AppArmor namespace/stack changed')
        for path, target, device, inode in self.links.values():
            info = os.lstat(path)
            require(stat.S_ISLNK(info.st_mode) and (info.st_dev, info.st_ino) == (device, inode) and (os.readlink(path) == target), 'Original current raw-policy load association changed')
        expected = self.qualification['lsm']
        require(original_kernel_fd_bytes(self.owner, self.name, 256) == expected['profileName'].encode('utf-8') + b'\n' and original_kernel_fd_bytes(self.owner, self.mode, 32) == b'enforce\n' and (original_kernel_fd_bytes(self.owner, self.sha, 65) == expected['profileSha256'].encode('ascii') + b'\n') and (original_kernel_fd_bytes(self.owner, self.raw['raw_sha256'], 65) == expected['rawPolicySha256'].encode('ascii') + b'\n') and (original_kernel_fd_bytes(self.owner, self.raw['raw_abi'], 16) == ('v' + str(expected['rawPolicyAbi']) + '\n').encode('ascii')) and (hashlib.sha256(original_kernel_fd_bytes(self.owner, self.raw['raw_data'], 16777216)).hexdigest() == expected['rawPolicySha256']), 'Actual same loaded profile/raw-policy bytes/hash/ABI differ from independent qualification')

    def select_original_on_exec(self):
        require(not self.transition_entered, 'Original child on-exec selection is once only')
        self.transition_entered = True
        self.assert_original()
        if self.kind == 'unconfined':
            self.transition_returned = True
            return
        original = self.owner.open('/proc/self/attr/exec', os.O_WRONLY)
        command = ('exec ' + self.qualification['lsm']['profileName']).encode('utf-8')
        require(os.write(original['fd'], command) == len(command), 'Original sole AppArmor on-exec write did not positively complete')
        self.owner.close(original)
        pending = kernel_text(self.owner, '/proc/self/attr/exec', 1024)
        require(pending == self.qualification['lsm']['profileName'] + ' (enforce)\n', 'Original exact pending profile differs; no fallback or current-label claim')
        self.transition_returned = True


def drop_original_normal_credentials(owner, qualification):
    """SAME fresh Python child only; no user namespace or group simulation."""
    owner.live()
    before = original_native_credential_state(owner)
    require_original_credential_state(before, qualification, False, owner)
    require(before['NoNewPrivs'] == 1, 'Original child must already inherit qualified nnp boundary')
    credentials = qualification['credentials']
    raw = credentials['rawSupplementaryGroups']
    require(type(raw) is list and len(raw) <= 65536 and (len(raw) == len(set(raw))) and all((type(value) is int and 0 <= value <= 4294967295 for value in raw)) and (type(credentials['uid']) is int) and (0 < credentials['uid'] <= 4294967295) and (credentials['uid'] == credentials['euid'] == credentials['fsuid']) and (type(credentials['gid']) is int) and (0 < credentials['gid'] <= 4294967295) and (credentials['gid'] == credentials['egid'] == credentials['fsgid']), 'Exact independent raw groups/equal nonroot native IDs required')
    state = {'normalCredentialTransition': True, 'groupsEntered': False, 'groupsReturned': False, 'gidEntered': False, 'gidReturned': False, 'uidEntered': False, 'uidReturned': False, 'capsEntered': False, 'capsReturned': False, 'nnpEntered': False, 'nnpReturned': False}
    owner.preparations.append(state)
    try:
        owner.live()
        state['groupsEntered'] = True
        os.setgroups(raw)
        state['groupsReturned'] = True
        require(os.getgroups() == raw, 'Actual raw supplementary vector differs; Node union is not setgroups input')
        owner.live()
        state['gidEntered'] = True
        os.setresgid(credentials['gid'], credentials['gid'], credentials['gid'])
        state['gidReturned'] = True
        owner.live()
        state['uidEntered'] = True
        os.setresuid(credentials['uid'], credentials['uid'], credentials['uid'])
        state['uidReturned'] = True

        class Header(ctypes.Structure):
            _fields_ = [('version', ctypes.c_uint32), ('pid', ctypes.c_int)]

        class Data(ctypes.Structure):
            _fields_ = [('effective', ctypes.c_uint32), ('permitted', ctypes.c_uint32), ('inheritable', ctypes.c_uint32)]
        header, data = (Header(537396514, 0), (Data * 2)())
        libc = ctypes.CDLL(None, use_errno=True)
        libc.capset.argtypes = [ctypes.POINTER(Header), ctypes.POINTER(Data)]
        libc.capset.restype = ctypes.c_int
        libc.prctl.restype = ctypes.c_int
        owner.live()
        state['capsEntered'] = True
        if libc.capset(ctypes.byref(header), data) != 0:
            owner.hold(OSError(ctypes.get_errno(), 'Original child cap0 transition refused'))
        if libc.prctl(ctypes.c_int(47), ctypes.c_ulong(4), ctypes.c_ulong(0), ctypes.c_ulong(0), ctypes.c_ulong(0)) != 0:
            owner.hold(OSError(ctypes.get_errno(), 'Original child ambient cap0 transition refused'))
        state['capsReturned'] = True
        owner.live()
        state['nnpEntered'] = True
        if libc.prctl(ctypes.c_int(38), ctypes.c_ulong(1), ctypes.c_ulong(0), ctypes.c_ulong(0), ctypes.c_ulong(0)) != 0:
            owner.hold(OSError(ctypes.get_errno(), 'Original child nnp transition refused'))
        state['nnpReturned'] = True
        actual = original_native_credential_state(owner)
        require_original_credential_state(actual, qualification, True, owner)
        return actual
    except BaseException as error:
        owner.hold(error)
NORMAL_DYNAMIC_STARTUP = ('NODE_OPTIONS', 'NODE_PATH', 'NODE_ICU_DATA', 'NODE_EXTRA_CA_CERTS', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT', 'LD_DEBUG', 'GCONV_PATH', 'LOCPATH', 'OPENSSL_CONF', 'OPENSSL_ENGINES')


def require_original_normal_environment(environment):
    require(type(environment) is dict and all((type(key) is str and type(value) is str and key and ('\x00' not in key + value) and ('=' not in key) for key, value in environment.items())), 'Exact original/derived native environment required')
    require(not any((environment.get(key, '') != '' for key in NORMAL_DYNAMIC_STARTUP)), 'Unsupported nonempty dynamic startup environment refused')
    return environment


def exec_original_normal_node(owner, node, collector, qualification, argv, environment, inherited):
    """Final SAME-process exec after descriptor handshake and original view.

    This function never spawns/retries/adopts. The original Python Popen becomes
    Node, retains only the explicit approved graph/input/output FDs, and keeps
    its original two pipes. Applied AA label is checked by Node BEFORE graph.
    """
    owner.live()
    require(node in owner.files and collector in owner.files and (node['path'] == FIXED_NODE) and (collector['path'] == FIXED_COLLECTOR) and (type(argv) is list) and (argv[0] == FIXED_NODE), 'Same original pinned clean Node/collector required')
    require(type(inherited) is tuple and len(inherited) == len(set(inherited)) and all((type(fd) is int and fd >= 3 for fd in inherited)), 'Exact selected normal child inherited FD set required')
    require_original_normal_environment(environment)
    index = 1
    if len(argv) > 1 and argv[1] == '--expose-gc':
        index += 1
    require(len(argv) >= index + 10 and argv[index:index + 2] == [FIXED_COLLECTOR, '--original-normal-configuration'] and all((type(value) is str and re.fullmatch('[1-9][0-9]*', value) and (int(value) in inherited) for value in argv[index + 2:])) and (tuple((int(value) for value in argv[index + 2:])) == inherited), 'Only exact zero-or-one known Node flag and fixed normal program/FD argv permitted')
    recheck(node)
    recheck(collector)
    require_original_credential_state(original_native_credential_state(owner), qualification, True, owner)
    state = {'normalNodeExec': True, 'entered': False, 'returned': False, 'argv': tuple(argv), 'inherited': inherited}
    owner.preparations.append(state)
    selected = set(inherited)
    for original in owner.files:
        if not original['returned'] or original['closeEntered']:
            continue
        fd = original['fd']
        if fd in selected:
            os.set_inheritable(fd, True)
            require(os.get_inheritable(fd), 'Selected original input/output FD inheritance refused')
        elif original is node:
            os.set_inheritable(fd, False)
            require(not os.get_inheritable(fd), 'Original Node executable must remain CLOEXEC')
        else:
            owner.close(original)
    for original in owner.sockets:
        if original['returned'] and (not original['closeEntered']):
            owner.close_socket(original)
    require(all((any((original['returned'] and (not original['closeEntered']) and (original['fd'] == fd) for original in owner.files)) for fd in inherited)), 'Actual selected original normal input/output FD missing')
    owner.live()
    state['entered'] = True
    try:
        os.execve(node['fd'], argv, environment)
        state['returned'] = True
        owner.hold(RuntimeError('Original normal Node exec unexpectedly returned'))
    except BaseException as error:
        owner.hold(error)


class OriginalNormalConfigurationChannel:
    """One owned seqpacket pair/endpoint; never a pathname listener or DTO FD.

    Descriptor SCM_RIGHTS is exactly one actual readonly FD after view birth.
    Every received actual right is registered before any schema/truncation test.
    """

    def __init__(self, owner):
        self.owner = owner
        self.creation = {'entered': True, 'returned': False, 'pair': None}
        self.records = []
        self.sent = self.received = 0
        owner.namespaces.append({'normalConfigurationChannel': self})
        try:
            self.creation['pair'] = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
            self.creation['returned'] = True
            for actual in self.creation['pair']:
                record = {'path': None, 'purpose': 'fixed-normal-view-handshake', 'socket': actual, 'entered': True, 'returned': True, 'connected': True, 'closeEntered': False, 'closeReturned': False}
                self.records.append(record)
                owner.sockets.append(record)
                record['stat'] = os.fstat(actual.fileno())
                require(stat.S_ISSOCK(record['stat'].st_mode) and actual.getsockopt(socket.SOL_SOCKET, socket.SO_TYPE) == socket.SOCK_SEQPACKET, 'Actual original seqpacket endpoint required')
        except BaseException as error:
            owner.hold(error)

    @classmethod
    def from_original_inherited(cls, owner, fd):
        require(type(fd) is int and fd >= 3, 'Actual inherited original endpoint required')
        channel = cls.__new__(cls)
        channel.owner, channel.records = (owner, [])
        channel.sent = channel.received = 0
        channel.creation = {'entered': True, 'returned': False, 'pair': None}
        owner.namespaces.append({'normalConfigurationChannel': channel})
        record = {'path': None, 'purpose': 'fixed-normal-view-handshake', 'socket': None, 'fd': fd, 'entered': True, 'returned': False, 'connected': False, 'closeEntered': False, 'closeReturned': False}
        channel.records.append(record)
        owner.sockets.append(record)
        try:
            record['socket'] = socket.socket(fileno=fd)
            record['returned'], record['connected'] = (True, True)
            record['stat'] = os.fstat(fd)
            require(stat.S_ISSOCK(record['stat'].st_mode) and record['socket'].family == socket.AF_UNIX and (record['socket'].getsockopt(socket.SOL_SOCKET, socket.SO_TYPE) == socket.SOCK_SEQPACKET), 'SAME original Unix seqpacket endpoint required')
            channel.creation['returned'] = True
        except BaseException as error:
            owner.hold(error)
        return channel

    def ready_original(self, record, writing):
        require(record in self.records and record['returned'] and (not record['closeEntered']), 'SAME original fixed handshake endpoint required')
        while True:
            self.owner.live()
            actual = record['socket']
            readable, writable, exceptional = select.select([] if writing else [actual], [actual] if writing else [], [actual], 0.05)
            self.owner.live()
            require(not exceptional, 'Original fixed handshake socket exception')
            if writable if writing else readable:
                return

    def send(self, record, value, right=None):
        require(record in self.records and record['returned'] and (not record['closeEntered']) and (self.sent < 2), 'Sole original bounded handshake direction required')
        raw = canonical(value)
        require(0 < len(raw) <= 65536, 'Fixed native handshake byte cap')
        ancillary = []
        if right is not None:
            require(right in self.owner.files and right['returned'] and (not right['closeEntered']) and stat.S_ISREG(os.fstat(right['fd']).st_mode) and (fcntl.fcntl(right['fd'], fcntl.F_GETFL) & os.O_ACCMODE == os.O_RDONLY), 'Actual readonly final descriptor right required')
            ancillary = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array('i', [right['fd']]))]
        self.sent += 1
        try:
            self.ready_original(record, True)
            require(record['socket'].sendmsg([raw], ancillary, socket.MSG_DONTWAIT) == len(raw), 'Original seqpacket short send')
        except BaseException as error:
            self.owner.hold(error)

    def receive(self, record, keys, rights):
        require(record in self.records and record['returned'] and (not record['closeEntered']) and (self.received < 2) and (rights in (0, 1)), 'Bounded original handshake receive required')
        self.received += 1
        attempt = {'entered': True, 'returned': False, 'actual': None, 'rights': []}
        self.owner.namespaces.append({'normalConfigurationReceive': attempt})
        try:
            self.ready_original(record, False)
            attempt['actual'] = record['socket'].recvmsg(65537, socket.CMSG_SPACE(4 * array.array('i').itemsize), socket.MSG_CMSG_CLOEXEC | socket.MSG_DONTWAIT)
            attempt['returned'] = True
            raw, controls, flags, address = attempt['actual']
            foreign = False
            for level, kind, data in controls:
                if level != socket.SOL_SOCKET or kind != socket.SCM_RIGHTS:
                    foreign = True
                    continue
                values = array.array('i')
                count = len(data) // values.itemsize * values.itemsize
                values.frombytes(data[:count])
                foreign = foreign or count != len(data)
                for fd in values:
                    received = {'path': None, 'role': 'received-final-normal-descriptor', 'fd': fd, 'entered': True, 'returned': True, 'inherited': True, 'closeEntered': False, 'closeReturned': False, 'noFd': False}
                    attempt['rights'].append(received)
                    self.owner.files.append(received)
            require(not foreign and (not flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC)) and (len(attempt['rights']) == rights) and (0 < len(raw) <= 65536) and (not address), 'Truncated/foreign/extra native rights refused, originals retained')
            for received in attempt['rights']:
                received['stat'] = os.fstat(received['fd'])
                require(stat.S_ISREG(received['stat'].st_mode) and fcntl.fcntl(received['fd'], fcntl.F_GETFL) & os.O_ACCMODE == os.O_RDONLY and (not os.get_inheritable(received['fd'])), 'Actual received readonly CLOEXEC descriptor required')
            return (object_exact(raw, keys), tuple(attempt['rights']))
        except BaseException as error:
            self.owner.hold(error)


def original_typed_private_json(raw):
    """Decode held JS JSON+LF without Python normalization or float reencoding."""
    require(type(raw) is bytes and raw.endswith(b'\n') and (not raw.endswith(b'\n\n')), 'Original typed private JSON+ONE LF required')

    def pairs(values):
        result = {}
        for key, value in values:
            require(key not in result, 'Duplicate original private JSON field')
            result[key] = value
        return result
    return json.loads(raw.decode('utf-8', 'strict'), object_pairs_hook=pairs, parse_constant=lambda _: require(False, 'Nonfinite original private JSON'))


def original_normal_execution_environment(rows):
    require(type(rows) is list and len(rows) <= 4096, 'Complete original environment record required')
    result = {}
    for row in rows:
        exact_dict(row, ('name', 'value'))
        require(type(row['name']) is str and type(row['value']) is str and (row['name'] not in result), 'Unique actual original environment names required')
        row['name'].encode('utf-8', 'strict')
        row['value'].encode('utf-8', 'strict')
        result[row['name']] = row['value']
    return require_original_normal_environment(result)


def require_original_normal_phase_execution(template, actual, invocation_id, direct_task_pid):
    """Pure fixed phase predicate; native/Host private owners remain authority.

    This never serializes the JavaScript validated tree or reads source files.
    Only the three independently observed runtime-context cells may differ.
    """
    require(type(template) is dict and type(actual) is dict and all((name in template and name in actual for name in ('origin', 'process', 'cwd', 'environment', 'validatedSha256'))), 'Whole original/phase execution inputs required')
    require(actual['origin'] == template['origin'] and actual['process'] == template['process'] and (actual['cwd'] == template['cwd']) and (actual['validatedSha256'] == template['validatedSha256']), 'Same independently derived execution subject/private expected tree required')
    original_normal_execution_environment(template['environment'])
    environment = original_normal_execution_environment(actual['environment'])
    runtime_names = {'INVOCATION_ID', 'SYSTEMD_EXEC_PID', 'JOURNAL_STREAM'}
    require(type(invocation_id) is str and re.fullmatch('[0-9a-f]{32}', invocation_id) and (type(direct_task_pid) is int) and (0 < direct_task_pid <= 2147483647) and ([(row['name'], row['value']) for row in actual['environment'] if row['name'] not in runtime_names] == [(row['name'], row['value']) for row in template['environment'] if row['name'] not in runtime_names]) and (environment.get('INVOCATION_ID') == invocation_id) and (environment.get('SYSTEMD_EXEC_PID') == str(direct_task_pid)) and ('JOURNAL_STREAM' not in environment), 'Only actual three runtime-context substitutions permitted; unknown app cells remain exact')
    return environment


def require_original_source_phase_execution(template, actual, invocation_id, direct_task_pid, original_record_sha256, phase_sha256):
    exact_dict(actual, ('version', 'profile', 'origin', 'process', 'cwd', 'environment', 'loaderEnvironment', 'loadOptions', 'originalObjectInput', 'validated', 'validatedSha256', 'originalRecordSha256', 'phaseObservationSha256'))
    require(type(actual['version']) is int and actual['version'] == 2 and (actual['profile'] == 'gaia-original-source-normal-execution-v2') and (actual['originalRecordSha256'] == digest(original_record_sha256)) and (actual['phaseObservationSha256'] == digest(phase_sha256)) and (actual['loaderEnvironment'] == template['environment']) and (actual['loadOptions'] == template['loadOptions']) and (actual['originalObjectInput'] == template['originalObjectInput']), 'Q requires exact original H loader DATA/options and current original Q phase')
    return require_original_normal_phase_execution(template, actual, invocation_id, direct_task_pid)


def original_normal_file_stat(info):
    return {'dev': str(info.st_dev), 'ino': str(info.st_ino), 'mode': info.st_mode, 'uid': info.st_uid, 'gid': info.st_gid, 'nlink': info.st_nlink, 'size': str(info.st_size), 'mtimeNs': str(info.st_mtime_ns), 'ctimeNs': str(info.st_ctime_ns)}


def original_normal_reference(owner, original, maximum):
    raw = original_fd_bytes(owner, original, maximum)
    return {'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw)}


def original_normal_child_namespace(owner, child):
    require(type(child) is OriginalEngineChild and child.owner is owner and (child.role == 'normal-configuration'), 'SAME actual fixed child required before namespace observation')
    child.assert_running()
    path = PROC_ROOT + str(child.process.pid) + '/ns/mnt'
    original = {'path': path, 'entered': True, 'returned': False, 'fd': None, 'closeEntered': False, 'closeReturned': False, 'noFd': False, 'kernelNamespace': True}
    owner.files.append(original)
    try:
        original['fd'] = os.open(path, os.O_RDONLY | os.O_CLOEXEC)
        original['returned'] = True
        original['stat'] = os.fstat(original['fd'])
        require(os.readlink(path) == 'mnt:[' + str(original['stat'].st_ino) + ']', 'Actual original child namespace differs')
        child.assert_running()
        return original
    except BaseException as error:
        owner.hold(error)


def require_original_normal_result_v2_context(value, context, pid, ppid, namespace, backend_record_sha256):
    """Closed private result DATA only; never original child/FD/native authority.

    The caller separately holds the actual output writer/readonly companion,
    descriptor, original Popen/pipes/ACK and receiver-launch membership. The
    Observer's maintained codec owns complete cell/validated semantics.
    """
    exact_dict(value, ('version', 'profile', 'purpose', 'operationId', 'sourceImagesSha256', 'sourceCutSha256', 'actualNativeBirthBindingSha256', 'toolProfileSha256', 'moduleCatalogSha256', 'sourceRuntimeWrapperSha256', 'credentialQualificationSha256', 'executionInputSha256', 'validated', 'validatedSha256', 'actualProcess', 'normalEnvironment', 'executionEnvironment'))
    require(type(value['version']) is int and value['version'] == 2 and (value['profile'] == 'gaia-original-normal-configuration-result-v2') and (value['purpose'] == context['purpose']) and (value['operationId'] == context['operationId']) and (value['actualNativeBirthBindingSha256'] == context['nativeBindingSha256']) and (value['sourceCutSha256'] == context['sourceCutSha256']) and (value['sourceImagesSha256'] == context['sourceImagesSha256']) and (type(value['actualProcess']) is dict) and all((key in value['actualProcess'] for key in ('pid', 'ppid', 'mountNamespaceId'))) and (type(value['actualProcess']['pid']) is int) and (value['actualProcess']['pid'] == pid) and (type(value['actualProcess']['ppid']) is int) and (value['actualProcess']['ppid'] == ppid) and (value['actualProcess']['mountNamespaceId'] == namespace), 'Original result-v2 child/view/native context differs; no historical v1 fallback')
    for key in ('toolProfileSha256', 'moduleCatalogSha256', 'sourceRuntimeWrapperSha256', 'credentialQualificationSha256', 'executionInputSha256', 'validatedSha256'):
        digest(value[key])
    original_record = digest(backend_record_sha256)
    normal = exact_dict(value['normalEnvironment'], ('version', 'profile', 'sourceBackendRecordSha256', 'cells', 'semanticSha256'))
    require(type(normal['version']) is int and normal['version'] == 1 and (normal['profile'] == 'gaia-complete-normal-application-environment-v1') and (normal['sourceBackendRecordSha256'] == original_record) and (type(normal['cells']) is list), 'Complete purpose-scoped normal environment/source-record binding required')
    digest(normal['semanticSha256'])
    sampling = exact_dict(value['executionEnvironment'], ('version', 'profile', 'sourceBackendRecordSha256', 'inputEnvironmentSha256', 'beforeSha256', 'afterSha256', 'projectionSha256'))
    require(type(sampling['version']) is int and sampling['version'] == 1 and (sampling['profile'] == 'gaia-original-normal-environment-sampling-v1') and (sampling['sourceBackendRecordSha256'] == original_record), 'Same actual source record and original Node environment sampling required')
    for key in ('inputEnvironmentSha256', 'beforeSha256', 'afterSha256', 'projectionSha256'):
        digest(sampling[key])
    require(sampling['inputEnvironmentSha256'] == sampling['beforeSha256'] == sampling['afterSha256'], 'Actual Node environment changed or differs from final actual phase input')
    require(context['purpose'] in ('source-Q',) and (True or sampling['projectionSha256'] == normal['semanticSha256']), 'R normal environment must be actual separately derived R sampling')


class OriginalSourceNormalConfiguration:
    """One actual source-Q native view/Node process and protected result file.

    The root collector must consume THIS same result without graph reevaluation;
    final main/evidence composition is deliberately separate and not claimed here.
    """

    def __init__(self, binding, begin):
        require(type(binding) is OriginalGuestBinding and type(binding.normal_private_inputs) is OriginalSourceNormalPrivateInputs, 'SAME actual source-Q private input owner required')
        self.binding, self.owner, self.begin = (binding, binding.owner, dict(begin))
        self.entered = self.returned = False
        self.child = self.channel = self.launch = self.descriptor = self.namespace = None
        self.output_writer = self.output_reader = None
        self.owner.preparations.append(self)
        binding.normal_private_inputs.assert_original()
        self.inputs = {row['role']: row['original'] for row in binding.normal_private_inputs.rows}
        require(set(self.inputs) == set(SOURCE_NORMAL_INPUT_LIMITS), 'Complete actual fixed source file membership required')
        self.execution = original_typed_private_json(held_bytes(self.inputs['execution'], 1048576))
        self.environment = original_normal_execution_environment(self.execution['environment'])
        require(self.execution['process']['execArgv'] in ([], ['--expose-gc']), 'Unsupported original Node options refuse before child')
        self.qualification = original_typed_private_json(held_bytes(self.inputs['permission'], 65536))
        self.ancestor = original_typed_private_json(held_bytes(self.inputs['ancestors'], 65536))
        self.receiver = object_exact(held_bytes(self.inputs['receiver'], 262144), ('purpose', 'runtime', 'sha256'))
        require(self.receiver['sha256'] == self.qualification['cleanReceiverProfileSha256'] and (self.receiver['runtime']['guestBootstrap'] == binding.profile.profile['guestBootstrap']), 'Actual Host-selected receiver/permission differs')
        self.receiver_launch = OriginalReceiverLaunch(binding, self.qualification, self.inputs['permission'], self.receiver)
        require(begin['actualNativeBindingSha256'] == binding.context['nativeBindingSha256'] and (begin['sourceDeploymentInput'] == binding.input.reference), 'Original normal BEGIN birth/input differs')
        for key in ('sourceImagesSha256', 'sourceCutSha256'):
            require(begin[key] == binding.context[key], 'Original normal BEGIN cut differs')
        require(type(begin['nonce']) is str and re.fullmatch('[A-Za-z0-9_-]{43}', begin['nonce']), 'Actual original BEGIN nonce required')
        self.apparmor = OriginalNormalAppArmorProfile(self.owner, self.qualification)
        self.roots = {}
        for ordinal, mount in binding.mounts.items():
            mount.assert_original()
            require(not mount.working, 'Only SAME original immutable observation leg is source normal input')
            self.roots[ordinal] = {'filesystemUuid': mount.root['filesystemUuid'], 'file': self.owner.open(mount.target, os.O_RDONLY | os.O_DIRECTORY)}
        self.tool = next((file for file in binding.profile.held if file['path'] == '/opt/gaia-recovery/profiles/tool.json'))
        self.catalog = next((file for file in binding.profile.held if file['path'] == '/opt/gaia-recovery/profiles/normal-config-modules.json'))
        self.input_order = (self.tool, self.catalog, binding.input.original, self.inputs['permission'], self.inputs['ancestors'], self.inputs['execution'])
        self.descriptor_base = {'version': 2, 'profile': 'gaia-original-normal-configuration-child-v2', 'purpose': 'source-Q', 'operationId': binding.context['operationId'], 'sourceImagesSha256': binding.context['sourceImagesSha256'], 'sourceCutSha256': binding.context['sourceCutSha256'], 'actualNativeBirthBindingSha256': binding.context['nativeBindingSha256'], 'toolProfile': original_normal_reference(self.owner, self.tool, 1048576), 'moduleCatalog': original_normal_reference(self.owner, self.catalog, 1048576), 'sourceRuntimeWrapper': original_normal_reference(self.owner, binding.input.original, 262144), 'credentialQualification': original_normal_reference(self.owner, self.inputs['permission'], 65536), 'ancestorContext': original_normal_reference(self.owner, self.inputs['ancestors'], 65536), 'executionInput': {**original_normal_reference(self.owner, self.inputs['execution'], 1048576), 'origin': 'source-original'}, 'cleanReceiverProfile': self.receiver, 'receiverLaunch': self.receiver_launch.snapshot}
        maximum_view = {'mountNamespaceId': 'mnt:[' + '9' * 30 + ']', 'cwd': self.execution['cwd'], 'bindings': [{**row, 'dev': '9' * 30, 'ino': '9' * 30} for row in self.ancestor['viewPrefixes']]}
        require(len(canonical({**self.descriptor_base, 'view': maximum_view})) <= 131072, 'Complete normal descriptor prebudget exceeded')

    def _assert_private_inputs(self):
        self.binding.normal_private_inputs.assert_original()
        if hasattr(self, 'execution_phase') and self.execution_phase.input_returned:
            original_fd_bytes(self.owner, self.execution_phase.input_reader, 1048576, self.execution_phase.input_reference)

    def _root_files(self):
        return tuple((root['file'] for root in self.roots.values()))

    def _launch_roots(self):
        return [{'ordinal': ordinal, 'filesystemUuid': root['filesystemUuid'], 'fd': root['file']['fd'], 'identity': original_normal_file_stat(os.fstat(root['file']['fd']))} for ordinal, root in sorted(self.roots.items())]

    def _corroborate_original_view(self, view):
        view = exact_dict(view, ('mountNamespaceId', 'cwd', 'bindings'))
        require(view['mountNamespaceId'] == 'mnt:[' + str(self.namespace['stat'].st_ino) + ']' and view['mountNamespaceId'] != os.readlink('/proc/self/ns/mnt') and (view['cwd'] == self.execution['cwd']) and (len(view['bindings']) == len(self.ancestor['viewPrefixes'])), 'Actual distinct child namespace and complete view required')
        mounts = original_normal_mount_rows(self.owner, self.child)
        for actual, expected in zip(view['bindings'], self.ancestor['viewPrefixes']):
            exact_dict(actual, ('originalPrefix', 'rootOrdinal', 'relativePrefix', 'filesystemUuid', 'dev', 'ino'))
            require(all((actual[key] == expected[key] for key in expected)), 'Born child prefix mapping differs')
            source = original_open_selected_directory(self.owner, self.roots[expected['rootOrdinal']]['file'], expected['relativePrefix'])
            info = os.fstat(source['fd'])
            selected_mounts = [row for row in mounts if row['path'] == expected['originalPrefix']]
            require(actual['dev'] == str(info.st_dev) and actual['ino'] == str(info.st_ino) and (len(selected_mounts) == 1) and (selected_mounts[0]['device'] == str(os.major(info.st_dev)) + ':' + str(os.minor(info.st_dev))) and (selected_mounts[0]['filesystem'] == 'ext4') and ({'ro', 'nosuid', 'nodev', 'noexec'} <= set(selected_mounts[0]['options'])), 'Original child kernel mount must corroborate SAME readonly source subtree')

    def assert_inputs(self):
        self.binding.assert_original()
        self._assert_private_inputs()
        self.apparmor.assert_original()
        self.receiver_launch.observe()
        for file in self.input_order:
            recheck(file)
        if self.launch is not None:
            recheck(self.launch)
        if self.descriptor is not None:
            recheck(self.descriptor)

    def _prepare_original_view(self):
        require(not self.entered and self.binding.engines is None and (self.binding.collector is None), 'Sole actual normal child before source engines required')
        self.entered = True
        owner, profile = (self.owner, self.binding.profile)
        self.assert_inputs()
        require(len(owner.files) + len(profile.normal_modules) + len(self.roots) + 128 < resource.getrlimit(resource.RLIMIT_NOFILE)[0], 'Complete original child FD headroom required before allocation')
        ensure_original_recovery_logs(owner)
        self.channel = OriginalNormalConfigurationChannel(owner)
        self.output_writer = owner.open('/run/gaia-recovery/original-normal-configuration-result.json', os.O_RDWR | os.O_CREAT | os.O_EXCL, 384)
        self.output_birth = os.fstat(self.output_writer['fd'])
        require(stat.S_ISREG(self.output_birth.st_mode) and self.output_birth.st_uid == self.output_birth.st_gid == 0 and (self.output_birth.st_size == 0) and (self.output_birth.st_nlink == 1) and (stat.S_IMODE(self.output_birth.st_mode) == 384), 'Original exclusive empty root0600 result writer required')
        self.output_reader = owner.open(self.output_writer['path'], os.O_RDONLY)
        require(identity(self.output_reader['stat']) == identity(self.output_birth), 'SAME empty original result readonly companion required')
        launch = {'version': 1, 'profile': 'gaia-original-normal-view-launch-v1', 'nonce': self.begin['nonce'], 'context': self.binding.context, 'deadlineMonotonicNs': str(int(owner.deadline * 1000000000)), 'inputFds': [file['fd'] for file in self.input_order], 'moduleFds': [file['fd'] for file in profile.normal_modules], 'outputFd': self.output_writer['fd'], 'receiverFd': self.inputs['receiver']['fd'], 'roots': self._launch_roots()}
        raw = canonical(launch)
        require(len(raw) <= 131072, 'Actual fixed launch spec byte cap')
        self.launch = write_original_file(owner, '/run/gaia-recovery/original-normal-view-launch.json', raw)
        selected = tuple(sorted({file['fd'] for file in (*self.input_order, *profile.normal_modules)} | {file['fd'] for file in self._root_files()} | {self.launch['fd'], self.output_writer['fd'], self.inputs['receiver']['fd'], self.channel.records[1]['socket'].fileno()}))
        self.child = OriginalEngineChild(owner, 'normal-configuration', profile.python, [FIXED_PYTHON, '-I', '-S', '-B', FIXED_SOURCE, '--original-normal-configuration-child', str(self.launch['fd']), str(self.channel.records[1]['socket'].fileno())], 0, 0, selected)
        owner.close(self.output_writer)
        owner.close_socket(self.channel.records[1])
        self.child.write_input(b'', final=True)
        born, rights = self.channel.receive(self.channel.records[0], ('version', 'type', 'nonce', 'operationId', 'sourceCutSha256', 'actualNativeBirthBindingSha256', 'launchSpecSha256', 'view'), 0)
        require(not rights and born['version'] == 1 and (born['type'] == 'view-born') and (born['nonce'] == self.begin['nonce']) and (born['operationId'] == self.binding.context['operationId']) and (born['sourceCutSha256'] == self.binding.context['sourceCutSha256']) and (born['actualNativeBirthBindingSha256'] == self.binding.context['nativeBindingSha256']) and (born['launchSpecSha256'] == self.launch['sha256']), 'SAME original child view/launch/native context required')
        self.namespace = original_normal_child_namespace(owner, self.child)
        view = born['view']
        self._corroborate_original_view(view)
        self.assert_inputs()
        self.prepared_view = view
        return view

    def prepare_original_configuration_phase(self):
        require(type(self) is OriginalSourceNormalConfiguration and (not hasattr(self, 'execution_phase')), 'Sole original source-Q phase required')
        view = self._prepare_original_view()
        self.execution_phase = OriginalSourceConfigurationExecutionPhase(self, view)
        self.execution_phase.assert_original()
        return self.execution_phase

    def run(self):
        require(False, 'Source-Q requires actual current Q phase; original H template is loader DATA only')

    def execute_original_configuration_phase(self, sha256):
        require(type(self) is OriginalSourceNormalConfiguration and hasattr(self, 'execution_phase') and (not hasattr(self, 'phase_exec_entered')), 'Sole original Q execution after actual phase delivery required')
        self.phase_exec_entered = True
        phase = self.execution_phase
        phase.assert_original_handover()
        require(hashlib.sha256(canonical(phase.initial)).hexdigest() == digest(sha256), 'SAME original Q phase handover required')
        raw = original_fd_bytes(self.owner, phase.input_reader, 1048576, phase.input_reference)
        execution = original_typed_private_json(raw)
        environment = require_original_source_phase_execution(self.execution, execution, phase.initial['invocationId'], phase.initial['systemdExecTask']['pid'], self.qualification['backendRecordSha256'], sha256)
        self.execution, self.environment = (execution, environment)
        self.input_order = (*self.input_order[:-1], phase.input_reader)
        self.descriptor_base['executionInput'] = {**phase.input_reference, 'origin': 'source-original'}
        self._execute_original_view(self.prepared_view)
        self.assert_original()
        return {'phase': 'execute-source-normal-view', 'sha256': sha256, 'nativeBindingSha256': self.binding.context['nativeBindingSha256'], 'result': self.reference, 'originalChild': self.child_receipt, 'writerCloseReturned': True}

    def _execute_original_view(self, view):
        require(self.entered and (not self.returned) and (self.prepared_view is view) and (self.descriptor is None), 'SAME original once-only prepared view required before descriptor/exec')
        owner = self.owner
        self.assert_inputs()
        self._corroborate_original_view(view)
        self.descriptor_base['receiverLaunch'] = self.receiver_launch.snapshot
        descriptor_raw = canonical({**self.descriptor_base, 'view': view})
        require(len(descriptor_raw) <= 131072, 'Actual complete new descriptor byte cap')
        self.descriptor = write_original_file(owner, '/run/gaia-recovery/original-normal-configuration-descriptor.json', descriptor_raw)
        ready = {'version': 1, 'type': 'descriptor-ready', 'nonce': self.begin['nonce'], 'operationId': self.binding.context['operationId'], 'descriptorSha256': self.descriptor['sha256'], 'descriptorBytes': len(descriptor_raw), 'rightsCount': 1}
        if type(self) in (OriginalSourceNormalConfiguration,):
            phase = self.execution_phase
            require(phase.loan_ended and phase.input_returned and (self.input_order[-1] is phase.input_reader), 'Actual same phase file occupies existing execution slot before descriptor handoff')
            ready['phaseExecution'] = {'path': phase.input_final_path, 'reference': phase.input_reference, 'native': original_normal_file_stat(os.fstat(phase.input_reader['fd'])), 'phaseObservationSha256': hashlib.sha256(canonical(phase.initial)).hexdigest()}
        self.channel.send(self.channel.records[0], ready, self.descriptor)
        received, rights = self.channel.receive(self.channel.records[0], ('version', 'type', 'nonce', 'descriptorSha256'), 0)
        require(not rights and received == {'version': 1, 'type': 'descriptor-received', 'nonce': self.begin['nonce'], 'descriptorSha256': self.descriptor['sha256']}, 'Original child final descriptor receive ACK required')
        self.assert_inputs()
        self.child.assert_running()
        self.channel.send(self.channel.records[0], {'version': 1, 'type': 'exec-approved', 'nonce': self.begin['nonce'], 'descriptorSha256': self.descriptor['sha256']})
        self.child_receipt = self.child.wait_natural()
        self.assert_inputs()
        require(self.child_receipt['exitCode'] == 0 and self.child.logs['stderr']['bytes'] == 0, 'Same original normal child closure/empty stderr required')
        ack_raw = held_bytes(self.child.logs['stdout']['reader'], 4096)
        require(ack_raw.endswith(b'\n') and (not ack_raw.endswith(b'\n\n')), 'Original canonical ACK+ONE LF required')
        ack = object_exact(ack_raw[:-1], ('version', 'profile', 'purpose', 'operationId', 'descriptorSha256', 'result', 'process', 'writerClose'))
        require(ack['version'] == 1 and ack['profile'] == 'gaia-original-normal-configuration-result-ack-v1' and (ack['purpose'] == self.binding.context['purpose']) and (ack['operationId'] == self.binding.context['operationId']) and (ack['descriptorSha256'] == self.descriptor['sha256']) and (ack['process'] == {'pid': self.child.process.pid, 'ppid': os.getpid()}) and (ack['writerClose'] == {'entered': True, 'returned': True}), 'SAME original child/descriptor/writer-close ACK required')
        result = exact_dict(ack['result'], ('bytes', 'sha256', 'birth', 'current'))
        info = os.fstat(self.output_reader['fd'])
        require(result['birth'] == original_normal_file_stat(self.output_birth) and result['current'] == original_normal_file_stat(info) and ((info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid, info.st_nlink) == (self.output_birth.st_dev, self.output_birth.st_ino, self.output_birth.st_mode, 0, 0, 1)) and (type(result['bytes']) is int) and (0 < result['bytes'] == info.st_size <= 1048576), 'Original writer birth/current/readable result metadata differs')
        self.output_reader['stat'] = info
        result_raw = original_fd_bytes(owner, self.output_reader, 1048576, {'bytes': result['bytes'], 'sha256': result['sha256']})
        value = original_typed_private_json(result_raw)
        require_original_normal_result_v2_context(value, self.binding.context, self.child.process.pid, os.getpid(), view['mountNamespaceId'], self.qualification['backendRecordSha256'])
        receiver_join = exact_dict(value['actualProcess']['receiverLaunch'], ('profile', 'launchSha256', 'parentPid', 'parentStartTimeTicks', 'controlGroup', 'seccomp'))
        sealed_launch = self.descriptor_base['receiverLaunch']
        require(receiver_join == {'profile': 'gaia-original-clean-systemd-launch-v1', 'launchSha256': hashlib.sha256(canonical(sealed_launch)).hexdigest(), 'parentPid': os.getpid(), 'parentStartTimeTicks': self.receiver_launch.initial_task['startTimeTicks'], 'controlGroup': sealed_launch['bootstrap']['controlGroup'], 'seccomp': sealed_launch['seccomp']}, 'SAME actual Node/parent/private launch result association required')
        self.reference, self.ack, self.view = ({'bytes': result['bytes'], 'sha256': result['sha256']}, ack, view)
        self.output_reader['sha256'] = result['sha256']
        self.returned = True
        owner.close_socket(self.channel.records[0])
        owner.close(self.namespace)
        self.assert_original()
        return self

    def assert_original(self):
        require(self.entered and self.returned and self.child.complete and self.child.original['closed'] and self.output_writer['closeReturned'], 'SAME positively settled original normal-result owner required')
        self.assert_inputs()
        original_fd_bytes(self.owner, self.output_reader, 1048576, self.reference)
        self.owner.live()

    def native_result_evidence(self):
        """Actual class-owned output association, not JSON-minted authority."""
        self.assert_original()
        ack_raw = held_bytes(self.child.logs['stdout']['reader'], 4096)
        require(ack_raw == canonical(self.ack) + b'\n', 'Actual original normal child ACK changed')
        descriptor_raw = original_fd_bytes(self.owner, self.descriptor, 131072)
        descriptor_value = object_exact(descriptor_raw, ('version', 'profile', 'purpose', 'operationId', 'sourceImagesSha256', 'sourceCutSha256', 'actualNativeBirthBindingSha256', 'toolProfile', 'moduleCatalog', 'sourceRuntimeWrapper', 'credentialQualification', 'executionInput', 'view', 'cleanReceiverProfile', 'ancestorContext', 'receiverLaunch'))
        expected_receipt = {'pid': self.child.process.pid, 'exitCode': 0, 'argvSha256': hashlib.sha256(canonical(list(self.child.original['argv']))).hexdigest(), 'stdout': {'bytes': self.child.logs['stdout']['bytes'], 'sha256': self.child.logs['stdout']['sha256']}, 'stderr': {'bytes': self.child.logs['stderr']['bytes'], 'sha256': self.child.logs['stderr']['sha256']}}
        require(self.child_receipt == expected_receipt, 'Actual original normal child receipt changed')
        self.owner.live()
        return {'version': 1, 'profile': 'gaia-original-normal-configuration-native-result-v1', 'descriptor': {'reference': {'bytes': len(descriptor_raw), 'sha256': hashlib.sha256(descriptor_raw).hexdigest()}, 'value': descriptor_value}, 'originalChild': expected_receipt, 'acknowledgement': self.ack, 'result': self.ack['result']}


class OriginalSourceConfigurationExecutionPhase:
    """Original VIEW-BORN task/pipe observation for the closed config phase.

    No returned dictionary grants authority. The outer native session must
    retain this actual owner and its unchanged child/view/serial request while
    the independently held Host creates the phase-local JavaScript bytes.
    """

    def __init__(self, normal, view):
        require(type(self) is OriginalSourceConfigurationExecutionPhase and type(normal) is OriginalSourceNormalConfiguration and normal.entered and (not normal.returned) and (type(normal.child) is OriginalEngineChild) and (normal.child.owner is normal.owner) and (normal.child.role == 'normal-configuration') and (normal.namespace is not None) and (normal.descriptor is None), 'SAME paused original new-R VIEW-BORN child required')
        self.normal, self.owner, self.child = (normal, normal.owner, normal.child)
        self.namespace = normal.namespace
        self.loan_ended = False
        self.input_reference = self.input_parent = self.input_source = self.input_reader = self.input_final_parent = None
        self.input_entered = self.input_returned = False
        self.view = canonical(view)
        self.initial = None
        self.owner.preparations.append(self)
        self.initial = self._observe()

    def _pipe(self, number, actual):
        require(number in (1, 2) and actual is not None and (not actual.closed), 'SAME retained original configuration pipe required')
        before = os.fstat(actual.fileno())
        require(stat.S_ISFIFO(before.st_mode), 'Actual original child output must be a pipe')
        path = PROC_ROOT + str(self.child.process.pid) + '/fd/' + str(number)
        child_stat = os.stat(path)
        require(stat.S_ISFIFO(child_stat.st_mode) and (child_stat.st_dev, child_stat.st_ino) == (before.st_dev, before.st_ino) and (identity(os.fstat(actual.fileno())) == identity(before)), 'SAME child endpoint and retained pipe differ')
        return {'kind': 'pipe', 'dev': str(before.st_dev), 'ino': str(before.st_ino)}

    def _observe(self):
        require(not self.loan_ended, 'Original phase observation loan has ended')
        return self._observe_current()

    def _observe_current(self):
        normal = self.normal
        source = type(self) is OriginalSourceConfigurationExecutionPhase
        require(type(self) is OriginalSourceConfigurationExecutionPhase and type(normal) is OriginalSourceNormalConfiguration and (normal.child is self.child) and (normal.namespace is self.namespace) and normal.entered and (not normal.returned) and (normal.descriptor is None) and (normal.binding.context['purpose'] == 'source-Q'), 'Original pre-exec view/phase cannot be replaced, completed or reused')
        normal.assert_inputs()
        self.child.assert_running()
        task = original_receiver_task(kernel_text(self.owner, PROC_ROOT + str(self.child.process.pid) + '/stat', 65536), self.child.process.pid)
        require(task['ppid'] == os.getpid() and os.readlink(PROC_ROOT + str(task['pid']) + '/ns/mnt') == 'mnt:[' + str(os.fstat(self.namespace['fd']).st_ino) + ']', 'Actual original child task/namespace association differs')
        launch = normal.receiver_launch.snapshot
        bootstrap = exact_dict(launch['bootstrap'], ('pid', 'startTimeTicks', 'invocationId', 'controlGroup', 'executableSha256', 'commandLineSha256'))
        require(bootstrap['pid'] == os.getpid() and normal.receiver_launch.initial_task['pid'] == os.getpid() and (normal.receiver_launch.initial_task['ppid'] == 1) and (bootstrap['startTimeTicks'] == normal.receiver_launch.initial_task['startTimeTicks']), 'SYSTEMD_EXEC_PID must be the original direct bootstrap task, never the indirect config Node')
        view = object_exact(self.view, ('mountNamespaceId', 'cwd', 'bindings'))
        require(view['mountNamespaceId'] == 'mnt:[' + str(self.namespace['stat'].st_ino) + ']', 'SAME already-born R view required')
        normal._corroborate_original_view(view)
        stdout = self._pipe(1, self.child.process.stdout)
        stderr = self._pipe(2, self.child.process.stderr)
        value = {'version': 1, 'profile': 'gaia-original-cold-native-execution-phase-v1', 'phase': 'configuration-replay', 'operationId': normal.binding.context['operationId'], 'sourceCutSha256': normal.binding.context['sourceCutSha256'], 'sourceImagesSha256': normal.binding.context['sourceImagesSha256'], 'actualNativeBirthBindingSha256': normal.binding.context['nativeBindingSha256'], 'bootId': launch['bootId'], 'invocationId': bootstrap['invocationId'], 'controlGroup': bootstrap['controlGroup'], 'systemdExecTask': {'pid': bootstrap['pid'], 'startTimeTicks': bootstrap['startTimeTicks']}, 'child': {'pid': task['pid'], 'ppid': task['ppid'], 'startTimeTicks': task['startTimeTicks'], 'mountNamespaceId': view['mountNamespaceId']}, 'stdout': stdout, 'stderr': stderr, 'journal': None}
        require(len(canonical(value)) < CONTROL_LIMIT, 'Closed public phase observation exceeds unchanged CONTROL cap')
        self.child.assert_running()
        final = original_receiver_task(kernel_text(self.owner, PROC_ROOT + str(task['pid']) + '/stat', 65536), task['pid'])
        require(final == task, 'Original child changed across phase observation')
        self.owner.live()
        return value

    def assert_original_handover(self):
        require(self.loan_ended and self.input_returned and (self.input_reader is not None), 'SAME positively delivered file and ended observation loan required before original child handover')
        current = self._observe_current()
        require(canonical(current) == canonical(self.initial), 'Original task/pipe/view changed before handover')
        original_fd_bytes(self.owner, self.input_reader, RECIPIENT_NORMAL_INPUT_LIMITS['execution'], self.input_reference)
        return current

    def reserve_original_execution_file(self, sha256, reference):
        observation = self.assert_original()
        require(hashlib.sha256(canonical(observation)).hexdigest() == digest(sha256) and self.input_reference is None, 'Sole SAME actual paused phase input reservation required')
        exact_dict(reference, ('bytes', 'sha256'))
        require(type(reference['bytes']) is int and 0 < reference['bytes'] <= RECIPIENT_NORMAL_INPUT_LIMITS['execution'], 'Existing execution-role byte cap unchanged')
        digest(reference['sha256'])
        self.input_reference = dict(reference)
        source = type(self) is OriginalSourceConfigurationExecutionPhase
        phase = 'source-execution-phase'
        self.input_parent_path = '/run/gaia-recovery/incoming/' + self.normal.binding.context['operationId'] + '/' + phase
        self.input_final_path = '/run/gaia-recovery/original-normal-execution-input.json'
        require(not os.path.lexists(self.input_final_path), 'Actual phase file must be NEW; original template cannot be overwritten')
        self.input_parent = self.owner.mkdir(self.input_parent_path)
        parent = os.path.dirname(self.input_final_path)
        require(os.path.realpath(parent) == parent, 'SAME canonical original private phase parent required')
        self.input_final_parent = self.owner.open(parent, os.O_RDONLY | os.O_DIRECTORY)
        info = os.fstat(self.input_final_parent['fd'])
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == info.st_gid == 0 and (stat.S_IMODE(info.st_mode) == 448), 'Actual protected original phase parent required')
        self.assert_original()
        return {'phase': 'reserve-source-phase-execution', 'sha256': sha256, 'reference': self.input_reference, 'parent': {'phase': phase, 'path': self.input_parent_path}, 'nativeBindingSha256': self.normal.binding.context['nativeBindingSha256']}

    def install_original_execution_file(self, sha256, reference, copied):
        observation = self.assert_original()
        require(hashlib.sha256(canonical(observation)).hexdigest() == digest(sha256) and (not self.input_entered) and (self.input_reference == reference) and (self.input_parent is not None), 'Sole same original phase input/readback required')
        self.input_entered = True
        exact_dict(copied, ('ordinal', 'path', 'bytes', 'sha256'))
        require(copied == {'ordinal': 0, 'path': self.input_parent_path + '/file-00000.bin', 'bytes': reference['bytes'], 'sha256': reference['sha256']}, 'Actual fixed original execution-role binary copy differs')
        parent = self.input_parent['directory']
        current_parent = os.fstat(parent['fd'])
        require((current_parent.st_dev, current_parent.st_ino, current_parent.st_uid, current_parent.st_gid, current_parent.st_mode) == (parent['stat'].st_dev, parent['stat'].st_ino, 0, 0, 16832) and identity(os.lstat(self.input_parent_path)) == identity(current_parent) and (os.listdir(parent['fd']) == ['file-00000.bin']), 'SAME exclusively born phase incoming parent and complete one-file copy required')
        self.input_source = self.owner.open(copied['path'], os.O_RDONLY)
        info = os.fstat(self.input_source['fd'])
        require(stat.S_ISREG(info.st_mode) and info.st_uid == info.st_gid == 0 and (info.st_nlink == 1) and (not info.st_mode & 63), 'Actual protected original phase copy required')
        raw = original_fd_bytes(self.owner, self.input_source, RECIPIENT_NORMAL_INPUT_LIMITS['execution'], self.input_reference)
        require(raw.endswith(b'\n') and (not raw.endswith(b'\n\n')), 'Actual Host execution input JSON+ONE LF required')
        current = os.fstat(self.input_final_parent['fd'])
        require(identity(current) == identity(self.input_final_parent['stat']) and identity(os.lstat(os.path.dirname(self.input_final_path))) == identity(current), 'Original private phase parent changed before canonical file birth')
        self.input_reader = write_original_file(self.owner, self.input_final_path, raw)
        os.fsync(self.input_final_parent['fd'])
        recheck(self.input_source)
        require(original_fd_bytes(self.owner, self.input_reader, RECIPIENT_NORMAL_INPUT_LIMITS['execution'], self.input_reference) == raw, 'Actual same original phase file full readback differs')
        self.input_returned = True
        self.assert_original()
        return {'phase': 'source-phase-execution-delivered', 'sha256': sha256, 'reference': self.input_reference, 'nativeBindingSha256': self.normal.binding.context['nativeBindingSha256'], 'writerCloseReturned': True, 'installedFile': {'path': self.input_final_path, 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest(), 'native': original_normal_file_stat(os.fstat(self.input_reader['fd']))}}

    def assert_original(self):
        current = self._observe()
        require(canonical(current) == canonical(self.initial), 'SAME original phase/task/pipe/view changed')
        return current


def original_normal_root_files(owner, value, numbers):
    roots = {}
    require(type(value['roots']) is list and 1 <= len(value['roots']) <= 16, 'Complete actual source root descriptors required')
    for row in value['roots']:
        exact_dict(row, ('ordinal', 'filesystemUuid', 'fd', 'identity'))
        require(type(row['ordinal']) is int and 0 <= row['ordinal'] <= 15 and (row['ordinal'] not in roots) and (row['fd'] not in numbers) and (not any((root['file']['fd'] == row['fd'] for root in roots.values()))), 'Distinct original root ordinal/FD required')
        original = original_inherited_file(owner, row['fd'], 'fixed-normal-source-root', directory=True)
        require(original_normal_file_stat(os.fstat(original['fd'])) == row['identity'], 'Original root changed before actual view')
        roots[row['ordinal']] = {'file': original, 'filesystemUuid': canonical_uuid(row['filesystemUuid'])}
    return roots


def run_original_normal_configuration_child():
    if not (len(sys.argv) == 4 and sys.argv[:2] == [FIXED_SOURCE, '--original-normal-configuration-child'] and all((re.fullmatch('[1-9][0-9]*', value) for value in sys.argv[2:]))):
        return 64
    owner = Custody()
    install_original_custody_signals(owner)
    try:
        launch = original_inherited_file(owner, int(sys.argv[2]), 'fixed-normal-launch')
        raw = original_fd_bytes(owner, launch, 131072)
        value = object_exact(raw, ('version', 'profile', 'nonce', 'context', 'deadlineMonotonicNs', 'inputFds', 'moduleFds', 'outputFd', 'receiverFd', 'roots'))
        require(value['context'].get('purpose') == 'source-Q', 'Only genuine source normal-view child context')
        require(value['version'] == 1 and value['profile'] == 'gaia-original-normal-view-launch-v1' and (type(value['deadlineMonotonicNs']) is str) and re.fullmatch('[1-9][0-9]{0,29}', value['deadlineMonotonicNs']) and (type(value['nonce']) is str) and re.fullmatch('[A-Za-z0-9_-]{43}', value['nonce']), 'Fixed bounded original launch profile/deadline required')
        owner.deadline = int(value['deadlineMonotonicNs']) / 1000000000
        owner.live()
        profile = CleanProfile(owner)
        channel = OriginalNormalConfigurationChannel.from_original_inherited(owner, int(sys.argv[3]))
        require(type(value['inputFds']) is list and len(value['inputFds']) == 6 and (type(value['moduleFds']) is list) and (len(value['moduleFds']) == len(profile.normal_modules)), 'Exact fixed original input/module FD membership required')
        numbers = value['inputFds'] + value['moduleFds'] + [value['outputFd'], value['receiverFd'], int(sys.argv[2]), int(sys.argv[3])]
        require(len(numbers) == len(set(numbers)) and all((type(fd) is int and fd >= 3 for fd in numbers)), 'Distinct actual original inherited FD set required')
        inputs = [original_inherited_file(owner, fd, 'fixed-normal-input') for fd in value['inputFds']]
        modules = [original_inherited_file(owner, fd, 'fixed-normal-module') for fd in value['moduleFds']]
        output = original_inherited_file(owner, value['outputFd'], 'fixed-normal-result', writable=True)
        require(os.fstat(output['fd']).st_size == 0, 'Actual original result writer must still be empty before graph')
        receiver_file = original_inherited_file(owner, value['receiverFd'], 'fixed-selected-receiver')
        receiver = object_exact(original_fd_bytes(owner, receiver_file, 262144), ('purpose', 'runtime', 'sha256'))
        require(receiver['purpose'] in ('source-Q',), 'Closed selected normal receiver purpose required')
        require(hashlib.sha256(canonical({'version': 1, 'profile': 'gaia-cold-normal-configuration-clean-receiver-v1', 'purpose': receiver['purpose'], 'runtime': receiver['runtime']})).hexdigest() == receiver['sha256'], 'Selected receiver hash differs')
        wrapper = original_typed_private_json(original_fd_bytes(owner, inputs[2], 262144))
        context = exact_dict(value['context'], ('purpose', 'operationId', 'sourceCutSha256', 'sourceImagesSha256', 'nativeBindingSha256'))
        require(context['purpose'] in ('source-Q',) and receiver['purpose'] == context['purpose'] and (wrapper['purpose'] == context['purpose']) and (wrapper['operationId'] == context['operationId']) and (wrapper['actualNativeBirthBindingSha256'] == context['nativeBindingSha256']) and (wrapper['sourceCutSha256'] == context['sourceCutSha256']) and (wrapper['sourceImagesSha256'] == context['sourceImagesSha256']), 'SAME actual source-Q wrapper/cut/native child required')
        qualification = original_typed_private_json(original_fd_bytes(owner, inputs[3], 65536))
        ancestor = original_typed_private_json(original_fd_bytes(owner, inputs[4], 65536))
        execution = original_typed_private_json(original_fd_bytes(owner, inputs[5], 1048576))
        environment = original_normal_execution_environment(execution['environment'])
        require(execution['process']['execArgv'] in ([], ['--expose-gc']), 'Only independently observed known Node flags permitted')
        require(qualification['cleanReceiverProfileSha256'] == receiver['sha256'] and receiver['runtime']['guestBootstrap'] == profile.profile['guestBootstrap'], 'Actual selected clean receiver/profile differs')
        source_raw = base64.b64decode(wrapper['privateOriginalInput'], validate=True)
        require(hashlib.sha256(source_raw).hexdigest() == wrapper['originalInputSha256'] and len(source_raw) == wrapper['originalInputBytes'], 'Actual original source record bytes differ')
        source = original_typed_private_json(source_raw)
        roots = original_normal_root_files(owner, value, numbers)
        view_owner = OriginalNormalReadonlyView(owner, context, ancestor, source['backend']['filesystemNamespace'], roots, execution['cwd'])
        apparmor = OriginalNormalAppArmorProfile(owner, qualification)
        view = view_owner.enter_original()
        channel.send(channel.records[0], {'version': 1, 'type': 'view-born', 'nonce': value['nonce'], 'operationId': context['operationId'], 'sourceCutSha256': context['sourceCutSha256'], 'actualNativeBirthBindingSha256': context['nativeBindingSha256'], 'launchSpecSha256': hashlib.sha256(raw).hexdigest(), 'view': view})
        ready_keys = ('version', 'type', 'nonce', 'operationId', 'descriptorSha256', 'descriptorBytes', 'rightsCount')
        ready_keys += ('phaseExecution',)
        ready, rights = channel.receive(channel.records[0], ready_keys, 1)
        require(ready['version'] == 1 and ready['type'] == 'descriptor-ready' and (ready['nonce'] == value['nonce']) and (ready['operationId'] == context['operationId']) and (ready['rightsCount'] == 1), 'SAME final descriptor role required')
        descriptor = rights[0]
        descriptor_raw = original_fd_bytes(owner, descriptor, 131072, {'sha256': ready['descriptorSha256'], 'bytes': ready['descriptorBytes']})
        require(len(descriptor_raw) == ready['descriptorBytes'], 'Actual descriptor length differs')
        observed = object_exact(descriptor_raw, ('version', 'profile', 'purpose', 'operationId', 'sourceImagesSha256', 'sourceCutSha256', 'actualNativeBirthBindingSha256', 'toolProfile', 'moduleCatalog', 'sourceRuntimeWrapper', 'credentialQualification', 'executionInput', 'view', 'cleanReceiverProfile', 'ancestorContext', 'receiverLaunch'))
        require(observed['version'] == 2 and observed['profile'] == 'gaia-original-normal-configuration-child-v2' and (observed['purpose'] == context['purpose']) and (observed['view'] == view) and (observed['operationId'] == context['operationId']) and (observed['actualNativeBirthBindingSha256'] == context['nativeBindingSha256']) and (observed['cleanReceiverProfile'] == receiver), 'Actual new descriptor detached from original child view/receiver')
        accept_original_receiver_launch(owner, channel, descriptor, observed, qualification)
        if context['purpose'] in ('source-Q',):
            actual = exact_dict(ready['phaseExecution'], ('path', 'reference', 'native', 'phaseObservationSha256'))
            expected_path = '/run/gaia-recovery/original-normal-execution-input.json'
            origin = 'source-original'
            require(actual['path'] == expected_path and observed['executionInput'] == {**actual['reference'], 'origin': origin}, 'Only SAME final fixed clean phase input may replace execution slot')
            old_execution = inputs[-1]
            owner.close(old_execution)
            selected = protected_file(owner, expected_path, actual['reference']['sha256'], 1048576)
            require(original_normal_file_stat(os.fstat(selected['fd'])) == actual['native'] and selected['stat'].st_uid == selected['stat'].st_gid == 0 and (selected['stat'].st_mode == 33024) and (selected['stat'].st_nlink == 1), 'Actual child clean reader must equal SAME original parent phase FD')
            raw_phase = original_fd_bytes(owner, selected, 1048576, actual['reference'])
            phase_execution = original_typed_private_json(raw_phase)
            phase_environment = require_original_source_phase_execution(execution, phase_execution, observed['receiverLaunch']['bootstrap']['invocationId'], observed['receiverLaunch']['bootstrap']['pid'], qualification['backendRecordSha256'], actual['phaseObservationSha256'])
            inputs[-1] = selected
            execution, environment = (phase_execution, phase_environment)
        channel.send(channel.records[0], {'version': 1, 'type': 'descriptor-received', 'nonce': value['nonce'], 'descriptorSha256': ready['descriptorSha256']})
        approved, extra = channel.receive(channel.records[0], ('version', 'type', 'nonce', 'descriptorSha256'), 0)
        require(not extra and approved == {'version': 1, 'type': 'exec-approved', 'nonce': value['nonce'], 'descriptorSha256': ready['descriptorSha256']}, 'Sole original exec approval required')
        apparmor.select_original_on_exec()
        drop_original_normal_credentials(owner, qualification)
        os.chdir(execution['cwd'])
        inherited = (descriptor['fd'], *(file['fd'] for file in inputs), output['fd'], *(file['fd'] for file in modules))
        argv = [FIXED_NODE, *execution['process']['execArgv'], FIXED_COLLECTOR, '--original-normal-configuration', *(str(fd) for fd in inherited)]
        exec_original_normal_node(owner, profile.node, profile.collector, qualification, argv, environment, inherited)
    except BaseException as error:
        owner.hold(error)


def run_original_cold_bootstrap():
    if sys.argv != [FIXED_SOURCE, '--cold-control-once']:
        return 64
    owner = Custody()
    owner.deadline = time.monotonic() + 7200
    install_original_custody_signals(owner)
    serial = binding = None
    try:
        profile = CleanProfile(owner)
        serial = Serial(owner)
        serial.write(b'GCBOOT02')
        command = serial.control(('version', 'phase', 'purpose', 'operationId', 'sourceCutSha256', 'sourceImagesSha256', 'nativeBindingSha256', 'guestBootstrap', 'toolProfileSha256', 'schemaProfileSha256', 'layoutProfileSha256', 'diskAssociations', 'engineAssociations', 'sourceDisks'))
        binding = OriginalGuestBinding(owner, profile, command)
        serial.reply(binding.acquire())
        while True:
            owner.live()
            command = serial.phase_command()
            phase = command['phase']
            if phase == 'reserve-original-input':
                serial.reply(binding.reserve_source_runtime(command))
            elif phase == 'install-original-input':
                serial.reply(binding.install_source_runtime(command))
            elif phase == 'reserve-source-normal-inputs':
                require(binding.normal_private_inputs is None, 'Original source private inputs are once-only')
                binding.normal_private_inputs = OriginalSourceNormalPrivateInputs(binding, command['references'])
                serial.reply(binding.normal_private_inputs.reservation())
            elif phase == 'install-source-normal-input':
                require(type(binding.normal_private_inputs) is OriginalSourceNormalPrivateInputs, 'Original source private input reservation missing')
                serial.reply(binding.normal_private_inputs.install(command))
            elif phase == 'prepare-source-normal-view':
                serial.reply(binding.prepare_original_source_normal_view(command))
            elif phase == 'assert-source-normal-phase':
                serial.reply(binding.assert_original_source_normal_phase(command['sha256']))
            elif phase == 'source-normal-phase-END':
                serial.reply(binding.assert_original_source_normal_phase(command['sha256'], final=True))
            elif phase in ('reserve-source-phase-execution', 'install-source-phase-execution'):
                require(type(binding.normal_configuration) is OriginalSourceNormalConfiguration and type(getattr(binding.normal_configuration, 'execution_phase', None)) is OriginalSourceConfigurationExecutionPhase, 'SAME actual privately held paused Q phase required before input delivery')
                original_phase = binding.normal_configuration.execution_phase
                if phase == 'reserve-source-phase-execution':
                    serial.reply(original_phase.reserve_original_execution_file(command['sha256'], command['reference']))
                else:
                    serial.reply(original_phase.install_original_execution_file(command['sha256'], command['reference'], command['file']))
            elif phase == 'execute-source-normal-view':
                require(type(binding.normal_configuration) is OriginalSourceNormalConfiguration, 'SAME actually prepared Q normal owner required before original exec')
                serial.reply(binding.normal_configuration.execute_original_configuration_phase(command['sha256']))
            elif phase == 'collector-begin':
                binding.start_original_source_collection(command, serial)
                binding.observe_original_source_collection_complete(serial)
            elif phase == 'consumer-END':
                require(type(command['version']) is int and command['version'] == 2 and (command['type'] == 'consumer-end'), 'Original consumer END required')
                end = {key: command[key] for key in ('version', 'type', 'nonce', 'streamSha256')}
                serial.reply(binding.finish_original_source_collection(end))
            elif phase == 'close-observations':
                owner.live()
                result = binding.close_original_source_observations(command)
                serial.reply(result)
                termios.tcsetattr(serial.fd, termios.TCSANOW, serial.original_settings)
                owner.close(serial.original)
                require(all((item['returned'] and item['closeReturned'] or (not item['returned'] and item.get('noFd', False)) for item in owner.files)), 'Original terminal FD close ACK missing')
                return 0
            else:
                require(False, 'Unrecognized original recovery phase')
    except BaseException as original:
        owner.hold(original)
if __name__ == '__main__':
    if sys.argv[1:2] == ['--original-normal-configuration-child']:
        raise SystemExit(run_original_normal_configuration_child())
    else:
        raise SystemExit(run_original_cold_bootstrap())
