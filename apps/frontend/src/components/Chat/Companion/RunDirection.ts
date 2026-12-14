import type { RunChatService } from '../../../services/RunChatService';
import type { CompanionPreferences } from '../../../types';
import { copyDirection, copyPerformance, validDirection, type Direction, type PoseChoice } from '../../../utils/voice/companionDirection';
import type { Work } from './activity';

type Request = Parameters<RunChatService['decideCompanion']>[1];
type Decide = (runId: string, input: Request, signal: AbortSignal) => Promise<unknown>;

// Show progress immediately, but skip paid interpretation for very short replies.
const dialogueDelay = 650;

/** One director per signed-in shell. Keeps approved pose labels only.
 * Remounting the canvas or replaying stream events cannot repeat a paid decision. */
export class RunDirection {
  private readonly sent = new Map<string, Set<string>>();
  private context?: { conversation: string; previous: Direction; recent: PoseChoice[] };
  private active?: AbortController;
  private lastRequest = -Infinity;
  private timer?: ReturnType<typeof setTimeout>;
  private step?: string;
  private afterDialogue?: () => void;

  stop(forget = false) {
    clearTimeout(this.timer);
    this.active?.abort();
    this.active = undefined;
    this.step = undefined;
    this.afterDialogue = undefined;
    if (forget) this.context = undefined;
  }

  update(work: Work, preferences: CompanionPreferences, decide: Decide, play: (cue: Direction) => void) {
    const { runId, conversationId, phase, started } = work;
    if (preferences.enabled === false || preferences.text !== 'expressive' || !work.expressive || preferences.still)
      return this.stop(true);
    if (this.context?.conversation !== conversationId) this.context = undefined;
    if (phase === 'cancelled' || phase === 'cancelling' || phase === 'detached' || phase === 'restoring' || phase === 'failed'
      || phase === 'waiting_for_budget' || phase === 'waiting_for_recovery')
      return this.stop(true);
    // A late decision must not restart the performance as the card closes.
    if (phase === 'completed') return this.stop();
    // Do not attach a stale reaction after returning to an older task.
    const used = this.sent.get(runId) ?? new Set<string>();
    const age = Date.now() - started;
    const dialogue = !used.has('dialogue') && age < 9500 && !work.ended && phase !== 'approval';
    const activity = phase === 'approval' ? phase
      : phase === 'researching' || phase === 'tool' ? phase : undefined;
    // A long tool may already be running before the initial decision
    // arrives. Retain only the latest activity, never the stream of events.
    if (phase !== 'approval' && this.step === runId + '/dialogue' && (this.active || dialogue)) {
      this.afterDialogue = activity ? () => this.update(work, preferences, decide, play) : undefined;
      return;
    }
    const key = dialogue ? 'dialogue' : activity;
    if (!key || used.has(key)) {
      if (!this.active || this.step !== runId + '/' + key) this.stop();
      return;
    }
    // Bound the cost even for long, repetitive tool loops. Never classify the text here.
    if (used.size >= 3 || (activity !== 'approval' && !dialogue && (used.has('tool') || used.has('researching')))) return;
    const step = runId + '/' + key;
    if (this.step === step) return;
    this.stop();
    this.step = step;
    if (dialogue && activity) this.afterDialogue = () => this.update(work, preferences, decide, play);
    const wait = Math.max(0, this.lastRequest + 2400 - Date.now(), dialogue ? dialogueDelay - age : activity === 'approval' ? 450 : 1400);
    this.timer = setTimeout(() => {
      if (document.hidden) { this.stop(); return; }
      used.add(key);
      this.sent.set(runId, used);
      if (this.sent.size > 128) this.sent.delete(this.sent.keys().next().value!);
      this.lastRequest = Date.now();
      const controller = this.active = new AbortController();
      this.timer = setTimeout(() => this.stop(), 3200);
      const input: Request = {
        style: preferences.style,
        ...(this.context ? { previous: this.context.previous, recent: this.context.recent } : {}),
        ...(dialogue ? { dialogue: true as const, personalize: preferences.personalize } : { activity: activity! }),
      };
      void Promise.resolve().then(() => decide(runId, input, controller.signal)).then(result => {
        if (controller.signal.aborted || document.hidden || !validDirection(result)) return;
        const previous = copyDirection(result);
        const recent = [...(this.context?.recent ?? []).slice(-3), { gesture: previous.gesture, face: previous.face }];
        this.context = { conversation: conversationId, previous, recent };
        play(copyPerformance(result));
        const follow = this.afterDialogue;
        if (follow) {
          this.stop();
          follow();
        }
      }).catch(() => {
        // A missing decision leaves the neutral activity pose. Don't retry or delay chat.
      }).finally(() => {
        if (this.active === controller) this.stop();
      });
    }, wait);
  }
}
