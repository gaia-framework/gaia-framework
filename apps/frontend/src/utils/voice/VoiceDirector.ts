import { voiceTiming } from './voiceTiming';
import { copyDirection, copyPerformance, type Activity, speechTone, validDirection, type Style, type DecideMotion, type Direction, type Line, type PoseChoice } from './companionDirection';

type Row = Line & { key: string };

// One instance for the lifetime of a visible AI companion. Buffer just enough
// context to understand a follow-up, never the session history or raw audio.
export class VoiceDirector {
  private rows: Row[] = [];
  private version = 0;
  private waiting = false;
  private partial = false;
  private grace?: ReturnType<typeof setTimeout>;
  private previous?: Direction;
  // Only pose labels, no additional dialogue or audio.
  private recent: PoseChoice[] = [];
  private timer?: ReturnType<typeof setTimeout>;

  private activityTimer?: ReturnType<typeof setTimeout>;
  private inTask = false;
  private lastStart = -Infinity;
  private nextTaskAt = 0;
  private readonly tasks = new Map<string, Activity>();
  private active?: AbortController;
  private settled?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly decide: DecideMotion,
    private readonly show: (direction?: Direction) => void,
    private readonly initialStyle: Style = 'balanced',
    private readonly personalize = false,
  ) {}

  get tone() {
    return speechTone(this.previous?.mood);
  }

  caption(key: string, speaker: string, text: string, revision = false, final = false) {
    if (speaker !== 'assistant' && speaker !== 'user') return;
    const row = this.rows.find(item => item.key === key);
    if (row) {
      row.text = text.slice(-480);
      // The audio player or assistant caption can beat the caller's final
      // words. Let the same line finish without extending the grace period.
      if (speaker === 'user' && this.grace !== undefined && this.rows.findLast(r => r.speaker === 'user') === row) {
        this.partial = !final;
        if (final) this.dispatch();
        return;
      }
      // A delayed word can arrive after the reply starts. Keep it for
      // future context without triggering a second decision for this turn.
      if (row !== this.rows.at(-1) || (speaker === 'user' && !this.waiting)) return;
    } else {
      // The first observed update may belong to a row that started before
      // opt-in, during a hidden tab, or in a recovered snapshot.
      if (revision) return;
      this.rows.push({ key, speaker, text: text.slice(-480) });
      if (this.rows.length > 4) {
        // A burst of reply segments can arrive during the final-caption grace
        // period. Keep the caller eligible for revision and for this decision.
        const keepCaller = this.waiting && this.rows.findLastIndex(line => line.speaker === 'user') === 0;
        this.rows.splice(keepCaller ? 1 : 0, 1);
      }
    }

    if (speaker === 'user') {
      this.yieldFloor();
      this.waiting = true;
      this.partial = !final;
      // A settled caption can start the decision just before speech. A new
      // fragment cancels this lead-in. Partial captions alone wait for reply.
      if (final) this.settled = setTimeout(() => this.reply(), 350);
    } else if (this.waiting) {
      this.reply();
    }
  }

  reply() {
    if (!this.waiting || this.grace !== undefined) return;
    if (this.partial) {
      this.grace = setTimeout(() => this.dispatch(), 250);
      return;
    }
    this.dispatch();
  }

  private dispatch() {
    clearTimeout(this.grace);
    this.grace = undefined;
    this.waiting = false;
    clearTimeout(this.settled);
    this.request();
  }

  settle(direction: Direction) {
    if (this.previous && !this.active && !this.waiting)
      this.previous = { ...this.previous, mood: direction.mood, face: direction.face };
  }

  // Coalesce real task transitions. Never forward a run ID, tool arguments,
  // results or old captions. User speech has priority over background work.
  activity(run: string, activity: Activity) {
    const previous = this.tasks.get(run);
    if (previous === activity || (previous && ['completed', 'failed', 'cancelled'].includes(previous))) return;
    this.tasks.set(run, activity);
    if (this.tasks.size > 32) this.tasks.delete(this.tasks.keys().next().value!);
    clearTimeout(this.activityTimer);
    if (this.inTask) this.yieldFloor();
    const expires = performance.now() + 4800;
    const dispatch = () => {
      const now = performance.now();
      if (now >= expires || this.tasks.get(run) !== activity) return;
      if (this.active || this.waiting || now < this.nextTaskAt || now - this.lastStart < 850) {
        this.activityTimer = setTimeout(dispatch, 220);
        return;
      }
      this.nextTaskAt = now + 1800;
      this.request(activity);
    };
    this.activityTimer = setTimeout(dispatch, activity === 'working' ? 900 : 240);
  }

  private request(activity?: Activity) {
    this.inTask = !!activity;
    this.lastStart = performance.now();
    voiceTiming('companion.direction.request', { activity: !!activity, partial: !activity && this.partial });
    const controller = this.active = new AbortController();
    const current = ++this.version;
    const lines = activity ? [] : this.rows.map(({ speaker, text }) => ({ speaker, text }));
    const complete = (candidate?: unknown) => {
      if (this.version !== current) return;
      this.version++;
      clearTimeout(this.timer);
      this.active = undefined;
      this.inTask = false;
      const valid = validDirection(candidate);
      voiceTiming('companion.direction.result', {
        durationMs: Math.round(performance.now() - this.lastStart), valid,
        timeout: controller.signal.aborted, moving: valid && candidate.gesture !== 'rest',
      });
      if (valid) {
        this.previous = copyDirection(candidate);
        const { gesture, face } = this.previous;
        this.recent = [...this.recent.slice(-3), { gesture, face }];
        this.show(copyPerformance(candidate));
      } else this.show();
    };
    this.timer = setTimeout(() => { controller.abort(); complete(); }, 2900);
    // The model never blocks the audio player or the transcript callback.
    void Promise.resolve().then(() => {
      if (current !== this.version) return;
      return this.decide({
        previous: this.previous, recent: this.recent,
        ...(activity ? { activity, lines: [] as [] } : { lines, ...(this.personalize ? { personalize: true } : {}) }),
        style: this.previous?.style ?? this.initialStyle,
      }, controller.signal);
    }).then(complete, () => complete());
  }

  yieldFloor() {
    // Invalidate a late reaction to the preceding reply, without losing
    // the next user row if transcription got ahead of the audio meter.
    this.version++;
    clearTimeout(this.activityTimer);
    this.inTask = false;
    if (this.active) voiceTiming('companion.direction.cancelled');
    this.active?.abort();
    clearTimeout(this.grace);
    this.grace = undefined;
    this.active = undefined;
    clearTimeout(this.settled);
    clearTimeout(this.timer);
  }

  reset(keepMood = false) {
    this.yieldFloor();
    this.waiting = false;
    this.rows = [];
    // Barge-in cuts off the action, but the next reply still has a baseline.
    // All transcript fragments are discarded on either kind of reset.
    this.recent = [];
    if (!keepMood) {
      this.previous = undefined;
      this.tasks.clear();
      this.nextTaskAt = 0;
    }
  }
}
