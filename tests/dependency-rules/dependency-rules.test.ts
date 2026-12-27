import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

interface Violation {
  type: string;
  from: string;
  to: string;
  unresolvedTo?: string;
  rule: { name: string; severity: string };
}

interface DepcruiseResult {
  summary: { violations: Violation[] };
}

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const depcruiseBin = fileURLToPath(
  new URL('../../bin/dependency-cruiser.mjs', import.meta.resolve('dependency-cruiser')),
);
const fixturesDir = 'tests/fixtures/dependency-rules/packages';

function runDepcruise(inputs: string[], outputType: 'json' | 'err') {
  const proc = spawnSync(
    process.execPath,
    [depcruiseBin, '--config', '.dependency-cruiser.mjs', '--output-type', outputType, ...inputs],
    { cwd: repoRoot, encoding: 'utf8' },
  );
  expect(proc.error).toBeUndefined();
  return proc;
}

describe('dependency direction gate', () => {
  it('passes on the workspace packages', () => {
    const proc = runDepcruise(['packages'], 'json');
    const result = JSON.parse(proc.stdout) as DepcruiseResult;
    expect(result.summary.violations).toEqual([]);
    expect(proc.status).toBe(0);
  });

  it('reports errors for fixture violations and exits non-zero', () => {
    const proc = runDepcruise([fixturesDir], 'err');
    expect(proc.status).not.toBe(0);
    expect(proc.stdout).toContain('error');
  });

  let fixtureViolations: Violation[] = [];

  beforeAll(() => {
    const proc = runDepcruise([fixturesDir], 'json');
    const result = JSON.parse(proc.stdout) as DepcruiseResult;
    fixtureViolations = result.summary.violations;
  });

  const expectedViolations: [rule: string, from: string][] = [
    ['shared-no-internal', `${fixturesDir}/shared/src/imports-internal.ts`],
    ['shared-no-internal', `${fixturesDir}/shared/src/imports-ipc.ts`],
    ['shared-no-transport', `${fixturesDir}/shared/src/imports-transport.ts`],
    ['ipc-internal-direction', `${fixturesDir}/ipc/src/imports-core.ts`],
    ['core-no-electron', `${fixturesDir}/core/src/imports-electron.ts`],
    ['core-no-platform-ffi', `${fixturesDir}/core/src/imports-platform-ffi.ts`],
    ['core-no-transport', `${fixturesDir}/core/src/imports-child-process.ts`],
    ['core-no-transport', `${fixturesDir}/core/src/imports-transport.ts`],
    ['core-no-host-sdk', `${fixturesDir}/core/src/imports-host-sdk.ts`],
    ['core-no-storage-driver', `${fixturesDir}/core/src/imports-storage-driver.ts`],
    ['core-no-model-sdk', `${fixturesDir}/core/src/imports-model-sdk.ts`],
    ['core-internal-direction', `${fixturesDir}/core/src/imports-adapters.ts`],
    ['core-internal-direction', `${fixturesDir}/core/src/imports-ipc.ts`],
    ['adapters-internal-direction', `${fixturesDir}/adapters/src/imports-app.ts`],
    ['app-internal-direction', `${fixturesDir}/app/src/imports-mcp.ts`],
    ['mcp-no-sqlite-driver', `${fixturesDir}/mcp/src/imports-sqlite.ts`],
    ['mcp-internal-direction', `${fixturesDir}/mcp/src/imports-core.ts`],
    ['agent-pack-internal-direction', `${fixturesDir}/agent-pack/src/imports-core.ts`],
    ['no-circular', `${fixturesDir}/core/src/cycle-a.ts`],
    ['no-circular', `${fixturesDir}/adapters/src/index.ts`],
  ];

  it('has a violation fixture for every forbidden rule', async () => {
    const configUrl = pathToFileURL(join(repoRoot, '.dependency-cruiser.mjs')).href;
    const configModule = (await import(configUrl)) as {
      default?: { forbidden?: { name?: unknown }[] };
    };
    const ruleNames = (configModule.default?.forbidden ?? [])
      .map((rule) => rule.name)
      .filter((name): name is string => typeof name === 'string');
    const fixtureRules = new Set(expectedViolations.map(([rule]) => rule));
    expect(ruleNames.filter((name) => !fixtureRules.has(name))).toEqual([]);
    expect(fixtureRules.size).toBeGreaterThan(0);
  });

  it.each(expectedViolations)('blocks %s in %s', (rule, from) => {
    const violations = fixtureViolations.filter(
      (violation) => violation.rule.name === rule && violation.from === from,
    );
    expect(violations.length).toBeGreaterThan(0);
  });
});
