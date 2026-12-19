export class RelayError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "RelayError";
    this.status = status;
    this.code = code;
  }
}

export function isRelayError(error: unknown): error is RelayError {
  return error instanceof RelayError;
}
