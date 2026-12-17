export class HttpError extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
  }
}

export function requireValue(condition, status, code) {
  if (!condition) throw new HttpError(status, code)
}
