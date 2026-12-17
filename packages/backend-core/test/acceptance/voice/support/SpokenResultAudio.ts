import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { trimReceiptLeadIn } from '../../../../src/core/infrastructure/ai/llm/providers/openai/live/OpenAILiveReceiptPlayback.js';
import { matchesReceiptSpeech } from '../../../../src/core/infrastructure/ai/llm/providers/openai/live/OpenAILiveReceiptVerification.js';
import OpenAI, { toFile } from 'openai';
import { pcmToWav } from '../../../../src/shared/utils/index.js';

// The 17 × 23 fixture accepts both the full number and the common spoken shorthand.
export const spokenCalculatorResult = /(?<![-−]\s*|\b(?:minus|negative)\s+|\d[.,])\b(?:391|three[\s\p{Pd}]+(?:hundred (?:and )?)?ninety[\s\p{Pd}]+one)\b(?![.,]\d)/iu;

function* audibleBlocks(pcm: Buffer, rate: number, from: number, until: number) {
  const block = Math.max(1, Math.floor(rate / 100));
  for (let frame = from; frame < until; frame += block) {
    const end = Math.min(frame + block, until);
    let energy = 0;
    for (let i = frame; i < end; i++) energy += (pcm.readInt16LE(i * 2) / 32768) ** 2;
    if (energy / (end - frame) > 0.002 ** 2) yield frame;
  }
}

interface ObservedWeather {
  location: string;
  temperature: number;
  unit: string;
  forecast: string[];
}

function* spokenTemperatures(transcript: string) {
  const integers = /-?\d+/g;
  const suffix = /(\.\d+)?\s*(?:degrees?\s*|°\s*)?(fahrenheit|celsius|f|c)\b/y;
  for (let integer = integers.exec(transcript); integer; integer = integers.exec(transcript)) {
    suffix.lastIndex = integers.lastIndex;
    const ending = suffix.exec(transcript);
    if (!ending) continue;

    // The next reading must start after this one's fractional digits and unit.
    integers.lastIndex = suffix.lastIndex;
    const [, fraction = '', unit] = ending;
    yield { temperature: Number(integer[0] + fraction), unit };
  }
}

/** Check the browser speaker independently of the assistant caption and tool-delivery events. */
export async function verifyWeatherPlayback(
  capture: { start: number; rate: number; pcm: string },
  resultAt: number,
  weather: ObservedWeather,
  client = new OpenAI({ maxRetries: 0, timeout: 30000 })
) {
  const offset = Math.max(0, Math.ceil((resultAt - capture.start) * capture.rate / 1000));
  const pcm = Buffer.from(capture.pcm, 'base64').subarray(offset * 2);
  assert(pcm.length, 'Missing weather audio after the lookup');
  const wav = pcmToWav(pcm, { numChannels: 1, sampleRate: capture.rate, bitDepth: 16 });
  const { text } = await client.audio.transcriptions.create({
    file: await toFile(wav, 'weather.wav'), model: 'whisper-1', language: 'en'
  });

  const heard = text.toLowerCase().replace(/(?:minus|negative)\s+|−/g, '-');
  const temperatures = [...spokenTemperatures(heard)];
  const unit = { imperial: 'f', metric: 'c' }[weather.unit];
  assert(unit && temperatures.length === 1 && temperatures[0].temperature === weather.temperature
    && temperatures[0].unit.startsWith(unit), 'Wrong or missing spoken temperature or unit: ' + text);

  const words: string[] = heard.match(/[a-z]+/g) ?? [];
  const city = weather.location.split(',')[0].trim().toLowerCase();
  assert((' ' + words.join(' ') + ' ').includes(' ' + city + ' '), 'Missing spoken city: ' + text);
  for (const condition of weather.forecast) {
    const alternatives = condition === 'Clouds' ? ['clouds', 'cloudy', 'overcast']
      : condition === 'Clear' ? ['clear', 'sunny'] : [condition.toLowerCase()];
    assert(alternatives.some(word => words.includes(word)), 'Missing spoken ' + condition + ': ' + text);
  }
  return text;
}

