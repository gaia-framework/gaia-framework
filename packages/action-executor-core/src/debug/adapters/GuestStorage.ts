// Docker creates a fresh, private tmpfs for each debugger. These paths form the
// image contract shared by compilers and launch configurations inside the guest.
const scratch = '/tmp';
const privateMount = 'rw,nosuid,nodev,uid=1000,gid=1000,mode=0700';

export const guestStorage = {
  dotnet: scratch + '/app',
  java: scratch + '/classes',
  typescript: scratch + '/generated',
} as const;

export function guestMounts(capacity: number, native: boolean) {
  const mounts = [
    '--tmpfs',
    scratch + ':' + privateMount + ',size=512m',
    '--tmpfs',
    '/work:' + privateMount + ',size=' + capacity + 'm',
  ];
  if (native) mounts.push('--tmpfs', '/build:' + privateMount + ',exec,size=128m');
  return mounts;
}
