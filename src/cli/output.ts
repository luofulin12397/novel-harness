import { CommanderError } from 'commander';
import {
  EXIT_CLI_ARG_ERROR,
  EXIT_OK,
  EXIT_SYSTEM_ERROR,
  isNovelError,
  type ExitCode,
} from '../errors.js';

export interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
}

export const defaultCliIo: CliIo = {
  stdout: (chunk) => process.stdout.write(chunk),
  stderr: (chunk) => process.stderr.write(chunk),
};

export interface GlobalCliOptions {
  book?: string;
  json?: boolean;
}

export function writeSuccess<T>(
  io: CliIo,
  jsonMode: boolean,
  data: T,
  formatHuman: (value: T) => string,
): void {
  if (jsonMode) {
    io.stdout(`${JSON.stringify(data, null, 2)}\n`);
  } else {
    const text = formatHuman(data);
    io.stdout(text.endsWith('\n') ? text : `${text}\n`);
  }
}

export class CliHandledError extends Error {
  public readonly exitCode: ExitCode;

  constructor(exitCode: ExitCode) {
    super('CLI command exited with handled output');
    this.name = 'CliHandledError';
    this.exitCode = exitCode;
  }
}

export function handleCliError(io: CliIo, jsonMode: boolean, err: unknown): ExitCode {
  if (err instanceof CliHandledError) {
    return err.exitCode;
  }

  if (err instanceof CommanderError) {
    if (err.code === 'commander.helpDisplayed' || err.code === 'commander.version') {
      return EXIT_OK;
    }
    const payload = {
      ok: false,
      error: {
        code: 'CLI_ARG_ERROR',
        message: err.message,
        exitCode: EXIT_CLI_ARG_ERROR,
      },
    };
    if (jsonMode) {
      io.stdout(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      io.stderr(`Error [CLI_ARG_ERROR]: ${err.message}\n`);
    }
    return EXIT_CLI_ARG_ERROR;
  }

  if (isNovelError(err)) {
    const payload = {
      ok: false,
      error: err.toJSON(),
    };
    if (jsonMode) {
      io.stdout(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      io.stderr(`Error [${err.code}]: ${err.message}\n`);
    }
    return err.exitCode;
  }

  const message = err instanceof Error ? err.message : String(err);
  const payload = {
    ok: false,
    error: {
      code: 'SYSTEM_ERROR',
      message,
      exitCode: EXIT_SYSTEM_ERROR,
    },
  };
  if (jsonMode) {
    io.stdout(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    io.stderr(`Error [SYSTEM_ERROR]: ${message}\n`);
  }
  return EXIT_SYSTEM_ERROR;
}
