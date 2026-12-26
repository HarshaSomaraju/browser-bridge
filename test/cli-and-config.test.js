'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseCliArgs, formatCliHelp, DEFAULT_PORT } = require('../src/cli');
const {
  getPaths,
  detectBraveExecutable,
  readConfig,
  writeConfig,
  loadOrCreateAuthToken,
  rotateAuthToken
} = require('../src/config');

test('parseCliArgs defaults to port 3100 and isolated=false', () => {
  const parsed = parseCliArgs([], {});
  assert.equal(parsed.port, DEFAULT_PORT);
  assert.equal(parsed.explicitPort, false);
  assert.equal(parsed.isolated, false);
  assert.equal(parsed.headless, false);
  assert.equal(parsed.subcommand, '');
});

test('parseCliArgs handles port flags, env var, browser options, and subcommands', () => {
  const envParsed = parseCliArgs(['--isolated', '--headless', '--browser', 'chrome'], { BROWSER_BRIDGE_PORT: '3222' });
  assert.equal(envParsed.port, 3222);
  assert.equal(envParsed.explicitPort, true);
  assert.equal(envParsed.isolated, true);
  assert.equal(envParsed.headless, true);
  assert.equal(envParsed.browser, 'chrome');

  const cliParsed = parseCliArgs(['-p', '3333', '--cdp-endpoint=http://127.0.0.1:9222'], { BROWSER_BRIDGE_PORT: '3222' });
  assert.equal(cliParsed.port, 3333);
  assert.equal(cliParsed.cdpEndpoint, 'http://127.0.0.1:9222');

  const setupParsed = parseCliArgs(['setup'], {});
  assert.equal(setupParsed.subcommand, 'setup');

  const statusParsed = parseCliArgs(['status'], {});
  assert.equal(statusParsed.subcommand, 'status');

  const rotateParsed = parseCliArgs(['rotate-token'], {});
  assert.equal(rotateParsed.subcommand, 'rotate-token');

  const extParsed = parseCliArgs(['--extension', '--profile-dir-name', 'Profile 1', '--no-tui'], {});
  assert.equal(extParsed.extension, true);
  assert.equal(extParsed.profileDirName, 'Profile 1');
  assert.equal(extParsed.noTui, true);

  const loginParsed = parseCliArgs(['login', 'https://example.com', '--browser', 'brave', '--no-launch'], {});
  assert.equal(loginParsed.subcommand, 'login');
  assert.equal(loginParsed.loginUrl, 'https://example.com');
  assert.equal(loginParsed.browser, 'brave');
  assert.equal(loginParsed.noLaunch, true);

  assert.throws(() => parseCliArgs(['--extension', '--isolated'], {}), /Cannot combine/);
  assert.throws(() => parseCliArgs(['--extension', '--cdp-endpoint', 'http://127.0.0.1:9222'], {}), /Cannot combine/);
  assert.throws(() => parseCliArgs(['--profile-dir-name', 'Profile 1'], {}), /requires --extension/);

  assert.throws(() => parseCliArgs(['--port', '99999'], {}), /Invalid port/);
  assert.throws(() => parseCliArgs(['--unknown-flag'], {}), /Unknown option/);
  assert.ok(formatCliHelp('1.2.0').includes('browser-bridge'));
});

test('config persists browser settings alongside auth and tunnel config and detects Brave', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-cfg-'));
  try {
    const { configPath } = getPaths(tmpDir);
    const first = loadOrCreateAuthToken({ env: {}, configPath });
    assert.equal(first.source, 'generated');
    assert.match(first.token, /^[a-f0-9]{48}$/);

    writeConfig({
      tunnelToken: 'tok-abc',
      publicUrl: 'https://bb.example.com/mcp',
      browser: 'brave',
      executablePath: '/opt/brave/brave',
      profileDir: path.join(tmpDir, 'brave-profile')
    }, configPath);
    const loaded = loadOrCreateAuthToken({ env: {}, configPath });
    assert.equal(loaded.source, 'config');
    assert.equal(loaded.token, first.token);

    const cfg = readConfig(configPath);
    assert.equal(cfg.tunnelToken, 'tok-abc');
    assert.equal(cfg.publicUrl, 'https://bb.example.com');
    assert.equal(cfg.browser, 'brave');
    assert.equal(cfg.executablePath, '/opt/brave/brave');

    const rotated = rotateAuthToken(configPath);
    assert.notEqual(rotated, first.token);
    assert.equal(readConfig(configPath).tunnelToken, 'tok-abc');
    assert.equal(readConfig(configPath).browser, 'brave');
    assert.equal(readConfig(configPath).authToken, rotated);

    const fakeMatch = detectBraveExecutable({
      platform: 'linux',
      env: {},
      exists: (p) => p === '/usr/bin/brave-browser'
    });
    assert.equal(fakeMatch, '/usr/bin/brave-browser');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
