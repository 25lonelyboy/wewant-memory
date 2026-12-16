export type WriteTask<T> = () => T | Promise<T>;

export class WriteQueue {
  private tail: Promise<void> = Promise.resolve();

  enqueue<T>(task: WriteTask<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async drain(): Promise<void> {
    await this.tail;
  }
}
