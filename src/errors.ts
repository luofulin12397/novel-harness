export const EXIT_OK = 0 as const;
export const EXIT_SYSTEM_ERROR = 1 as const;
export const EXIT_CLI_ARG_ERROR = 2 as const;
export const EXIT_VALIDATION_ERROR = 3 as const;
export const EXIT_GATE_BLOCK = 4 as const;

export type ExitCode =
  | typeof EXIT_OK
  | typeof EXIT_SYSTEM_ERROR
  | typeof EXIT_CLI_ARG_ERROR
  | typeof EXIT_VALIDATION_ERROR
  | typeof EXIT_GATE_BLOCK;

export class NovelError extends Error {
  public readonly code: string;
  public readonly exitCode: ExitCode;
  public readonly details?: unknown;

  constructor(code: string, exitCode: ExitCode, message: string, details?: unknown) {
    super(message);
    this.name = 'NovelError';
    this.code = code;
    this.exitCode = exitCode;
    this.details = details;
  }

  toJSON(): { code: string; message: string; exitCode: ExitCode; details?: unknown } {
    return {
      code: this.code,
      message: this.message,
      exitCode: this.exitCode,
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

export function isNovelError(err: unknown): err is NovelError {
  return err instanceof NovelError;
}