/** Browser output after dispatch, in ms from dispatch. A pause can split one sentence. */
export function playbackSpansAfter(capture: { start: number; rate: number; pcm: string }, dispatch: number) {
  const pcm = Buffer.from(capture.pcm, 'base64');
  const offset = Math.max(0, Math.ceil((dispatch - capture.start) * capture.rate / 1000));
  const spans: Array<{ startMs: number; endMs: number }> = [];

  for (const frame of audibleBlocks(pcm, capture.rate, offset, pcm.length / 2)) {
    const startMs = Math.round(capture.start + frame * 1000 / capture.rate - dispatch);
    const previous = spans.at(-1);
    if (previous && startMs - previous.endMs < 650) previous.endMs = startMs + 10;
    else spans.push({ startMs, endMs: startMs + 10 });
  }

  return spans;
}

/** Keep earlier acknowledgments out of a second transcription and its latency measurement. */
function lastUtterance(pcm: Buffer, rate: number) {
  let start: number | undefined;
  let previous = -Infinity;
  for (const frame of audibleBlocks(pcm, rate, 0, pcm.length / 2)) {
    if (frame - previous >= 0.3 * rate) start = frame;
    previous = frame;
  }

  return start;
}

function alignedPhrase(pcm: Buffer, rate: number, offset: number,
  words: readonly { word: string; start: number; end: number }[], phrase: RegExp, phraseWords: number) {
  const tokens = words.map(({ word }) => word.trim());
  const text = tokens.join(' ');
  // Match at a word onset, preserving preceding context such as the sign of a number.
  const matcher = new RegExp(phrase.source.replace(/^\^/, ''), phrase.flags.replace(/[gy]/g, '') + 'y');
  let cursor = 0;

  for (let i = 0; i < words.length; i++) {
    matcher.lastIndex = cursor;
    cursor += tokens[i].length + 1;
    const match = matcher.exec(text);
    if (!match || match[0].split(/\s+/).length > phraseWords) continue;

    const from = Math.floor(words[i].start * rate);
    const until = Math.min(pcm.length / 2, Math.ceil(words[i].end * rate));
    const first = audibleBlocks(pcm, rate, from, until).next();
    if (!first.done && first.value >= offset) return first.value;
  }
}

/** Transcribe the whole captured browser turn without a prompt. Word times are aligned to the speaker clock. */
export async function observeRenderedSpeech(capture: { start: number; rate: number; pcm: string }) {
  const pcm = Buffer.from(capture.pcm, 'base64');
  const blocks = [...audibleBlocks(pcm, capture.rate, 0, pcm.length / 2)];
  const lastBlock = blocks.at(-1);
  assert(lastBlock !== undefined, 'No speech at the browser speaker');
  const from = Math.max(0, blocks[0] - Math.round(capture.rate * 0.25));
  const to = Math.min(pcm.length / 2, lastBlock + Math.round(capture.rate * 0.30));
  const wav = pcmToWav(pcm.subarray(2 * from, 2 * to), { numChannels: 1, sampleRate: capture.rate, bitDepth: 16 });
  const transcriber = new OpenAI({ maxRetries: 0, timeout: 30000 });
  const result = await transcriber.audio.transcriptions.create({
    file: await toFile(wav, 'browser-speech.wav'), model: 'whisper-1', response_format: 'verbose_json', timestamp_granularities: ['word']
  });
  assert.equal(result.language, 'english', 'Unexpected language in spoken reply');
  const words = (result.words ?? []).map(({ word, start, end }) => {
    const sample = from + Math.floor(start * capture.rate);
    const limit = Math.min(to, from + Math.ceil(end * capture.rate));
    const signal = audibleBlocks(pcm, capture.rate, sample, limit).next();
    const onset = signal.done ? sample : signal.value;
    return { word: word.toLowerCase().replace(/[^a-z0-9]/g, ''), at: Math.round(capture.start + 1000 * onset / capture.rate) };
  });

  return { text: result.text, words, wav };
}

export { observeRenderedSpeech as observeNativeCartReceipt };

