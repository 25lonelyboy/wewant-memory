import { describe, expect, it } from 'vitest';
import { WriteQueue } from '../src/index';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('WriteQueue', () => {
  it('按入队顺序串行执行异步写入且同一时刻最多一个任务', async () => {
    const queue = new WriteQueue();
    const events: string[] = [];
    let active = 0;
    let maxActive = 0;

    const task = (label: string, ms: number) => async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      events.push(`start:${label}`);
      await delay(ms);
      events.push(`end:${label}`);
      active -= 1;
      return label;
    };

    const results = await Promise.all([
      queue.enqueue(task('a', 30)),
      queue.enqueue(task('b', 5)),
      queue.enqueue(task('c', 10)),
    ]);

    expect(results).toEqual(['a', 'b', 'c']);
    expect(maxActive).toBe(1);
    expect(events).toEqual(['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c']);
  });

  it('单个任务失败不影响后续任务且不产生未处理拒绝', async () => {
    const queue = new WriteQueue();
    const events: string[] = [];

    const failed = queue.enqueue(() => {
      events.push('first');
      return Promise.reject(new Error('boom'));
    });
    const next = queue.enqueue(() => {
      events.push('second');
      return Promise.resolve('ok');
    });

    await expect(failed).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ok');

    const drained = queue.enqueue(async () => {
      await delay(10);
      events.push('drained');
    });
    await queue.drain();
    expect(events).toEqual(['first', 'second', 'drained']);
    await drained;
  });
});
