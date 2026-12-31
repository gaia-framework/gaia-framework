import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { readMonoVoiceWav } from '../../../../src/core/infrastructure/services/voice/recordings/VoiceMessageClipExtractor.js';

export const wavePcm = readMonoVoiceWav;
/** Local synthesis only; caller owns the output path and subsequent provider opt-in. */
export async function generateFixture(path: string, twoSpeakers = false, text = 'Hello. This is a synthetic transcription test. The blue robot has seven green books.'): Promise<void> {
    assert(process.platform === 'win32', 'Supply a generated 24 kHz mono PCM16 WAV on other platforms');
    const powershell = join(process.env.SystemRoot ?? String.raw`C:\Windows`, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const command = [
        "$ErrorActionPreference = 'Stop'",
        'Add-Type -AssemblyName System.Speech',
        '$voice = [System.Speech.Synthesis.SpeechSynthesizer]::new()',
        '$format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(24000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono)',
        '$voice.SetOutputToWaveFile($env:GAIA_TEST_AUDIO_PATH,$format)',
        "if ($env:GAIA_TEST_TWO_SPEAKERS -eq 'true') { $voices = @($voice.GetInstalledVoices() | Where-Object Enabled); if ($voices.Count -lt 2) { throw 'Two installed synthesis voices required' }; $voice.SelectVoice($voices[0].VoiceInfo.Name); $voice.Speak('Hello. The blue robot has seven green books.'); $voice.SelectVoice($voices[1].VoiceInfo.Name); $voice.Speak('My bicycle is red.') } else { $voice.Speak($env:GAIA_TEST_AUDIO_TEXT) }",
        '$voice.Dispose()'
    ].join('; ');
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
        env: { ...process.env, GAIA_TEST_AUDIO_PATH: path, GAIA_TEST_TWO_SPEAKERS: String(twoSpeakers), GAIA_TEST_AUDIO_TEXT: text },
        windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], timeout: 60000
    });
    let diagnostics = '';
    child.stderr.on('data', (chunk: Buffer) => {
        diagnostics = (diagnostics + chunk.toString()).slice(-1500);
    });
    const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', resolve);
    });
    assert.equal(code, 0, 'Synthetic audio generation: ' + diagnostics);
}