/** Native playback may acknowledge the caller before reading the complete saved receipt. */
export function nativeCartReceiptQuantity(
  heard: { text: string; words: readonly { word: string; at: number }[] },
  expectedReceipt: string, expectedQuantity: number
) {
  const matches = (text: string) => matchesReceiptSpeech(expectedReceipt,
    text.trim().toLowerCase().replace(/^(?:(?:okay|ok|alright|all right|sure thing|sure|yep|mm-hmm|mmhmm|mm hmm)[\s,.!?]+){1,2}/u, ''));

  assert(matches(heard.text), 'Spoken cart receipt differs from the saved cart: ' + heard.text);
  const aligned = heard.words.map(({ word }) => word).join(' ');
  assert(matches(aligned), 'Aligned cart receipt differs from the saved cart: ' + aligned);

  const quantity = heard.words.find(({ word }) => matchesReceiptSpeech(String(expectedQuantity), word));
  assert(quantity, 'Missing word alignment for the saved cart quantity');

  return quantity;
}

/** Identify the actual onset only when the quantity starts the sole utterance after the save. */
export function nativeCartReceiptTiming(
  capture: { start: number; rate: number; pcm: string }, words: Array<{ word: string; at: number }>,
  quantity: { word: string; at: number }, savedAt: number, endOfOrder: number
) {
  const wordEstimate = quantity.at - endOfOrder;
  const utterances = playbackSpansAfter(capture, capture.start).filter(span =>
    capture.start + span.endMs > savedAt && span.endMs - span.startMs >= 70);
  const only = utterances.length === 1 ? utterances[0] : undefined;
  const start = only && capture.start + only.startMs;
  const end = only && capture.start + only.endMs;
  const postSaveOnset = start !== undefined && start >= savedAt ? start - endOfOrder : undefined;
  const firstWord = words.find(word => word.at >= savedAt);
  const beginsWithQuantity = postSaveOnset !== undefined && firstWord === quantity && start !== undefined && end !== undefined
    && quantity.at >= start - 10 && quantity.at <= end;

  return {
    browserQuantityWordEstimateMs: wordEstimate, browserPostSaveUtteranceStartMs: postSaveOnset,
    browserSpokenMs: beginsWithQuantity ? postSaveOnset : wordEstimate,
    browserQuantityTimingSource: beginsWithQuantity ? 'waveform_onset' : 'asr_word_estimate'
  };
}

/** Locate the beginning of a meaningful phrase on the browser's sampled speaker timeline. */
export async function renderedConfirmation(
  capture: { start: number; rate: number; pcm: string }, phrase: RegExp, committedAt: number,
  client = new OpenAI({ maxRetries: 0, timeout: 30000 }), phraseWords = 10
) {
  const pcm = Buffer.from(capture.pcm, 'base64');
  const offset = Math.max(0, Math.ceil((committedAt - capture.start) * capture.rate / 1000));
  assert(offset * 2 < pcm.length, `Commit at ${committedAt} outside ${capture.start} + ${pcm.length / 2 / capture.rate * 1000} ms of playback`);
  // Preserve the original word onset even if the commit lands during a receipt.
  const wav = pcmToWav(pcm, { numChannels: 1, sampleRate: capture.rate, bitDepth: 16 });
  const transcript = await client.audio.transcriptions.create({ file: await toFile(wav, 'cart.wav'),
    model: 'whisper-1', language: 'en', response_format: 'verbose_json', timestamp_granularities: ['word'] });
  const frame = alignedPhrase(pcm, capture.rate, offset, transcript.words ?? [], phrase, phraseWords);
  if (frame !== undefined) return capture.start + frame * 1000 / capture.rate;

  // Whisper can render a short quantity as a homophone. Ask an independent recognizer
  // once, without the caption, expected words or cart. Only credit a phrase at the onset.
  const onset = lastUtterance(pcm, capture.rate);
  if (onset === undefined || onset < offset)
    throw new Error('No separate post-commit utterance in rendered audio: ' + transcript.text);

  const from = Math.max(offset, onset - Math.floor(capture.rate * 0.15));
  const utterance = pcmToWav(pcm.subarray(from * 2), { numChannels: 1, sampleRate: capture.rate, bitDepth: 16 });
  const check = await client.audio.transcriptions.create({
    file: await toFile(utterance, 'utterance.wav'), model: 'gpt-transcribe'
  });
  if (check.text.trim().match(phrase)?.index === 0) return capture.start + onset * 1000 / capture.rate;

  // The full recording can assign a quantity zero duration after mistaking "for" for "four".
  // Re-align just the independently verified final utterance. Never time the lead-in as the quantity.
  const tokens = check.text.trim().split(/\s+/);
  if (tokens.some((_, i) => phrase.test(tokens.slice(i, i + phraseWords).join(' ')))) {
    const isolated = await client.audio.transcriptions.create({file: await toFile(utterance, 'utterance.wav'),
      model: 'whisper-1', language: 'en', response_format: 'verbose_json', timestamp_granularities: ['word']});
    const frame = alignedPhrase(pcm.subarray(from * 2), capture.rate, offset - from, isolated.words ?? [], phrase, phraseWords);
    if (frame !== undefined) return capture.start + (from + frame) * 1000 / capture.rate;
  }

  throw new Error(`No committed confirmation in rendered audio. Word alignment: ${transcript.text}. Last utterance: ${check.text}`);
}

