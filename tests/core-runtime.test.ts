import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startCore, type CoreLogger, type StoragePort } from '@wewant-memory/core';
import { APP_VERSION, CORE_PROTOCOL_VERSION } from '@wewant-memory/shared';
import { createGitCliAdapter, createSqliteStorage } from '@wewant-memory/adapters';
import {
  createFakeEmbedding,
  createFakeModel,
  createFixtureGitRepo,
  createManualClock,
  createTempDir,
} from './support/fixtures';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = createTempDir('wewant-memory-core-');
  tempDirs.push(dir);
  return dir;
}

function createCaptureLogger(): {
  logger: CoreLogger;
  entries: { bindings: Record<string, unknown>; message: string }[];
} {
  const entries: { bindings: Record<string, unknown>; message: string }[] = [];
  const logger: CoreLogger = {
    info: (bindings, message) => {
      entries.push({ bindings, message });
    },
    error: (bindings, message) => {
      entries.push({ bindings, message });
    },
  };
  return { logger, entries };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('core 独立运行时（进程内 seam）', () => {
  it('无需 Electron 即可在临时数据目录启动，执行迁移、使用可替换端口与可注入时钟，并可幂等重启', async () => {
    const rootDir = makeTempDir();
    const dataDir = join(rootDir, 'data');
    const { repoDir, head } = createFixtureGitRepo(rootDir);
    const clock = createManualClock('2026-12-16T08:00:00.000Z');
    const git = createGitCliAdapter();
    const model = createFakeModel();
    const embedding = createFakeEmbedding();
    const capture = createCaptureLogger();

    const storage = createSqliteStorage({ dataDir, clock });
    const first = await startCore({
      storage,
      clock,
      git,
      model,
      embedding,
      logger: capture.logger,
    });

    expect(first.state).toBe('ready');
    expect(first.ports).toEqual({ clock, git, model, embedding });
    expect(existsSync(join(dataDir, 'runtime.json'))).toBe(false);
    expect(existsSync(join(dataDir, 'install-token'))).toBe(false);

    const saved = await first.settings.set('theme', 'dark');
    expect(saved).toEqual({
      key: 'theme',
      value: 'dark',
      updatedAt: '2026-12-16T08:00:00.000Z',
    });
    await expect(first.settings.get('theme')).resolves.toEqual(saved);

    await expect(first.ports.git.resolveHead(repoDir)).resolves.toBe(head);
    await expect(first.ports.model.generateText({ prompt: 'hello' })).resolves.toEqual({
      text: 'fake:hello',
    });
    await expect(first.ports.embedding.embed({ texts: ['a', 'bb'] })).resolves.toEqual({
      vectors: [
        [1, 1, 0],
        [2, 1, 0],
      ],
    });

    await first.stop();
    expect(first.state).toBe('stopped');
    expect(capture.entries.map((entry) => entry.bindings['event'])).toEqual([
      'core.starting',
      'core.migrated',
      'core.ready',
      'core.stopping',
      'core.stopped',
    ]);

    clock.set('2026-12-16T10:00:00.000Z');
    const second = await startCore({
      storage: createSqliteStorage({ dataDir, clock }),
      clock,
      git,
      model,
      embedding,
      logger: capture.logger,
    });
    expect(second.state).toBe('ready');
    await expect(second.settings.get('theme')).resolves.toEqual(saved);
    const secondStartMigrated = capture.entries.filter(
      (entry) => entry.bindings['event'] === 'core.migrated',
    )[1];
    expect(secondStartMigrated?.bindings).toMatchObject({ appliedMigrations: 0 });
    expect(existsSync(join(dataDir, 'backups'))).toBe(false);
    await second.stop();
  });

  it('并发写入经单一写队列全部落盘且无数据库锁失败', async () => {
    const dataDir = makeTempDir();
    const clock = createManualClock('2026-12-16T08:00:00.000Z');
    const runtime = await startCore({
      storage: createSqliteStorage({ dataDir, clock }),
      clock,
      git: createGitCliAdapter(),
      model: createFakeModel(),
      embedding: createFakeEmbedding(),
      logger: createCaptureLogger().logger,
    });

    const keys = Array.from({ length: 40 }, (_, index) => `key-${String(index).padStart(2, '0')}`);
    await Promise.all(keys.map((key) => runtime.settings.set(key, `value-${key}`)));

    const stored = await runtime.settings.list();
    expect(stored).toHaveLength(keys.length);
    expect(new Map(stored.map((record) => [record.key, record.value]))).toEqual(
      new Map(keys.map((key) => [key, `value-${key}`])),
    );
    expect(stored.every((record) => record.updatedAt === '2026-12-16T08:00:00.000Z')).toBe(true);
    await runtime.stop();
  });

  it('返回进程内事件 hub（单调 seq）与类型化操作表，ping 返回版本与已登记操作清单', async () => {
    const dataDir = makeTempDir();
    const clock = createManualClock('2026-12-16T08:00:00.000Z');
    const runtime = await startCore({
      storage: createSqliteStorage({ dataDir, clock }),
      clock,
      git: createGitCliAdapter(),
      model: createFakeModel(),
      embedding: createFakeEmbedding(),
      logger: createCaptureLogger().logger,
    });

    expect(runtime.operations.map((entry) => entry.operation.name)).toEqual(['ping']);
    const pingEntry = runtime.operations[0];
    if (pingEntry === undefined) {
      throw new Error('expected ping operation registration');
    }
    await expect(
      Promise.resolve(pingEntry.handler({}, { requestId: 'req-ping-1', method: 'ping' })),
    ).resolves.toEqual({
      ok: true,
      result: {
        pid: process.pid,
        protocolVersion: CORE_PROTOCOL_VERSION,
        appVersion: APP_VERSION,
        schemaVersion: '001_initial',
        operations: ['ping'],
      },
    });

    const received: unknown[] = [];
    const unsubscribe = runtime.events.subscribe((event) => {
      received.push(event);
    });
    const first = runtime.events.publish({
      topic: 'run.progress',
      projectId: 'project-1',
      data: { phase: 'generate' },
    });
    const second = runtime.events.publish({
      topic: 'project.updated',
      runId: 'run-1',
      data: { changed: true },
    });
    unsubscribe();
    expect(() => runtime.events.publish({ topic: '', data: null })).toThrow();
    const ignored = runtime.events.publish({ topic: 'ignored.after_unsubscribe', data: null });
    expect(ignored.seq).toBe(3);

    expect(first).toEqual({
      seq: 1,
      topic: 'run.progress',
      projectId: 'project-1',
      data: { phase: 'generate' },
    });
    expect(second).toEqual({
      seq: 2,
      topic: 'project.updated',
      runId: 'run-1',
      data: { changed: true },
    });
    expect(received).toEqual([first, second]);

    await runtime.stop();
  });

  it('迁移失败时关闭存储、记录错误事件并拒绝启动', async () => {
    const capture = createCaptureLogger();
    const clock = createManualClock('2026-12-16T08:00:00.000Z');
    let closed = false;
    const unusedWrite = <T>(): Promise<T> => Promise.reject(new Error('not available'));
    const storage: StoragePort = {
      migrate: () => Promise.reject(new Error('disk full')),
      getSchemaVersion: () => Promise.resolve('001_initial'),
      getSetting: () => Promise.resolve(undefined),
      listSettings: () => Promise.resolve([]),
      withWriteTransaction: unusedWrite,
      close: () => {
        closed = true;
        return Promise.resolve();
      },
    };

    await expect(
      startCore({
        storage,
        clock,
        git: createGitCliAdapter(),
        model: createFakeModel(),
        embedding: createFakeEmbedding(),
        logger: capture.logger,
      }),
    ).rejects.toThrow('disk full');

    expect(closed).toBe(true);
    expect(capture.entries).toEqual([
      { bindings: { event: 'core.starting' }, message: 'starting core' },
      {
        bindings: { event: 'core.start_failed', error: 'disk full' },
        message: 'core failed to start',
      },
    ]);
  });
});
