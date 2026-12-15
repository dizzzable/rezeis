/** Share only overlapping work for one report on one service instance.
 * No retained results, including errors. Keys must cover every input to the read. */
export class ConcurrentReads<Key, Result> {
  private readonly pending = new Map<Key, Promise<Result>>();

  public run(key: Key, read: () => Promise<Result>): Promise<Result> {
    const current = this.pending.get(key);
    if (current) return current;

    const started = read().finally(() => this.pending.delete(key));
    this.pending.set(key, started);
    return started;
  }
}
