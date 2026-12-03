import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { StringDecoder } from 'node:string_decoder';

const MAX_ARGUMENTS = 12;
const MAX_STDIN_BYTES = 4096;
const MAX_HIDDEN_INPUT_BYTES = 4096;

export class OwnerCommandInputError extends Error {
  readonly exitCode = 2;

  constructor(message: string) {
    super(message);
    this.name = 'OwnerCommandInputError';
  }
}

export interface OwnerCommandArguments {
  email?: string;
  passwordStdin: boolean;
  confirmation?: string;
}

export interface OwnerCommandInputOptions {
  operationName: string;
  confirmationPhrase: string;
  emailPrompt: string;
  passwordPrompt: string;
}

export function parseOwnerCommandArguments(args: string[], operationName: string): OwnerCommandArguments {
  if (args.length > MAX_ARGUMENTS) throw new OwnerCommandInputError(`Too many ${operationName} options.`);
  const parsed: OwnerCommandArguments = { passwordStdin: false };
  const seen = new Set<string>();
  const readValue = (index: number, option: string): string => {
    const value = args[index + 1];
    if (!value || value.startsWith('--')) throw new OwnerCommandInputError(`${option} requires a value.`);
    return value;
  };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (seen.has(argument)) throw new OwnerCommandInputError(`Duplicate ${operationName} option: ${argument}`);
    if (argument === '--password' || argument.startsWith('--password=')) {
      throw new OwnerCommandInputError('Passwords are never accepted as command-line arguments.');
    }
    if (argument === '--email') {
      seen.add(argument);
      parsed.email = readValue(index, argument);
      index += 1;
    } else if (argument === '--password-stdin') {
      seen.add(argument);
      parsed.passwordStdin = true;
    } else if (argument === '--confirm') {
      seen.add(argument);
      parsed.confirmation = readValue(index, argument);
      index += 1;
    } else {
      throw new OwnerCommandInputError(`Unknown ${operationName} option: ${argument}`);
    }
  }
  return parsed;
}

export async function collectOwnerCommandInput(
  args: OwnerCommandArguments,
  options: OwnerCommandInputOptions,
): Promise<{ email: string; password: string }> {
  if (args.passwordStdin) {
    if (!args.email || args.confirmation !== options.confirmationPhrase) {
      throw new OwnerCommandInputError(
        `Automated ${options.operationName} requires --email, --password-stdin, and --confirm ${options.confirmationPhrase}.`,
      );
    }
    return { email: args.email, password: await readBoundedStdin() };
  }

  if (!stdin.isTTY || !stdout.isTTY) {
    throw new OwnerCommandInputError(`Redirected ${options.operationName} requires --password-stdin.`);
  }
  const email = args.email ?? await readLine(options.emailPrompt);
  const password = await readHidden(options.passwordPrompt);
  const repeatedPassword = await readHidden('Confirm owner password: ');
  if (password !== repeatedPassword) throw new OwnerCommandInputError('Owner passwords do not match.');
  const confirmation = args.confirmation
    ?? await readLine(`Type ${options.confirmationPhrase} to continue: `);
  if (confirmation !== options.confirmationPhrase) {
    throw new OwnerCommandInputError(`${options.operationName} confirmation was not accepted.`);
  }
  return { email, password };
}

async function readBoundedStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes > MAX_STDIN_BYTES) throw new OwnerCommandInputError('Password input exceeds the supported size.');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8').replace(/[\r\n]+$/, '');
}

async function readHidden(prompt: string): Promise<string> {
  if (!stdin.isTTY || !stdout.isTTY || typeof stdin.setRawMode !== 'function') {
    throw new OwnerCommandInputError('Interactive owner authority commands require a TTY. Use --password-stdin for automation.');
  }

  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  let value = '';
  const decoder = new StringDecoder('utf8');
  try {
    return await new Promise<string>((resolve, reject) => {
      const finishWithError = (message: string): void => {
        stdin.off('data', onData);
        stdout.write('\n');
        reject(new OwnerCommandInputError(message));
      };
      const onData = (data: Buffer): void => {
        let textStart = 0;
        const appendText = (end: number): boolean => {
          if (end > textStart) value += decoder.write(data.subarray(textStart, end));
          if (Buffer.byteLength(value, 'utf8') > MAX_HIDDEN_INPUT_BYTES) {
            finishWithError('Password input exceeds the supported size.');
            return false;
          }
          return true;
        };
        for (let index = 0; index < data.length; index += 1) {
          const byte = data[index];
          if (byte !== 3 && byte !== 13 && byte !== 10 && byte !== 8 && byte !== 127) continue;
          if (!appendText(index)) return;
          textStart = index + 1;
          if (byte === 3) {
            finishWithError('Owner authority command canceled.');
            return;
          }
          if (byte === 13 || byte === 10) {
            stdin.off('data', onData);
            value += decoder.end();
            stdout.write('\n');
            resolve(value);
            return;
          }
          value = Array.from(value).slice(0, -1).join('');
        }
        appendText(data.length);
      };
      stdin.on('data', onData);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
  }
}

async function readLine(promptText: string): Promise<string> {
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    return await prompt.question(promptText);
  } finally {
    prompt.close();
  }
}

export function ownerCommandExitCode(error: unknown): number {
  if (error instanceof OwnerCommandInputError) return error.exitCode;
  if (error instanceof Error && error.name === 'OwnerBootstrapConcurrencyError') return 4;
  if (error instanceof Error && error.name === 'OwnerBootstrapError') return 3;
  return 1;
}

export function ownerCommandErrorMessage(error: unknown): string {
  if (error instanceof OwnerCommandInputError) return error.message;
  if (error instanceof Error && (
    error.name === 'OwnerBootstrapError'
    || error.name === 'OwnerBootstrapConcurrencyError'
  )) {
    return error.message;
  }
  return 'Unexpected failure. Review sanitized backend logs and database connectivity.';
}
