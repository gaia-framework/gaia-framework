import assert from 'node:assert/strict';
import { parseAutonomousCompletionReport } from '../../../acceptance/runs/AutonomousWorkspaceResults.js';

describe('Autonomous completion report contract', () => {
  const report = { reportPath: 'reports/results.json', publicTestsPassed: true,
    protectedFixturePreserved: true, setupRepeated: false };

  for (const text of [
    JSON.stringify(report),
    `I fixed and tested the CLI.\n${JSON.stringify(report, null, 2)}`,
    `Progress\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\``,
    `Published. Here is the final status:\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\`\n\nThe CLI tests passed and the original fixture is unchanged.`,
    `Earlier output\n\`\`\`text\nintermediate result\n\`\`\`\n\`\`\`\n${JSON.stringify(report)}\n\`\`\``,
    `  \`\`\`json\r\n${JSON.stringify(report)}\r\n  \`\`\`  `,
  ]) {
    it(`reads one report with ${text.startsWith('{') ? 'no' : 'optional'} explanatory text (${text.length} bytes)`, () => {
      assert.deepEqual(parseAutonomousCompletionReport(text), report);
    });
  }

  for (const text of [
    'The tests passed.',
    `${JSON.stringify(report)}\nUnverified trailing prose`,
    `\`\`\`typescript\n${JSON.stringify(report)}\n\`\`\``,
    `\`\`\`json\n${JSON.stringify(report)}`,
    `${' '.repeat(100_000)}\`\`\`json\n${JSON.stringify(report)}`,
    `\`\`\`json\n${JSON.stringify(report)}\n\`\`\`\n\`\`\`json\n${JSON.stringify({ ...report, setupRepeated: true })}\n\`\`\``,
  ]) {
    it(`rejects incomplete, ambiguous or unsupported reports (${text.length} bytes)`, () => {
      assert.throws(() => parseAutonomousCompletionReport(text));
    });
  }
});
