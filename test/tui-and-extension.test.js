'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildPlaywrightMcpArgs } = require('../src/playwright-runner');
const { parseTunnelCliOptions } = require('../src/tunnel-manager');
const {
  stripAnsi,
  redactSecrets,
  maskToken,
  visibleWidth,
  renderDashboardFrame,
  renderLogsFrame,
  renderHelpFrame
} = require('../src/tui');

test('buildPlaywrightMcpArgs handles --extension and --profile-dir-name cleanly', () => {
  const args = buildPlaywrightMcpArgs({
    internalPort: 4567,
    extension: true,
    profileDirName: 'Profile 1',
    headless: true,
    browser: 'chrome'
  });
  assert.deepEqual(args, [
    '--port', '4567',
    '--host', '127.0.0.1',
    '--shared-browser-context',
    '--extension',
    '--profile-dir-name', 'Profile 1',
    '--browser', 'chrome'
  ]);
});

test('parseTunnelCliOptions supports BROWSER_BRIDGE_TUNNEL_HEALTH_INTERVAL_MS', () => {
  const opts = parseTunnelCliOptions([], { BROWSER_BRIDGE_TUNNEL_HEALTH_INTERVAL_MS: '45000' });
  assert.equal(opts.tunnelHealthIntervalMs, 45000);
});

test('tui helpers redact secrets and mask tokens', () => {
  assert.equal(
    redactSecrets('GET /mcp?token=abc123&foo=bar'),
    'GET /mcp?token=[REDACTED]&foo=bar'
  );
  assert.equal(maskToken('abcdef1234567890wxyz'), 'abcd…wxyz');
  assert.equal(visibleWidth('\x1b[1;38;2;210;255;0mOK\x1b[0m'), 2);
});

test('tui renderers fit within terminal dimensions and show named tunnel state', () => {
  const state = {
    version: '1.1.0',
    browserModeDesc: 'Chrome/Edge Extension (live browser)',
    useNamedTunnel: true,
    proxyPort: 3100,
    upstreamPort: 49123,
    mcpStatus: 'online',
    tunnelStatus: 'online',
    tunnelAlive: true,
    tunnelDownReason: '',
    tunnelRecoveryNotice: null,
    publicUrl: 'https://browser-bridge.example.workers.dev',
    authToken: '0123456789abcdef0123456789abcdef0123456789abcdef',
    startedAt: Date.now() - 5000,
    profileDir: 'C:\\Users\\demo\\.browser-bridge\\profile',
    configPath: 'C:\\Users\\demo\\.browser-bridge\\config.json',
    logPath: 'C:\\Users\\demo\\.browser-bridge\\logs\\requests.log',
    stats: { total: 3, authErrors: 1, errors: 0, last: 'POST /mcp → 200 (18ms)' },
    logs: ['[12:00:00] POST /mcp -> 200 (18ms)'],
    flash: '',
    view: 'dashboard',
    followLogs: true,
    logScrollOffset: 0,
    confirmingExit: false,
    confirmingTunnelReset: false
  };

  for (const [cols, rows] of [[100, 30], [72, 18], [50, 14]]) {
    const dash = renderDashboardFrame(state, cols, rows);
    assert.ok(dash.length <= rows);
    const plain = stripAnsi(dash.join('\n'));
    assert.match(plain, /NAMED|ONLINE/);
    assert.ok(!plain.includes(state.authToken), 'raw authToken must never appear in dashboard');

    const logs = renderLogsFrame(state, cols, rows);
    assert.ok(logs.length <= rows);

    const help = renderHelpFrame(state, cols, rows);
    assert.ok(help.length <= rows);
  }
});
