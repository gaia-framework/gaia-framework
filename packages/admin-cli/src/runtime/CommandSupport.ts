import { createInterface } from 'node:readline/promises';
import type { Command } from 'commander';
import type { AdminCliGlobalOptions } from './AdminCliContext.js';

export function globalOptions(command: Command): AdminCliGlobalOptions {
  const { profile, json, browser, store } = command.optsWithGlobals<{
    profile?: string;
    json?: boolean;
    browser: boolean;
    store: boolean;
  }>();
  return { profile, json, noBrowser: browser === false, noStore: store === false };
}

export async function confirmDestructiveAction(message: string, assumeYes = false): Promise<void> {
  if (assumeYes) return;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Interactive confirmation is required. Use --yes only in an intentional operator workflow.');
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await prompt.question(`${message} Type "yes" to continue: `)).trim().toLowerCase();
    if (answer !== 'yes') throw new Error('Operation cancelled.');
  } finally {
    prompt.close();
  }
}

export async function promptForValue(message: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Interactive input is required.');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const value = (await prompt.question(message)).trim();
    if (!value) throw new Error('A value is required.');
    return value;
  } finally {
    prompt.close();
  }
}
