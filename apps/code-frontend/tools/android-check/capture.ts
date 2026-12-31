// Run with Node 24 from a trusted checkout, outside the web server.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  lstatSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import { once } from 'node:events';

const [source, output, layout = 'phone'] = process.argv.slice(2);
if (
  !source ||
  !output ||
  !/\.png$/i.test(output) ||
  existsSync(output) ||
  !['phone', 'tablet'].includes(layout)
)
  throw new Error('Usage: node capture.ts trusted.html new.png [phone|tablet]');
const info = lstatSync(source);
if (!info.isFile() || info.size > 256 * 1024) throw new Error('Expected a static HTML file up to 256 KiB.');
const html = readFileSync(source);
if (!process.env.ANDROID_HOME || !process.env.JAVA_HOME) throw new Error('Set ANDROID_HOME and JAVA_HOME.');
const sdk = resolve(process.env.ANDROID_HOME),
  jdk = resolve(process.env.JAVA_HOME);
const tmp = mkdtempSync(
  join(process.env.GAIA_PREVIEW_TEMP ? resolve(process.env.GAIA_PREVIEW_TEMP) : tmpdir(), 'gaia-preview-'),
);
const target = resolve(output);
const exe = (path: string) => path + (process.platform === 'win32' ? '.exe' : '');
const bin = (name: string) => exe(join(jdk, 'bin', name));
const tools = join(sdk, 'build-tools', '37.0.0'),
  jar = join(sdk, 'platforms', 'android-37.0', 'android.jar');
