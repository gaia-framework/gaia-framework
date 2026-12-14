import { managed, realtime, verifyDateCall, verifyExchange } from './InsightsDateCall.mjs';
import { realtimeSpeech } from './RealtimeSpeech.mjs';

// Run after InsightsDateVoice on the same owner to exercise a new grant with identical words.
const scenario = process.argv.includes('--repeat-managed') ? managed : realtime;
await verifyDateCall(
  (id, first, second) =>
    realtimeSpeech(id, [first, second], [], (turn, ...args) =>
      verifyExchange(turn === 1 ? 1 : 2, ...args, scenario),
    ),
  scenario,
);
