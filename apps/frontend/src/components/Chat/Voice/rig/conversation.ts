import { reservedMood, type Direction as MotionCue, type Delivery, type Expression, type Mood, type Style } from '../../../../utils/voice/companionDirection';
import type { Acting } from './gesture';
import type { Frame } from './mountRig';

type Sound = Frame['sound'];
const damp = (current: number, target: number, rate: number, dt: number) =>
  current + (target - current) * (1 - Math.exp(-rate * dt));

const quickFaces: Expression[] = ['Startled', 'Wink', 'Amazed', 'Adoring', 'Spark', 'Excited', 'Skeptical', 'PleasantSurprise', 'Sheepish', 'Realization', 'SuppressedAmusement'];

// One clock per visible companion, independent of transcript delivery and
// screen refresh rate. No words, audio, or turn history enter the worker.
export class Conversation {
  private age = 0;
  private away = 0;
  private pending?: MotionCue;
  private lead = 0;
  private pendingId?: number;
  private pendingIntro = false;
  cueId?: number;
  intro = false;
  private look?: Expression;
  private listeningFace?: Expression;
  private sinceCue = Infinity;
  private sinceGesture = Infinity;
  private sinceSpeech = Infinity;
  private sinceStress = Infinity;
  private sincePhrase = Infinity;
  private voiced = 0;
  private loud = false;
  private level = 0;
  private weight = 0;
  private stillness = 0;
  private attentionAt = Infinity;
  private acknowledgments = 0;
  private phraseLift = 0;
  private phraseFollow = 0;
  private visits = 0;
  private blinkAt = 2.65;
  private blinks = 0;
  private beat = 0;
  private phrases = 0;
  private discreet = false;
  phase = 'idle';
  style: Style = 'balanced';
  delivery: Delivery = 'natural';
  behavior = 'resting';

  interrupt(reset: boolean) {
    this.pending = this.look = this.listeningFace = undefined;
    this.pendingId = this.cueId = undefined;
    this.pendingIntro = this.intro = false;
    this.sinceCue = this.sinceSpeech = this.sinceStress = Infinity;
    this.sinceGesture = reset ? Infinity : 0;
    this.phase = 'idle';
    this.away = this.voiced = this.weight = this.level = 0;
    this.loud = this.discreet = false;
    this.phraseLift = this.phraseFollow = 0;
    this.delivery = 'natural';
    if (reset) {
      this.style = 'balanced';
      this.sincePhrase = Infinity;
      this.phrases = this.visits = this.beat = this.acknowledgments = 0;
    }
  }

  private advancePhase(raw: string, dt: number) {
    // A breath doesn't begin another turn. A new speaker takes priority
    // immediately, but wait before declaring a pause or a thinking pose.
    this.away = raw === this.phase ? 0 : this.away + dt;
    const wait = raw === 'attend' || raw === 'speaking' ? 0
      : this.phase === 'attend' ? .33 : this.phase === 'speaking' ? .31 : .12;
    if (raw !== this.phase && this.away >= wait) {
      if (this.phase !== 'attend' || raw !== 'busy') this.listeningFace = undefined;
      this.phase = raw;
      this.away = 0;
      if (raw === 'attend') {
        this.pending = this.look = undefined;
        this.sinceCue = Infinity;
        this.voiced = 0;
        this.visits++;
        this.acknowledgments++;
        this.attentionAt = this.age + 1.7 + .43 * Math.sin(this.visits * 2.17);
      }
      if (raw === 'speaking' && this.sinceSpeech > 1.2) this.voiced = 0;
      // Shift an approaching blink toward the conversational boundary.
      if (this.blinkAt - this.age > .3 && this.blinkAt - this.age < 1.4) this.blinkAt = this.age + .19;
    }
  }

  advance({ dt, sound, reaction, cueId, stepPhase }: Frame) {
    this.age += dt;
    this.sinceGesture += dt;
    this.sinceCue += dt;
    this.sincePhrase += dt;
    this.sinceStress += dt;
    this.sinceSpeech += dt;
    this.advancePhase(sound.phase, dt);
    if (reaction) {
      this.listeningFace = undefined;
      this.delivery = reaction.delivery ?? 'natural';
      this.style = reaction.style ?? this.style;
      this.discreet = this.delivery === 'still' || this.delivery === 'light';
      this.sinceCue = 0;
      this.look = reaction.face;
      this.pending = reaction;
      this.pendingId = cueId;
      this.pendingIntro = stepPhase === 'lead' || stepPhase === 'bridge';
      // Keep the expression readable through a brief cue. Let an in-flight
      // blink finish rather than popping the eyes open.
      const gap = this.blinkAt - this.age;
      if (gap > .1 && gap < .48) this.blinkAt = this.age + .54;
      // Land the expression first. A face-only response doesn't need
      // anticipation. Avoid queuing extra moves behind a superseded one.
      this.lead = reaction.gesture === 'rest' ? 0
        : this.pendingIntro ? .08 : this.delivery === 'emphatic' ? .07 : this.style === 'calm' ? .2 : .13;
    }
    if (this.sinceCue < this.lead || !this.pending) return;
    const cue = this.pending;
    this.pending = undefined;
    this.cueId = this.pendingId;
    this.intro = this.pendingIntro;
    if (cue.gesture !== 'rest') this.sinceGesture = 0;
    return cue;
  }

  // Only carry an unprompted listening gaze into the following pause.
  // Never replay a directed expression after a cue ends or is interrupted.
  get attentiveFace() { return this.listeningFace; }

