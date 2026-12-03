import { expect } from 'chai';
import {
  buildDockerRunArguments,
  resolveDockerExecutable,
  resolveDockerRuntimeUser,
} from './DockerRuntimeExecutor.js';

describe('buildDockerRunArguments', () => {
  it('builds a hardened argument array without interpreting script or path metacharacters', () => {
    const args = buildDockerRunArguments({
      containerName: 'gaia-runtime-test', expiresAt: '2026-08-16T12:00:00.000Z', networkMode: 'none',
      memoryMb: 512, cpus: 1, pidsLimit: 64, tmpfsMb: 32,
      inputPath: 'C:\\Temp\\input & echo owned.js', inputTarget: '/runtime/input/script.js',
      internalDirectory: 'C:\\Temp\\internal', outputDirectory: 'C:\\Temp\\output', user: '1000:1000',
      image: 'node-runtime@sha256:abc', command: ['/usr/bin/env', 'node', '/runtime/input/script.js', '; touch /tmp/owned'],
    });

    expect(args).to.include.members([
      '--read-only', 'none', 'ALL', 'no-new-privileges', '512m', '64', '1000:1000',
      'node-runtime@sha256:abc', '; touch /tmp/owned',
    ]);
    expect(args[args.indexOf('--network') + 1]).to.equal('none');
    expect(args).to.include('type=bind,source=C:\\Temp\\output,target=/runtime/output');
    expect(args.filter(value => value === 'run')).to.have.length(1);
    expect(args.join('\n')).to.not.include('/bin/sh\n-c');
  });
});

describe('resolveDockerRuntimeUser', () => {
  it('preserves a non-root host identity', () => {
    expect(resolveDockerRuntimeUser(1000, 1001)).to.equal('1000:1001');
  });

  it('uses the image non-root identity when the backend is root', () => {
    expect(resolveDockerRuntimeUser(0, 0)).to.be.undefined;
    expect(resolveDockerRuntimeUser(0, 1000)).to.be.undefined;
  });

  it('preserves a non-root UID even when the process belongs to group zero', () => {
    expect(resolveDockerRuntimeUser(1000, 0)).to.equal('1000:0');
  });

  it('uses the image identity on platforms without POSIX identities', () => {
    expect(resolveDockerRuntimeUser()).to.be.undefined;
  });
});

describe('resolveDockerExecutable', () => {
  it('selects the first existing absolute platform candidate', () => {
    const executable = resolveDockerExecutable(
      ['/fixed/missing/docker', '/fixed/trusted/docker'],
      candidate => candidate === '/fixed/trusted/docker',
    );

    expect(executable).to.equal('/fixed/trusted/docker');
  });

  it('fails closed instead of searching PATH', () => {
    expect(() => resolveDockerExecutable(['/fixed/missing/docker'], () => false))
      .to.throw('Docker runtime is unavailable');
  });
});
