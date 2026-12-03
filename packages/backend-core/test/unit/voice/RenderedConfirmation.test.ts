import assert from 'node:assert/strict';
import OpenAI from 'openai';
import sinon from 'sinon';
import { nativeCartReceiptQuantity, renderedConfirmation, spokenCalculatorResult, verifyWeatherPlayback } from '../../acceptance/voice/support/SpokenResultAudio.ts';

describe('Rendered receipt evidence', () => {
  const rate = 24000;
  const pcm = Buffer.alloc(rate * 2);
  // An acknowledgment, a gap, then the receipt on the browser playback clock.
  pcm.fill(32, 0, 4800);
  pcm.fill(64, 24000, 33600);
  const capture = { start: 1000, rate, pcm: pcm.toString('base64') };

  type Transcription = { text: string; words?: Array<{ word: string; start: number; end: number }> };

  function transcripts(...responses: Array<string | Transcription>) {
    const client = new OpenAI({ apiKey: 'test', maxRetries: 0 });
    const create = sinon.stub(client.audio.transcriptions, 'create').throws('Unexpected transcription request');
    responses.forEach((response, index) => {
      create.onCall(index).resolves(typeof response === 'string' ? { text: response } : response);
    });

    return client;
  }

  it('matches the entire spoken cart receipt and locates the saved quantity after an acknowledgment', () => {
    const heard = { text: 'OK, five tacos.', words: [
      { word: 'okay', at: 1100 }, { word: '5', at: 1500 }, { word: 'tacos', at: 1750 }
    ] };
    assert.equal(nativeCartReceiptQuantity(heard, '5 tacos.', 5), heard.words[1]);

    for (const lead of ['All right.', 'Alright.', 'Mm-hmm.', 'Sure thing.', 'Sure. Yep.']) {
      const text = lead + ' Six tacos, one without cheese.';
      const words = text.toLowerCase().replaceAll('-', '').match(/[a-z]+/g)!.map((word, at) => ({ word, at }));
      const quantity = nativeCartReceiptQuantity({ text, words }, '6 tacos, 1 without cheese.', 6);

      assert.equal(quantity.word, 'six');
    }
  });

  it('rejects contradictory, repeated, and unrequested claims anywhere in a spoken cart receipt', () => {
    const expected = '5 tacos, 1 without cheese.';
    const contradictory = 'Five tacos, one without cheese. Actually, four tacos, two without cheese.';
    const words = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g)!.map((word, at) => ({ word, at }));

    for (const text of [
      contradictory, 'Four tacos. Actually, five tacos, one without cheese.',
      'Five tacos, one without cheese. Two without cheese.',
      'Five tacos, one without cheese. Five tacos, one without cheese.',
      'Five tacos.'
    ]) {
      assert.throws(() => nativeCartReceiptQuantity({ text, words: words(text) }, expected, 5), /Spoken cart receipt/);
    }
    assert.throws(() => nativeCartReceiptQuantity({ text: expected, words: words(expected) }, '5 tacos.', 5),
      /Spoken cart receipt/);
    assert.throws(() => nativeCartReceiptQuantity({ text: expected, words: words(contradictory) }, expected, 5),
      /Aligned cart receipt/);
  });

  it('credits a separately recognized quantity at its audible post-commit onset', async () => {
    const onset = await renderedConfirmation(capture, /^four tacos\b/i, 1200, transcripts('or tacos', 'Four tacos.'));
    assert.equal(onset, 1500);
  });

  for (const text of ['Three ta', 'Five tacos'])
    it('rejects a clipped, incorrect or unaligned readback: ' + text, async () => {
      await assert.rejects(renderedConfirmation(capture, /^four tacos\b/i, 1200, transcripts('or tacos', text)),
        /No committed confirmation/);
    });

  it('requires aligned words before crediting a quantity after a spoken lead-in', async () => {
    const text = 'Adding one more. Four tacos.';
    const phrase = /^four tacos\b/i;
    await assert.rejects(renderedConfirmation(capture, phrase, 1200, transcripts('or tacos', text, { text, words: [] })),
      /No committed confirmation/);

    const isolated = { text, words: [{ word: 'Four', start: 0.2, end: 0.25 }, { word: 'tacos', start: 0.25, end: 0.32 }] };
    assert.equal(await renderedConfirmation(capture, phrase, 1200, transcripts('or tacos', text, isolated)), 1550);
  });

  const alignedReceipt = {
    text: 'Four tacos.',
    words: [{ word: 'Four', start: 0.45, end: 0.6 }, { word: 'tacos', start: 0.6, end: 0.7 }]
  };

  it('credits an aligned receipt on the full capture clock when the edit committed first', async () => {
    assert.equal(await renderedConfirmation(capture, /^four tacos\b/i, 1490, transcripts(alignedReceipt)), 1500);
  });

  it('skips an earlier matching phrase and credits its post-commit repetition', async () => {
    const earlier = [{ word: 'Four', start: 0, end: 0.05 }, { word: 'tacos', start: 0.05, end: 0.1 }];
    const repeated = { text: 'Four tacos. Four tacos.', words: [...earlier, ...alignedReceipt.words] };

    assert.equal(await renderedConfirmation(capture, /^four tacos\b/i, 1200, transcripts(repeated)), 1500);
  });

  it('rejects an aligned receipt whose first audible word straddles the commit', async () => {
    await assert.rejects(renderedConfirmation(capture, /^four tacos\b/i, 1510, transcripts(alignedReceipt)),
      /No separate post-commit utterance/);
  });

  it('requires the modifier in audio when the receipt includes a special order', async () => {
    const phrase = /^four tacos,? one without cheese\b/i;
    const receipt = { text: 'Four tacos, one without cheese.', words: [...alignedReceipt.words,
      { word: 'one', start: 0.61, end: 0.64 }, { word: 'without', start: 0.64, end: 0.67 }, { word: 'cheese', start: 0.67, end: 0.7 }] };
    assert.equal(await renderedConfirmation(capture, phrase, 1490, transcripts(receipt)), 1500);
    await assert.rejects(renderedConfirmation(capture, phrase, 1490, transcripts(alignedReceipt, 'Four tacos.')), /No committed confirmation/);
  });

  it('requires the weather facts in speaker audio for each city', async () => {
    const result = { location: 'Ann Arbor, MI,US', temperature: -5.13, unit: 'imperial', forecast: ['Clear'] };
    const heard = 'Clear, minus 5.13 degrees Fahrenheit in Ann Arbor.';
    assert.equal(await verifyWeatherPlayback(capture, 1100, result, transcripts(heard)), heard);

    for (const wrong of ['5.13', '-5.31', '-15.13']) {
      await assert.rejects(verifyWeatherPlayback(capture, 1100, result, transcripts(heard.replace('minus 5.13', wrong))));
    }
    for (const [from, to] of [['Fahrenheit', 'Celsius'], ['Clear', 'Rain'], ['Ann Arbor', 'Detroit']]) {
      await assert.rejects(verifyWeatherPlayback(capture, 1100, result, transcripts(heard.replace(from, to))));
    }
  });

  it('recognizes one Celsius reading among other numbers in the forecast', async () => {
    const result = { location: 'Ann Arbor', temperature: -2.75, unit: 'metric', forecast: ['Clear'] };
    for (const reading of ['negative 2.75 degrees Celsius', '−2.75° C', '-2.75c']) {
      const text = `At 10:30 in Ann Arbor it is ${reading} and sunny, with 40% humidity.`;
      assert.equal(await verifyWeatherPlayback(capture, 1100, result, transcripts(text)), text);
    }
  });

  it('rejects missing, repeated and conflicting spoken readings', async () => {
    const result = { location: 'Ann Arbor', temperature: 32, unit: 'imperial', forecast: ['Clear'] };
    for (const reading of ['32 degrees', '32 falling', '32°F, still 32 Fahrenheit', '32°F or 0°C']) {
      const text = `Ann Arbor is clear, ${reading}.`;
      await assert.rejects(verifyWeatherPlayback(capture, 1100, result, transcripts(text)),
        /Wrong or missing spoken temperature or unit/);
    }
  });

  it('recognizes the approved calculator result in captions and independently transcribed speech', () => {
    for (const answer of ['391', 'three hundred and ninety-one', 'three hundred ninety one', 'three ninety-one', 'three-ninety-one', 'three‑ninety‑one']) {
      assert.match('The result is ' + answer + '.', spokenCalculatorResult);
    }

    for (const wrong of ['39', '392', '1391', '3,391', '391.5', '-391', '−391', 'minus 391', 'negative three-ninety-one', 'three-ninety-two', 'four hundred ninety-one']) {
      assert.doesNotMatch('The result is ' + wrong + '.', spokenCalculatorResult);
    }
  });

  it('keeps a spoken minus sign when locating the calculator result on the speaker timeline', async () => {
    const text = 'The result is minus 391.';
    const words = [
      { word: 'minus', start: 0.50, end: 0.55 },
      { word: '391', start: 0.55, end: 0.60 }
    ];
    await assert.rejects(renderedConfirmation(capture, spokenCalculatorResult, 1200,
      transcripts({ text, words }, text, { text, words })), /No committed confirmation/);
  });

  it('times the number after its spoken lead-in', async () => {
    const text = 'The result is 391.';
    const words = [
      { word: 'is', start: 0.50, end: 0.55 },
      { word: 'three-ninety-one', start: 0.55, end: 0.60 }
    ];
    const onset = await renderedConfirmation(capture, spokenCalculatorResult, 1200, transcripts({ text, words }));
    assert.equal(onset, 1550);
  });

  it('rejects a receipt that was already being spoken when the edit committed', async () => {
    await assert.rejects(renderedConfirmation(capture, /^four tacos\b/i, 1510, transcripts('or tacos')),
      /No separate post-commit utterance/);
  });
});
