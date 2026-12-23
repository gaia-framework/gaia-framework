import { guiClick, guiType, guiScreenshot, guiDisplayInfo, guiDoubleClick, guiDrag, guiKeypress, guiMove,
  guiWait, guiScroll } from '@gaia-framework/action-executor-core';
import { gitConfig } from './actions/index.js';
import { prepareLocalDesktopSocket } from './isolated/local/LocalDesktopSocket.js';
import { createWorkloadActions } from './isolated/workload/createWorkloadActions.js';
import { workloadConfiguration } from './isolated/workload/WorkloadConfiguration.js';
import { WorkloadActionServer } from './isolated/workload/WorkloadActionServer.js';

/** Local Docker runs desktop applications and user commands here. The supervisor owns all callbacks. */
async function main(): Promise<void> {
  if (process.env.GAIA_LOCAL_DOCKER !== 'true') throw new Error('Local Docker workload requires explicit configuration');
  const { binding, gui, browser } = workloadConfiguration(process.env);
  if (gui || browser) throw new Error('Machine display options do not apply to local Docker');
  const desktop = process.env.GAIA_DISPLAY_BACKEND === 'x11';
  const socket = '/run/gaia-action/action.sock';
  const actions = createWorkloadActions('local-docker');
  actions.registerAction('git_config', gitConfig);
  if (desktop) {
    await prepareLocalDesktopSocket(socket);
    const handlers = { gui_click: guiClick, gui_type: guiType, gui_screenshot: guiScreenshot,
      gui_display_info: guiDisplayInfo, gui_double_click: guiDoubleClick, gui_drag: guiDrag,
      gui_keypress: guiKeypress, gui_move: guiMove, gui_wait: guiWait, gui_scroll: guiScroll };
    for (const [name, handler] of Object.entries(handlers)) actions.registerAction(name, handler);
  }
  const server = new WorkloadActionServer(socket, binding, '/workspace', actions, desktop, undefined, true);
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => { void server.stop().catch(() => { process.exitCode = 1; }); });
  }
  await server.start();
  console.log('Local Docker workload ready');
}

void main().catch(() => {
  console.error('Local Docker workload startup failed');
  process.exitCode = 1;
});