  expression(face: Expression | undefined, baseline: Expression) {
    if (this.phase === 'attend' && !this.pending && !face) this.listeningFace = baseline;
    if (this.pending && this.look) return this.look;
    // Pictograms and a wink shouldn't last as long as a jump or a dance.
    if (face && quickFaces.includes(face) && this.sinceCue > (face === 'Realization' ? .94 : 1.28)) return baseline;
    return face ?? baseline;
  }

  blink() {
    if (this.age > this.blinkAt + .16) {
      this.blinks++;
      const interval = 3.86 + 1.15 * Math.sin(2.13 * this.blinks) + .61 * Math.sin(.78 * this.blinks);
      this.blinkAt = this.age + (this.blinks % 9 === 4 ? .29 : interval);
    }
    const d = this.age - this.blinkAt;
    const u = Math.min(1, Math.abs(d) / (d < 0 ? .098 : .145));
    return 1 - u * u * (3 - 2 * u);
  }

  shape(act: Acting, dt: number, sound: Sound, mood: Mood, cue?: string) {
    const speaking = this.phase === 'speaking';
    const listening = this.phase === 'attend';
    const soft = reservedMood(mood) || sound.tone === 'gentle';
    const calm = this.style === 'calm';
    const lively = this.style === 'lively';
    const level = sound.phase === 'speaking' ? Math.min(1, sound.level) : 0;
    this.level = damp(this.level, level, 6, dt);
    if (level > .06) {
      this.voiced += dt;
      this.sinceSpeech = 0;
    }
    if (listening && this.age > this.attentionAt + .55) {
      this.acknowledgments++;
      this.attentionAt = this.age + (soft || calm ? 6.5 : lively ? 3.8 : 4.3) + Math.cos(this.age * .72);
    }
    // Alternate a small, centered dip with listening on one ear. A breath
    // inside a turn eases into the acknowledgment instead of starting over.
    const side = this.acknowledgments % 3 === 1 ? 0 : this.acknowledgments % 3 === 2 ? -1 : 1;
    const distance = (this.age - this.attentionAt) / (side ? .49 : .36);
    const strength = soft || calm ? .49 : lively ? 1.12 : .89;
    const atRest = (!cue || cue === 'rest') && !this.pending;
    const attending = listening && atRest && Math.abs(distance) < 1;
    const accent = attending ? (.5 + .5 * Math.cos(Math.PI * distance)) * strength : 0;
    act.attention = side ? .43 * accent : accent;
    act.ear = side * accent;

    // Treat the first syllable, a pause and a short acknowledgement as
    // different from an explanation. Never start an arm phrase on a timer.
    if (listening && this.sinceCue === Infinity) this.discreet = false;
    const quiet = soft || calm || this.discreet || this.sinceGesture < 3.6;
    const restraint = quiet ? .96 : listening ? .68 : speaking ? .25 : .5;
    this.stillness = damp(this.stillness, restraint, 5, dt);
    this.weight = damp(this.weight, Math.min(1, this.level * 2.2) * (soft ? .43 : lively ? 1 : .84), 7, dt);
    // Follow the acoustic phrase, not each sample. Fast head inflection and
    // trailing chest release also give short, quiet replies some movement.
    const room = cue === 'rest' ? this.delivery === 'still' ? .35 : .66 : 1;
    const phrase = speaking && atRest ? Math.min(1, this.level * 1.85) * strength * room : 0;
    this.phraseLift = damp(this.phraseLift, phrase, phrase > this.phraseLift ? 8 : 4, dt);
    this.phraseFollow = damp(this.phraseFollow, this.phraseLift, 3.6, dt);
    act.inflection = this.phraseLift - this.phraseFollow;
    act.support = this.phraseFollow;
    act.energy = this.weight;
    act.stillness = this.stillness;
    const peak = level > Math.max(lively ? .37 : .46, this.level + .07);
    const stressed = !this.loud && peak;
    this.loud = this.loud ? level > .25 : peak;
    const free = speaking && !cue && !this.pending && this.voiced > .42 && this.sinceGesture > 1.8;
    if (free && stressed && this.sinceStress > (quiet ? 2.45 : (lively ? 1.15 : 1.56) + .51 * Math.sin(this.beat * 2.2))) {
      if (this.delivery !== 'still' || !this.discreet) {
        act.beats.push({ at: act.s, weight: level * (quiet ? .53 : .95) });
        if (act.beats.length > 4) act.beats.shift();
        this.sinceStress = 0;
        this.beat++;
      }
      const separation = (lively ? 3.9 : 5.8) + 1.05 * Math.sin(1.72 * this.phrases);
      if (!quiet && this.voiced > (lively ? .84 : 1.25) && this.sincePhrase > separation) {
        const length = 1.51 + .27 * Math.sin(this.phrases * 2.6 + .3);
        act.clauses.push({ offset: act.s, end: act.s + length });
        if (act.clauses.length > 4) { act.clauses.shift(); act.variant++; }
        this.sincePhrase = 0;
        this.phrases++;
      }
    }
    this.behavior = this.pending ? 'noticing' : cue && cue !== 'rest' ? 'performing'
      : listening ? 'listening' : this.phase === 'busy' ? 'considering'
      : speaking ? quiet || cue === 'rest' ? 'quiet' : this.sincePhrase < 1.8 ? 'emphasizing' : 'speaking'
      : this.sinceSpeech < 1.55 ? 'settling' : 'resting';
  }
}
