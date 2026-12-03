/** Only fixed workload display/profile custody enters Firefox; ambient loader/sandbox overrides do not. */
export function privateBrowserEnvironment(environment: NodeJS.ProcessEnv, uid: number | undefined): NodeJS.ProcessEnv {
  const authority = environment.XAUTHORITY;
  if (!Number.isSafeInteger(uid) || Number(uid) <= 0 || environment.DISPLAY !== ':99' || !authority
    || !/^\/run\/gaia-display\/session-[A-Za-z0-9]+\/authority$/.test(authority)) {
    throw new Error('Private browser requires its unprivileged workload display');
  }
  return { PATH: '/usr/bin:/bin', HOME: '/workspace-home', LANG: 'C.UTF-8', DISPLAY: ':99', XAUTHORITY: authority };
}
