import type { AppError, Result } from './types';

/** An error whose message is safe and useful to show to the person using the app. */
export class RidianError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint?: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'RidianError';
  }

  toJSON(): AppError {
    return { code: this.code, message: this.message, hint: this.hint, retryable: this.retryable };
  }
}

export function toAppError(error: unknown): AppError {
  if (error instanceof RidianError) return error.toJSON();
  // Unknown errors may carry internals, so they are logged by the caller and not shown.
  return {
    code: 'UNEXPECTED',
    message: 'Something went wrong inside Ridian.',
    hint: 'Try again. If it keeps happening, run "forge logs" to see the cause.',
    retryable: true,
  };
}

/** Runs a resolver body and turns any failure into a structured result. */
export async function attempt<T>(name: string, body: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await body() };
  } catch (error) {
    if (!(error instanceof RidianError)) console.error(`[ridian] ${name} failed`, error);
    return { ok: false, error: toAppError(error) };
  }
}
