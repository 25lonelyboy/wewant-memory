import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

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

  const expectedViolations: [rule: string, from: string][] = [
    ['shared-no-internal', `${fixturesDir}/shared/src/imports-internal.ts`],
    ['core-no-electron', `${fixturesDir}/core/src/imports-electron.ts`],
    ['core-no-host-sdk', `${fixturesDir}/core/src/imports-host-sdk.ts`],
    ['core-internal-direction', `${fixturesDir}/core/src/imports-adapters.ts`],
    ['mcp-no-sqlite-driver', `${fixturesDir}/mcp/src/imports-sqlite.ts`],
    ['no-circular', `${fixturesDir}/core/src/cycle-a.ts`],
    ['no-circular', `${fixturesDir}/adapters/src/index.ts`],
  ];

  it.each(expectedViolations)('blocks %s in %s', (rule, from) => {
    const proc = runDepcruise([fixturesDir], 'json');
    const result = JSON.parse(proc.stdout) as DepcruiseResult;
    const violations = result.summary.violations.filter(
      (violation) => violation.rule.name === rule && violation.from === from,
    );
    expect(violations.length).toBeGreaterThan(0);
  });
});