/** RMS for each 10 ms of audio, independent of the browser's output sample rate. */
function envelope(pcm: Buffer, sampleRate: number): number[] {
  const result: number[] = [];
  const block = Math.round(sampleRate / 100);
  for (let offset = 0; offset + block <= pcm.length / 2; offset += block) {
    let energy = 0;
    for (let i = offset; i < offset + block; i++) energy += (pcm.readInt16LE(i * 2) / 32768) ** 2;
    result.push(Math.sqrt(energy / block));
  }

  return result;
}

function similarity(reference: number[], speaker: number[], offset: number, from: number, to: number): number {
  let dot = 0, left = 0, right = 0;
  for (let i = from; i < to; i++) {
    dot += reference[i] * speaker[offset + i];
    left += reference[i] ** 2;
    right += speaker[offset + i] ** 2;
  }
  return left && right ? dot / Math.sqrt(left * right) : 0;
}

/** Locate the verified samples in the original synthesis before matching them against browser playback. */
export function browserReceiptReference(source: Buffer, expected: string, checks: Array<{
  status: number; heard?: string; wavBytes: number; pcmHash?: string;
}>): Buffer {
  if (checks.length === 1) {
    const check = checks[0];
    assert(check.status === 200 && check.heard && matchesReceiptSpeech(expected, check.heard));
    const verified = trimReceiptLeadIn(source).subarray(0, check.wavBytes - 44);
    assert.equal(createHash('sha256').update(verified).digest('hex'), check.pcmHash);

    return verified;
  }
  if (checks.length !== 2 || !checks.every(check => check.status === 200 && check.heard && matchesReceiptSpeech(expected, check.heard))) return source;

  const lead = source.length - checks.reduce((n, check) => n + check.wavBytes - 44, 0);
  assert(lead >= 0);
  for (const [index, check] of checks.entries()) {
    const boundary = lead + check.wavBytes - 44;
    const first = source.subarray(lead, boundary);
    const second = source.subarray(boundary);
    if (createHash('sha256').update(first).digest('hex') === check.pcmHash &&
        createHash('sha256').update(second).digest('hex') === checks[1 - index].pcmHash) return first;
  }
  throw new Error('Could not identify the verified receipt in the original synthesis');
}

