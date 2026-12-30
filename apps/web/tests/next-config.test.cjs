const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ts = require('typescript');

function webConfig() {
  const source = fs.readFileSync(path.join(__dirname, '../next.config.ts'), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = { exports: {}, process: { env: {} } };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const deployConfig = () => import(pathToFileURL(path.join(__dirname, '../../../deploy/next.config.mjs')).href);

test('every page gets the security headers, and the service worker is never cached', async () => {
  const config = webConfig();
  const rules = await config.default.headers();
  const all = rules.find((rule) => rule.source === '/:path*');
  const headers = Object.fromEntries(all.headers.map((header) => [header.key, header.value]));
  assert.match(headers['Content-Security-Policy'], /frame-ancestors 'self'/);
  assert.match(headers['Content-Security-Policy'], /object-src 'none'/);
  assert.equal(headers['X-Frame-Options'], 'SAMEORIGIN');
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(headers['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.match(headers['Permissions-Policy'], /geolocation=\(self\)/, 'timers and the property pin use the location');
  const worker = rules.find((rule) => rule.source === '/sw.js');
  assert.match(worker.headers.find((header) => header.key === 'Cache-Control').value, /no-store/);
});

test('the container copy (deploy/next.config.mjs) matches the web app config', async () => {
  const web = webConfig(),
    deploy = await deployConfig();
  assert.deepEqual(JSON.parse(JSON.stringify(deploy.securityHeaders)), JSON.parse(JSON.stringify(web.securityHeaders)));
  assert.deepEqual(
    JSON.parse(JSON.stringify(await deploy.default.headers())),
    JSON.parse(JSON.stringify(await web.default.headers())),
  );
  assert.equal(deploy.default.reactStrictMode, web.default.reactStrictMode);
  const [webRewrite] = await web.default.rewrites(),
    [deployRewrite] = await deploy.default.rewrites();
  assert.equal(deployRewrite.source, webRewrite.source);
});
