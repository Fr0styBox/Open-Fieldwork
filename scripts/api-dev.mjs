import ts from 'typescript';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const config = fileURLToPath(new URL('../apps/api/tsconfig.json', import.meta.url));
const entry = fileURLToPath(new URL('../apps/api/dist/main.js', import.meta.url));
const format = {
  getCanonicalFileName: (name) => name,
  getCurrentDirectory: ts.sys.getCurrentDirectory,
  getNewLine: () => ts.sys.newLine,
};
let server;
let generation = 0;
let stopping = false;
const host = ts.createWatchCompilerHost(
  config,
  {},
  ts.sys,
  ts.createEmitAndSemanticDiagnosticsBuilderProgram,
  (diagnostic) => console.error(ts.formatDiagnostic(diagnostic, format)),
  (diagnostic) => console.log(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')),
);
const after = host.afterProgramCreate;
host.afterProgramCreate = (program) => {
  after?.(program);
  const diagnostics = ts.getPreEmitDiagnostics(program.getProgram());
  if (diagnostics.some((d) => d.category === ts.DiagnosticCategory.Error)) return;
  const ownGeneration = ++generation;
  const start = () => {
    if (!stopping && ownGeneration === generation)
      server = spawn(process.execPath, [entry], {
        stdio: 'inherit',
        windowsHide: true,
        env: process.env,
      });
  };
  if (server && server.exitCode === null) {
    server.once('exit', start);
    server.kill();
  } else start();
};
const watcher = ts.createWatchProgram(host);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    stopping = true;
    watcher.close();
    server?.kill();
  });
