const packagePath = (name) => `(^|/)packages/${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`;

const internalPackagePattern = (names) =>
  `^@wewant-memory/(${names.join('|')})(/|$)|(^|/)packages/(${names.join('|')})/`;

const sqliteDriverPattern = '(^|/)(better-sqlite3|sqlite3|sqlite-vec)($|/|@)|^node:sqlite($|/)';
const platformFfiPattern = '(^|/)koffi($|/|@)';
const nativeTransportPattern = '^(node:)?(net|http|https|http2|dgram|tls|child_process)($|/)';

export default {
  forbidden: [
    {
      name: 'shared-no-internal',
      severity: 'error',
      comment: 'shared 只放共享契约，不依赖任何内部包。',
      from: { path: packagePath('shared') },
      to: { path: internalPackagePattern(['core', 'ipc', 'adapters', 'app', 'mcp', 'agent-pack']) },
    },
    {
      name: 'ipc-internal-direction',
      severity: 'error',
      comment: 'ipc 只依赖 shared，不得反向依赖领域、实现或消费者包。',
      from: { path: packagePath('ipc') },
      to: { path: internalPackagePattern(['core', 'adapters', 'app', 'mcp', 'agent-pack']) },
    },
    {
      name: 'shared-no-transport',
      severity: 'error',
      comment: 'shared 只放契约与 schema，不承载网络、IPC 或子进程传输实现。',
      from: { path: packagePath('shared') },
      to: { path: nativeTransportPattern },
    },
    {
      name: 'core-no-electron',
      severity: 'error',
      comment: 'core 是可独立运行的领域运行时，不得依赖 Electron。',
      from: { path: packagePath('core') },
      to: { path: '(^|/)electron($|/|@)' },
    },
    {
      name: 'core-no-transport',
      severity: 'error',
      comment: 'core 保持传输无关，不创建 socket 或启动子进程；传输在 ipc，平台命令在 adapters。',
      from: { path: packagePath('core') },
      to: { path: nativeTransportPattern },
    },
    {
      name: 'core-no-platform-ffi',
      severity: 'error',
      comment: 'core 通过端口访问平台能力，不直接依赖 koffi 等平台 FFI。',
      from: { path: packagePath('core') },
      to: { path: platformFfiPattern },
    },
    {
      name: 'core-no-host-sdk',
      severity: 'error',
      comment: 'core 不得依赖宿主或 Agent 集成 SDK，宿主适配在 agent-pack 与 mcp。',
      from: { path: packagePath('core') },
      to: { path: '(^|/)@modelcontextprotocol/|(^|/)@anthropic-ai/claude|(^|/)@qoder/' },
    },
    {
      name: 'core-no-storage-driver',
      severity: 'error',
      comment: 'core 通过存储端口访问数据，不直接依赖 SQLite 驱动。',
      from: { path: packagePath('core') },
      to: { path: sqliteDriverPattern },
    },
    {
      name: 'core-no-model-sdk',
      severity: 'error',
      comment: 'core 通过模型端口调用模型，不直接依赖具体模型 SDK。',
      from: { path: packagePath('core') },
      to: { path: '(^|/)(openai|@anthropic-ai/sdk)($|/|@)' },
    },
    {
      name: 'core-internal-direction',
      severity: 'error',
      comment: 'core 只能依赖 shared，不得反向依赖 ipc、消费者或实现层。',
      from: { path: packagePath('core') },
      to: { path: internalPackagePattern(['ipc', 'adapters', 'app', 'mcp', 'agent-pack']) },
    },
    {
      name: 'adapters-internal-direction',
      severity: 'error',
      comment: 'adapters 只能依赖 core、shared 与 ipc。',
      from: { path: packagePath('adapters') },
      to: { path: internalPackagePattern(['app', 'mcp', 'agent-pack']) },
    },
    {
      name: 'app-internal-direction',
      severity: 'error',
      comment: 'app 只能依赖 core、adapters、shared 与 ipc。',
      from: { path: packagePath('app') },
      to: { path: internalPackagePattern(['mcp', 'agent-pack']) },
    },
    {
      name: 'mcp-no-sqlite-driver',
      severity: 'error',
      comment: 'MCP shim 不打开数据库，所有调用转发到 core。',
      from: { path: packagePath('mcp') },
      to: { path: sqliteDriverPattern },
    },
    {
      name: 'mcp-internal-direction',
      severity: 'error',
      comment: 'mcp 只能依赖 shared 与 ipc，不得依赖 core 或实现层。',
      from: { path: packagePath('mcp') },
      to: { path: internalPackagePattern(['core', 'adapters', 'app', 'agent-pack']) },
    },
    {
      name: 'agent-pack-internal-direction',
      severity: 'error',
      comment: 'agent-pack 只依赖 shared。',
      from: { path: packagePath('agent-pack') },
      to: { path: internalPackagePattern(['core', 'adapters', 'app', 'mcp']) },
    },
    {
      name: 'no-circular',
      severity: 'error',
      comment: '禁止循环依赖。',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(dist|out|coverage)/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
  },
};
