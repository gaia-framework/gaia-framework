/** Expected optimistic-concurrency outcome; stale connections cannot mutate current voice work. */
export class VoiceStateConflictError extends Error {
  constructor(readonly reason: 'generation' | 'task_revision') {
    super(reason === 'generation' ? 'Obsolete voice session generation' : 'Obsolete voice task revision');
    this.name = 'VoiceStateConflictError';
  }
}
