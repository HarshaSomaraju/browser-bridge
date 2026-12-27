'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { startPlaywrightMcp } = require('../src/playwright-runner');

test('startPlaywrightMcp turns off the Playwright MCP heartbeat', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-runner-'));
  const cliPath = path.join(dir, 'cli.js');
  fs.writeFileSync(cliPath, `
    const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
    require('node:http')
      .createServer((req, res) => res.end(String(process.env.PLAYWRIGHT_MCP_PING_TIMEOUT_MS)))
      .listen(port, '127.0.0.1');
  `);
  const mcp = await startPlaywrightMcp({ cliPath, isolated: true });
  t.after(async () => {
    await mcp.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const res = await fetch(`http://127.0.0.1:${mcp.port}/`);
  assert.equal(await res.text(), '0');
});
