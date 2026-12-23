/** The thing that really sends (an email API, an SMS gateway). Must accept our message id as its own idempotency key. */
export interface Provider {
  send(messageId: string, payload: unknown): Promise<void>;
}

/** A fake provider that fails like a real one: it can reject a call, or accept it and then time out. */
export class FakeProvider implements Provider {
  accepted = new Set<string>();   // what the provider really delivered (once per id: it dedups on the id we pass)
  calls = 0;
  duplicateCallsIgnored = 0;      // calls for an id it had already accepted: the duplicates our id saved us from
  constructor(private failRate = 0.3, private timeoutAfterAcceptRate = 0.1, private rng: () => number = Math.random) {}

  async send(messageId: string): Promise<void> {
    this.calls++;
    if (this.accepted.has(messageId)) { this.duplicateCallsIgnored++; return; }   // idempotent on messageId
    const r = this.rng();
    if (r < this.failRate) throw new Error("provider rejected (503)");
    this.accepted.add(messageId);
    if (r < this.failRate + this.timeoutAfterAcceptRate) throw new Error("timeout after accept");  // we cannot know it worked
  }
}
