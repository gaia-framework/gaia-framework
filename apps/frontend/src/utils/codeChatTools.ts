const chatTaskTools = [
  'list_code_targets', 'start_code_task', 'list_code_tasks', 'get_code_task_status',
  'continue_code_task', 'stop_code_task', 'get_code_task_results',
] as const;

const mutations = new Set(['start_code_task', 'continue_code_task', 'stop_code_task']);

export function taskToolsForPolicy(policy: 'confirm' | 'automatic') {
  return chatTaskTools.map(name => policy === 'automatic' && mutations.has(name) ? name + '_automatic' : name);
}

const labels = new Map([
  ['prepare_code_task', 'Draft coding task'],
  ['list_code_targets', 'Find approved repositories'],
  ['start_code_task', 'Start coding task'],
  ['list_code_tasks', 'Find tasks in this chat'],
  ['get_code_task_status', 'Check task status'],
  ['continue_code_task', 'Continue coding task'],
  ['stop_code_task', 'Stop coding task'],
  ['get_code_task_results', 'Read task results'],
]);

export function codeToolLabel(name?: string) {
  return name && labels.get(name.replace(/_automatic$/, ''));
}

export function isCodeChatTool(name: string) {
  return name === 'prepare_code_task' || name === 'gaiaCodeDelegation' || name === 'gaiaCodeChat' ||
    (name !== 'get_code_task_status' && labels.has(name)) ||
    (name.endsWith('_automatic') && mutations.has(name.slice(0, -10)));
}
