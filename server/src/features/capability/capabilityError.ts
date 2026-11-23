/** Safe HTTP-domain failure; never attach a private row or database error. */
export class CapabilityError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409 | 429,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "CapabilityError";
  }
}