const profile = 'gaia_' + randomBytes(8).toString('hex');
const image = 'system-images/android-37.0/google_apis_playstore/x86_64/';
const run = (program: string, args: string[]) =>
  execFileSync(program, args, {
    cwd: program === adb ? sdk : tmp,
    windowsHide: true,
    timeout: 60000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const adb = exe(join(sdk, 'platform-tools', 'adb'));
const packageId = 'org.gaiaframework.previewcheck';
let emulator;
let shutdownPending = false;
try {
  if (!existsSync(join(sdk, image, 'system.img')))
    throw new Error('Install the API 37.0 Google Play x86_64 image.');
  mkdirSync(join(tmp, 'assets'));
  writeFileSync(join(tmp, 'assets/preview.html'), html);
  run(bin('javac'), [
    '-source',
    '17',
    '-target',
    '17',
    '-classpath',
    jar,
    '-d',
    '.',
    join(import.meta.dirname, 'Preview.java'),
  ]);
  const classes = join(tmp, 'org/gaiaframework/previewcheck');
  run(bin('java'), [
    '-cp',
    join(tools, 'lib/d8.jar'),
    'com.android.tools.r8.D8',
    '--lib',
    jar,
    '--min-api',
    '33',
    '--output',
    '.',
    ...readdirSync(classes).map((n) => join(classes, n)),
  ]);
  run(exe(join(tools, 'aapt2')), [
    'link',
    // Only the disposable emulator APK needs run-as to read its private capture.
    '--debug-mode',
    '-I',
    jar,
    '--manifest',
    join(import.meta.dirname, 'AndroidManifest.xml'),
    '-A',
    'assets',
    '-o',
    'base.apk',
  ]);
  run(bin('jar'), ['uf', 'base.apk', 'classes.dex']);
  run(exe(join(tools, 'zipalign')), ['4', 'base.apk', 'aligned.apk']);
  const password = randomBytes(20).toString('hex');
  run(bin('keytool'), [
    '-genkeypair',
    '-keystore',
    'temp.p12',
    '-storepass',
    password,
    '-alias',
    'preview',
    '-keyalg',
    'RSA',
    '-dname',
    'CN=Ephemeral',
    '-validity',
    '1',
  ]);
  run(bin('java'), [
    '-jar',
    join(tools, 'lib/apksigner.jar'),
    'sign',
    '--ks',
    'temp.p12',
    '--ks-pass',
    'pass:' + password,
    '--out',
    'preview.apk',
    'aligned.apk',
  ]);
  const avd = join(tmp, profile + '.avd');
  mkdirSync(avd);
  writeFileSync(
    join(tmp, profile + '.ini'),
    'avd.ini.encoding=UTF-8\npath=' + avd + '\ntarget=android-37.0\n',
  );
  const [width, height, density] = layout === 'phone' ? [1080, 2340, 440] : [1920, 1200, 240];
  writeFileSync(
    join(avd, 'config.ini'),
    [
      'AvdId=' + profile,
      'abi.type=x86_64',
      'hw.cpu.arch=x86_64',
      'image.sysdir.1=' + image,
      'tag.id=google_apis_playstore',
      'hw.lcd.width=' + width,
      'hw.lcd.height=' + height,
      'hw.lcd.density=' + density,
      'hw.ramSize=3072',
      'hw.cpu.ncore=4',
      'vm.heapSize=256',
      'PlayStore.enabled=true',
      'hw.gpu.enabled=yes',
      'skin.dynamic=yes',
      'hw.keyboard=yes',
      'disk.dataPartition.size=8G',
      'hw.camera.back=none',
      'hw.camera.front=none',
      '',
    ].join('\n'),
  );
  if (!existsSync(exe(join(sdk, 'emulator/emulator')))) throw new Error('Install Android Emulator');
  const devices = run(adb, ['devices']).toString();
  const port = Array.from({ length: 20 }, (_, i) => 5560 + i * 2).find(
    (p) => !devices.includes('emulator-' + p),
  );
  if (!port) throw new Error('No emulator port available');
  const device = (...args: string[]) => run(adb, ['-s', 'emulator-' + port, ...args]);
  emulator = spawn(
    exe(join(sdk, 'emulator/emulator')),
    [
      '-avd',
      profile,
      '-port',
      String(port),
      '-no-window',
      '-no-snapshot',
      '-no-audio',
      '-gpu',
      'swiftshader',
      '-no-boot-anim',
      '-no-metrics',
    ],
    {
      // The emulator may keep helper processes alive after shutdown on Windows.
      // Their working directory must not hold a handle to the temporary AVD.
      cwd: sdk,
      env: { ...process.env, ANDROID_AVD_HOME: tmp },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const diagnostics = (data: Buffer) => {
    const msg = String(data);
    if (/ERROR|FATAL|PANIC/i.test(msg)) console.warn(msg.slice(0, 500));
  };
  emulator.stderr.on('data', diagnostics);
  emulator.stdout.on('data', diagnostics);
  const isOurs = () => {
    try {
      return (
        device('emu', 'avd', 'name')
          .toString()
          .split(/[\r\n]/)[0] === profile
      );
    } catch {
      return false;
    }
  };
  try {
    let booted = false;
    for (let n = 0; n < 220; n++) {
      if (emulator.exitCode !== null) throw new Error('Temporary emulator exited');
      try {
        if (device('shell', 'getprop', 'sys.boot_completed').toString().trim() === '1') {
          booted = true;
          break;
        }
      } catch {}
      await pause(1000);
    }
    if (!booted || !isOurs()) throw new Error('Temporary emulator unavailable');
    device('install', join(tmp, 'preview.apk'));
    device('shell', 'am', 'start', '-W', '-n', packageId + '/.Preview');
    for (let n = 0; n < 60; n++) {
      await pause(500);
      let png;
      try {
        png = device('exec-out', 'run-as', packageId, 'cat', 'files/capture.png');
      } catch {
        continue;
      }
      if (png.length < 24 || png.toString('hex', 0, 8) !== '89504e470d0a1a0a') continue;
      writeFileSync(target, png, { flag: 'wx' });
      console.log(
        JSON.stringify({
          layout,
          api: device('shell', 'getprop', 'ro.build.version.sdk').toString().trim(),
          width: png.readUInt32BE(16),
          height: png.readUInt32BE(20),
          sourceSha256: createHash('sha256').update(html).digest('hex'),
          pngSha256: createHash('sha256').update(png).digest('hex'),
        }),
      );
      break;
    }
    if (!existsSync(target)) throw new Error('WebView did not produce a capture');
  } finally {
    if (isOurs()) device('emu', 'kill');
    else if (emulator.exitCode === null) emulator.kill();
    if (emulator.exitCode === null && emulator.signalCode === null)
      await Promise.race([once(emulator, 'exit'), pause(20000, null, { ref: false })]);
  }
} finally {
  shutdownPending = emulator?.exitCode === null && emulator.signalCode === null;
  if (shutdownPending) console.warn('Emulator shutdown unconfirmed. Scratch retained at ' + tmp);
  else await rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}

if (shutdownPending) process.exitCode = 1;
