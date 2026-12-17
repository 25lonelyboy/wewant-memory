import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

interface PackageManifest {
  exports?: Record<string, unknown>;
  scripts?: Record<string, string>;
}

interface TsConfig {
  compilerOptions?: { paths?: Record<string, string[]> };
}

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

describe('shared 子路径导出登记一致', () => {
  it('exports、构建入口、tsconfig paths 与 vitest alias 保持同步', async () => {
    const manifest = JSON.parse(
      await readFile(join(repoRoot, 'packages/shared/package.json'), 'utf8'),
    ) as PackageManifest;
    const tsconfig = JSON.parse(
      await readFile(join(repoRoot, 'tsconfig.base.json'), 'utf8'),
    ) as TsConfig;
    const vitestConfig = await readFile(join(repoRoot, 'vitest.config.ts'), 'utf8');
    const vitestConfigSource = vitestConfig.replaceAll('\\', '');

    const subpaths = Object.keys(manifest.exports ?? {})
      .filter((key) => key !== '.')
      .map((key) => key.replace(/^\.\//, ''));
    const paths = tsconfig.compilerOptions?.paths ?? {};
    const sharedPaths = Object.keys(paths).filter((key) =>
      key.startsWith('@wewant-memory/shared/'),
    );
    const buildScript = manifest.scripts?.['build'] ?? '';

    expect(subpaths.length).toBeGreaterThan(0);
    for (const subpath of subpaths) {
      const specifier = `@wewant-memory/shared/${subpath}`;
      expect(paths[specifier], `tsconfig.base.json 缺少 ${specifier}`).toEqual([
        `./packages/shared/src/${subpath}.ts`,
      ]);
      expect(vitestConfigSource, `vitest.config.ts 缺少 ${specifier}`).toContain(specifier);
      expect(buildScript, `shared 构建脚本缺少 src/${subpath}.ts`).toContain(`src/${subpath}.ts`);
    }
    expect(sharedPaths).toEqual(subpaths.map((subpath) => `@wewant-memory/shared/${subpath}`));
  });
});