/** Match both ends of the synthesized receipt in browser PCM, then independently recognize that span. */
export async function matchSpokenCartReceipt(
  reference: Buffer, capture: { start: number; rate: number; pcm: string }, committedAt: number, expectedReceipt: string
) {
  const samples = Buffer.from(capture.pcm, 'base64');
  const source = envelope(reference, 24000);
  const speaker = envelope(samples, capture.rate);
  const from = source.findIndex(level => level > 0.003);
  let to = source.length;
  while (to > 0 && source[to - 1] <= 0.003) to--;
  assert(from >= 0 && to - from >= 30, 'Synthesized receipt must contain audible words');
  const middle = Math.floor((from + to) / 2);
  let firstComplete: number | undefined;
  let best: number | undefined, score = 0;
  for (let offset = Math.max(-from, Math.floor((committedAt - capture.start) / 10) - from); offset + to <= speaker.length; offset++) {
    const candidate = Math.min(similarity(source, speaker, offset, from, middle), similarity(source, speaker, offset, middle, to));
    if (candidate >= 0.90) {
      firstComplete ??= offset;
      assert(offset - firstComplete < to - from, 'The browser played the complete receipt twice');
    }
    if (candidate > score) {
      score = candidate;
      best = offset;
    }
  }
  assert(best !== undefined && score >= 0.90, 'Incomplete or different receipt in browser PCM, similarity ' + score);
  // This isolated turn ends with the receipt. A second spoken answer would contradict single-owner playback.
  let voicedFrames = 0;
  for (const level of speaker.slice(best + to + 20)) {
    voicedFrames = level > 0.003 ? voicedFrames + 1 : 0;
    assert(voicedFrames < 12, 'Unexpected additional speech after the completed cart receipt');
  }

  const start = Math.max(0, (best + from - 5) * capture.rate / 100);
  const finish = Math.min(samples.length / 2, (best + to + 8) * capture.rate / 100);
  const utterance = samples.subarray(Math.floor(start) * 2, Math.ceil(finish) * 2);
  // Give the transcriber quiet boundaries around short receipts. Playback timing uses the original frames.
  const silence = Buffer.alloc(Math.round(capture.rate * 0.3) * 2);
  const wav = pcmToWav(Buffer.concat([silence, utterance, silence]), { numChannels: 1, sampleRate: capture.rate, bitDepth: 16 });
  const recognition = await new OpenAI({ maxRetries: 0, timeout: 30000 }).audio.transcriptions.create({
    file: await toFile(wav, 'browser-receipt.wav'), model: 'whisper-1', response_format: 'verbose_json'
  });
  assert.equal(recognition.language, 'english', 'Unexpected language in the browser cart receipt');
  const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim().split(/\s+/)
    .map(word => ({ five: '5', six: '6', one: '1' }[word] ?? word)).join(' ');
  assert.equal(words(recognition.text), words(expectedReceipt), 'Unexpected browser audio: ' + recognition.text);

  return {
    at: Math.round(capture.start + (best + from) * 10),
    end: Math.round(capture.start + (best + to) * 10),
    text: recognition.text,
    wav,
    similarity: score
  };
}

/** Maps a word in returned synthetic audio to receipt of its last PCM samples on the SDK socket. */
export class SpokenResultAudio {
  private readonly chunks: Array<{ pcm: Buffer; end: number; at: number }> = [];
  private bytes = 0;

  append(base64: string) {
    const pcm = Buffer.from(base64, 'base64');
    this.bytes += pcm.length;
    assert(this.bytes <= 30 * 48000, 'Synthetic result audio exceeds thirty seconds');
    this.chunks.push({ pcm, end: this.bytes, at: Date.now() });
  }

  async verify(word: string): Promise<number> {
    assert(this.chunks.length, 'The SDK must return audio for the saved result');
    const pcm = Buffer.concat(this.chunks.map(chunk => chunk.pcm));
    const wav = pcmToWav(pcm, { numChannels: 1, sampleRate: 24000, bitDepth: 16 });
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 0, timeout: 30000 });
    const transcript = await client.audio.transcriptions.create({
      file: await toFile(wav, 'synthetic-result.wav', { type: 'audio/wav' }), model: 'whisper-1',
      language: 'en', response_format: 'verbose_json', timestamp_granularities: ['word']
    });
    const match = transcript.words?.find(token => token.word.toLowerCase().replace(/[^a-z]/g, '') === word);
    assert(match, 'Returned audio did not contain the tool receipt: ' + transcript.text);
    const chunk = this.chunks.find(chunk => chunk.end >= Math.round(match.end * 48000));
    assert(chunk, 'Word timestamp must fall within captured audio');

    return chunk.at;
  }
}
