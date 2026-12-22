import type { MediaDto, ScheduledTask } from '@gaia-framework/browser-sdk';
import type { ServicesContextValue } from '../../../contexts/ServicesContext';
import { formatBytes, mediaTitle } from '../../../pages/LibraryPage/mediaPresentation';
import { formatTaskTime, taskText } from '../../../pages/Tasks/taskPresentation';

export const destinations = {
  tasks: { name: 'tasks', link: '/tasks?view=all', page: 'Tasks' },
  workflows: { name: 'workflows', link: '/workflows', page: 'Workflows' },
  devices: { name: 'devices', link: '#settings/connected-devices', page: 'Device settings' },
  approvals: { name: 'pending chat approvals', link: '/activity', page: 'Activity' },
  image: { name: 'images', link: '/library', page: 'Library' },
  media: { name: 'media', link: '/library', page: 'Library' },
} as const;

export type ResourceKind = keyof typeof destinations;
export type Resource = {
  id: string;
  title: string;
  status: string;
  detail?: string;
  link?: string;
  media?: MediaDto;
};

export type ResourcePage = { rows: Resource[]; cursor?: string | null; partial?: boolean };

function taskRow(task: ScheduledTask): Resource {
  const date = task.status === 'active' ? task.nextTriggerAt : task.lastTriggeredAt;
  const zone = task.schedule.timezone;
  return {
    id: task.id,
    title: taskText(task),
    status: task.status,
    detail: date ? [task.status === 'active' ? 'Next' : 'Last run', formatTaskTime(date, zone), zone].join(' · ') : '',
  };
}

// The URL and type must both come from an authorized Library result. Never resolve
// a reference, fetch a thumbnail or perform a search from model-provided strings.
function isPlayable(item: MediaDto, imagesOnly: boolean) {
  if (item.status !== 'ready' || !item.signedUrl || (imagesOnly && item.type !== 'image')) return false;
  if (!['image', 'audio', 'video'].includes(item.type) || !item.mimeType.startsWith(item.type + '/')) return false;
  if (item.type === 'image' && !/^image\/(png|jpe?g|webp|gif|avif)$/i.test(item.mimeType)) return false;
  try {
    const url = new URL(item.signedUrl, window.location.origin);
    return !url.username && !url.password && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && (url.origin === window.location.origin || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))));
  } catch {
    return false;
  }
}

export async function loadResources(
  services: ServicesContextValue, kind: ResourceKind, signal: AbortSignal, cursor?: string,
): Promise<ResourcePage> {
  switch (kind) {
    case 'tasks': {
      const tasks = await services.tasksService.list({ signal });
      return { rows: tasks.map(taskRow) };
    }
    case 'devices': {
      const devices = await services.connectedDevicesService.listDevices();
      return { rows: devices.map(device => ({
        id: device.id,
        title: device.label || device.deviceName || device.deviceKind || 'Connected device',
        status: device.status,
        detail: device.platform,
      })) };
    }
    case 'workflows': {
      const page = await services.workflowsService.listPage({ limit: 25, cursor }, { signal });
      return {
        cursor: page.nextCursor,
        rows: page.workflows.map(workflow => ({
          id: workflow.id,
          title: workflow.name,
          status: workflow.status === 'archived' ? 'Archived' : workflow.publishedVersion ? 'Published' : 'Draft',
          link: '/workflows/' + encodeURIComponent(workflow.id),
        })),
      };
    }
    case 'approvals': {
      const page = await services.activityService.list('now', cursor, { signal });
      return {
        cursor: page.nextCursor,
        partial: page.partial.length > 0,
        rows: page.items.flatMap(item => {
          if (item.source !== 'run' || item.status !== 'waiting_for_approval' || !item.conversationId || !item.sourceId) return [];
          const query = new URLSearchParams({ runId: item.sourceId });
          return [{
            id: item.id, title: 'Review in chat', status: 'Pending',
            detail: item.title + ' · ' + new Date(item.updatedAt).toLocaleString(),
            link: '/conversations/' + encodeURIComponent(item.conversationId) + '?' + query,
          }];
        }),
      };
    }
    case 'image':
    case 'media': {
      const page = await services.mediaService.listMedia({ cursor, limit: 25, type: kind === 'image' ? 'image' : undefined });
      return {
        cursor: page.nextCursor,
        rows: page.items.filter(item => isPlayable(item, kind === 'image')).map(item => ({
          id: item.id, title: mediaTitle(item), status: item.type, detail: formatBytes(item.fileSize), media: item,
        })),
      };
    }
  }
}
