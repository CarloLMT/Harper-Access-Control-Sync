/**
 * Serialize cookie-changing requests. Ignoring an old response in React is not
 * enough: its Set-Cookie would still overwrite the browser's newer session.
 */
export class AuthActionQueue {
  pending = 0;
  private tail: Promise<unknown> = Promise.resolve();

  run(action: () => Promise<void>): Promise<void> {
    this.pending++;
    const result = this.tail.catch(() => undefined).then(action).finally(() => {
      this.pending--;
    });
    this.tail = result;
    return result;
  }
}