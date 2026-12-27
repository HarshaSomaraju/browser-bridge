'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn, execFile, execFileSync } = require('node:child_process');

function resolvePlaywrightMcpCli() {
  try {
    return require.resolve('@playwright/mcp/cli.js');
  } catch {
    // Continue to sibling / global npm lookups.
  }

  const nodeBinDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeBinDir, 'node_modules', '@playwright', 'mcp', 'cli.js'),
    path.join(nodeBinDir, '..', 'lib', 'node_modules', '@playwright', 'mcp', 'cli.js')
  ];

  try {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const globalRoot = execFileSync(npmCmd, ['root', '-g'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: process.platform === 'win32'
    }).toString().trim();
    if (globalRoot) {
      candidates.push(path.join(globalRoot, '@playwright', 'mcp', 'cli.js'));
    }
  } catch {
    // Ignore global npm lookup errors.
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    'Could not locate @playwright/mcp/cli.js. Install it globally with: npm install -g @playwright/mcp'
  );
}

function getFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      server.close(err => {
        if (err) return reject(err);
        resolve(port);
      });
    });
  });
}

function waitForPortOpen(port, { host = '127.0.0.1', timeoutMs = 15000, child = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    if (child) {
      child.once('exit', (code, signal) => {
        fail(new Error(`Playwright MCP exited before listening (code=${code}, signal=${signal})`));
      });
      child.once('error', fail);
    }

    const attempt = () => {
      if (settled) return;
      const socket = net.connect({ host, port });
      socket.once('connect', () => {
        socket.destroy();
        if (!settled) {
          settled = true;
          resolve();
        }
      });
      socket.once('error', () => {
        socket.destroy();
        if (settled) return;
        if (Date.now() >= deadline) {
          fail(new Error(`Timed out waiting for Playwright MCP on ${host}:${port}`));
          return;
        }
        setTimeout(attempt, 100);
      });
    };

    attempt();
  });
}

function buildPlaywrightMcpArgs({
  internalPort,
  profileDir,
  profileDirName = '',
  outputDir = '',
  isolated = false,
  headless = false,
  extension = false,
  browser = '',
  executablePath = '',
  cdpEndpoint = '',
  caps = '',
  viewportSize = ''
}) {
  const args = [
    '--port', String(internalPort),
    '--host', '127.0.0.1',
    '--shared-browser-context'
  ];

  if (extension) {
    args.push('--extension');
    if (profileDirName) args.push('--profile-dir-name', profileDirName);
  } else if (cdpEndpoint) {
    args.push('--cdp-endpoint', cdpEndpoint);
  } else if (isolated) {
    args.push('--isolated');
  } else if (profileDir) {
    fs.mkdirSync(profileDir, { recursive: true });
    args.push('--user-data-dir', profileDir);
  }

  if (outputDir) {
    fs.mkdirSync(outputDir, { recursive: true });
    args.push('--output-dir', outputDir);
  }

  if (headless && !extension) args.push('--headless');
  if (executablePath) {
    args.push('--executable-path', executablePath);
  } else if (browser && browser.toLowerCase() !== 'brave') {
    args.push('--browser', browser);
  }
  if (caps) args.push('--caps', caps);
  if (viewportSize) args.push('--viewport-size', viewportSize);

  return args;
}

async function warmUpPlaywrightMcp(port, { timeoutMs = 20000 } = {}) {
  const post = async (sessionId, body) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      };
      if (sessionId) headers['Mcp-Session-Id'] = sessionId;
      const res = await fetch(`http://localhost:${port}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal
      });
      await res.text();
      return { status: res.status, sessionId: res.headers.get('mcp-session-id') };
    } finally {
      clearTimeout(timer);
    }
  };

  const init = await post(null, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'browser-bridge-warmup', version: '1.2.0' }
    }
  });
  if (!init.sessionId) {
    throw new Error(`Warm-up initialize returned HTTP ${init.status} without Mcp-Session-Id`);
  }
  await post(init.sessionId, { jsonrpc: '2.0', method: 'notifications/initialized' });
  const tabs = await post(init.sessionId, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'browser_tabs', arguments: { action: 'list' } }
  });
  return { status: tabs.status };
}

function killProcessTree(child) {
  if (!child || !child.pid) return Promise.resolve();
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    child.once('exit', finish);
    setTimeout(finish, 2500).unref();

    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
        try { child.kill(); } catch {}
      });
      return;
    }

    try {
      child.kill('SIGTERM');
    } catch {
      finish();
    }
  });
}

async function startPlaywrightMcp({
  cliPath = resolvePlaywrightMcpCli(),
  internalPort,
  profileDir,
  profileDirName = '',
  outputDir = '',
  isolated = false,
  headless = false,
  extension = false,
  browser = '',
  executablePath = '',
  cdpEndpoint = '',
  caps = '',
  viewportSize = '',
  onLog = () => {}
}) {
  const port = internalPort || await getFreeLoopbackPort();
  const mcpArgs = buildPlaywrightMcpArgs({
    internalPort: port,
    profileDir,
    profileDirName,
    outputDir,
    isolated,
    headless,
    extension,
    browser,
    executablePath,
    cdpEndpoint,
    caps,
    viewportSize
  });

  const child = spawn(process.execPath, [cliPath, ...mcpArgs], {
    stdio: ['ignore', 'pipe', 'pipe'],
    // Gemini never answers MCP pings, so the default 5s heartbeat kills its session after the first tool call.
    env: { PLAYWRIGHT_MCP_PING_TIMEOUT_MS: '0', ...process.env },
    windowsHide: true
  });

  const forwardLines = (stream, label) => {
    let buffer = '';
    stream.on('data', chunk => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) onLog(`[playwright:${label}] ${trimmed}`);
      }
    });
  };

  if (child.stdout) forwardLines(child.stdout, 'out');
  if (child.stderr) forwardLines(child.stderr, 'err');

  await waitForPortOpen(port, { child, timeoutMs: 15000 });

  return {
    port,
    child,
    stop: () => killProcessTree(child)
  };
}

module.exports = {
  resolvePlaywrightMcpCli,
  getFreeLoopbackPort,
  waitForPortOpen,
  buildPlaywrightMcpArgs,
  warmUpPlaywrightMcp,
  killProcessTree,
  startPlaywrightMcp
};
