#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const { spawn, spawnSync } = require('node:child_process');

const pkg = require('../package.json');
const {
  getPaths,
  detectBraveExecutable,
  readConfig,
  writeConfig,
  isValidPublicUrl,
  normalizePublicUrl,
  loadOrCreateAuthToken,
  rotateAuthToken
} = require('../src/config');
const { parseCliArgs, formatCliHelp } = require('../src/cli');
const { ensureCloudflaredBinary } = require('../src/cloudflared');
const { createTunnelManager, parseTunnelCliOptions } = require('../src/tunnel-manager');
const { startPlaywrightMcp, warmUpPlaywrightMcp } = require('../src/playwright-runner');
const { chooseAvailablePort, createAuthProxy } = require('../src/auth-proxy');
const {
  C,
  maskToken,
  redactSecrets,
  renderDashboardFrame,
  renderLogsFrame,
  renderHelpFrame,
  createTuiController
} = require('../src/tui');

function copyToClipboard(text) {
  try {
    if (process.platform === 'win32') {
      const res = spawnSync('clip', [], { input: text, windowsHide: true });
      return res.status === 0;
    }
    if (process.platform === 'darwin') {
      const res = spawnSync('pbcopy', [], { input: text });
      return res.status === 0;
    }
    const res = spawnSync('xclip', ['-selection', 'clipboard'], { input: text });
    return res.status === 0;
  } catch {
    return false;
  }
}

function promptLine(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function promptHidden(question) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    if (!stdin.isTTY) {
      promptLine(question).then(resolve, reject);
      return;
    }

    stdout.write(question);
    stdin.resume();
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);

    let value = '';
    let settled = false;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      stdin.removeListener('data', onData);
      try { stdin.setRawMode(false); } catch {}
      stdout.write('\n');
      if (err) reject(err);
      else resolve(value.trim());
    };

    const onData = (chunk) => {
      const text = String(chunk).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
      for (const ch of text) {
        const code = ch.charCodeAt(0);
        if (ch === '\u0003') {
          finish(new Error('Setup cancelled.'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          finish();
          return;
        }
        if (code === 127 || ch === '\b') {
          if (value.length) value = value.slice(0, -1);
          continue;
        }
        if (code < 32) continue;
        value += ch;
      }
    };

    stdin.on('data', onData);
  });
}

function decodeTunnelId(tunnelToken) {
  try {
    const parsed = JSON.parse(Buffer.from(String(tunnelToken || ''), 'base64').toString('utf8'));
    return parsed && typeof parsed.t === 'string' ? parsed.t : '';
  } catch {
    return '';
  }
}

function isPortListening(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => {
      s.destroy();
      resolve(false);
    });
  });
}

async function runSetup(paths) {
  if (!process.stdin.isTTY) {
    process.stderr.write(`\n  ${C.redBold}● [ERROR]${C.reset} \`browser-bridge setup\` requires an interactive terminal.\n\n`);
    process.exit(1);
  }

  const existing = readConfig(paths.configPath);
  process.stdout.write(`\n  ${C.voltBold}● BROWSER BRIDGE SETUP${C.reset}\n`);
  process.stdout.write(`  ${C.slate}Configures a fixed MCP URL via a Cloudflare named tunnel.${C.reset}\n`);
  process.stdout.write(`  ${C.slate}Target local port: ${C.cyanBold}http://127.0.0.1:3100${C.reset} ${C.slate}(via Public Hostname or Workers VPC).${C.reset}\n`);
  process.stdout.write(`  ${C.slate}Config file: ${paths.configPath}${C.reset}\n\n`);

  const tokenInput = await promptHidden(
    existing.tunnelToken
      ? '  Tunnel token (Enter to keep saved, or type "clear" to remove): '
      : '  Tunnel token: '
  );
  if (tokenInput.toLowerCase() === 'clear') {
    writeConfig({ tunnelToken: '', publicUrl: '' }, paths.configPath);
    process.stdout.write(`\n  ${C.voltBold}✓ [CLEARED]${C.reset} ${C.white}Reverted to ephemeral quick tunnels.${C.reset}\n\n`);
    return;
  }

  const tunnelToken = tokenInput || existing.tunnelToken;
  if (!tunnelToken) {
    process.stdout.write(`\n  ${C.redBold}● [CANCELLED]${C.reset} ${C.white}No token was saved.${C.reset}\n\n`);
    return;
  }

  const urlInput = await promptLine(
    existing.publicUrl
      ? `  Public HTTPS URL [${existing.publicUrl}]: `
      : '  Public HTTPS URL (e.g. https://browser-mcp.example.com): '
  );
  const publicUrl = normalizePublicUrl(urlInput || existing.publicUrl);
  if (!isValidPublicUrl(publicUrl)) {
    throw new Error(`Invalid HTTPS URL: "${publicUrl}". Must start with https://`);
  }

  writeConfig({ tunnelToken, publicUrl }, paths.configPath);
  process.stdout.write(`\n  ${C.voltBold}✓ [SAVED]${C.reset} ${C.white}Browser Bridge will use ${C.cyanBold}${publicUrl}/mcp${C.reset}\n`);
  process.stdout.write(`  ${C.slate}Start it with: ${C.white}browser-bridge${C.reset}\n\n`);
}

function resolveBrowserSettings(cli, savedConfig, paths) {
  const browser = (cli.browser || (cli.extension ? '' : savedConfig.browser) || '').trim();
  const isBrave = browser.toLowerCase() === 'brave';
  let executablePath = (
    cli.executablePath ||
    (!cli.extension && (!cli.browser || isBrave) ? savedConfig.executablePath : '') ||
    ''
  ).trim();

  if (isBrave && !executablePath) {
    executablePath = detectBraveExecutable();
    if (!executablePath) {
      throw new Error('Could not find Brave browser executable. Pass --executable-path <path-to-brave>.');
    }
  }

  const profileDir = cli.profileDir
    ? path.resolve(cli.profileDir)
    : savedConfig.profileDir && (!cli.browser || isBrave)
      ? path.resolve(savedConfig.profileDir)
      : isBrave
        ? paths.braveProfileDir
        : paths.profileDir;

  return { browser, isBrave, executablePath, profileDir };
}

function runLogin(browserSettings, loginUrl) {
  const exe = browserSettings.executablePath;
  if (!exe) {
    throw new Error(
      'No browser executable path configured. Configure Brave in ~/.browser-bridge/config.json or pass --browser brave / --executable-path <path>.'
    );
  }
  fs.mkdirSync(browserSettings.profileDir, { recursive: true });
  const launchArgs = [`--user-data-dir=${browserSettings.profileDir}`, '--no-first-run'];
  if (loginUrl) launchArgs.push(loginUrl);

  const proc = spawn(exe, launchArgs, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false
  });
  proc.unref();

  const label = browserSettings.isBrave ? 'Brave' : (browserSettings.browser || 'Browser');
  process.stdout.write(`\n  ${C.voltBold}● [LAUNCHED]${C.reset} Opened dedicated ${label} profile:\n`);
  process.stdout.write(`  ${C.slate}Profile:${C.reset} ${browserSettings.profileDir}\n`);
  if (loginUrl) process.stdout.write(`  ${C.slate}URL:${C.reset}     ${C.cyan}${loginUrl}${C.reset}\n`);
  process.stdout.write(`  ${C.slate}Sign in to your sites, then close that window before running \`browser-bridge\`.${C.reset}\n\n`);
}

async function runStatus(paths, port) {
  const cfg = readConfig(paths.configPath);
  const named = Boolean(cfg.tunnelToken && isValidPublicUrl(cfg.publicUrl));
  const listening = await isPortListening(port, '127.0.0.1');
  const tunnelId = cfg.tunnelToken ? decodeTunnelId(cfg.tunnelToken) : '';
  const profileShown = cfg.profileDir || (cfg.browser.toLowerCase() === 'brave' ? paths.braveProfileDir : paths.profileDir);

  process.stdout.write(`\n  ${C.voltBold}● BROWSER BRIDGE v${pkg.version}${C.reset}\n`);
  process.stdout.write(`  ${C.slate}Config:${C.reset}      ${paths.configPath}\n`);
  process.stdout.write(`  ${C.slate}Browser:${C.reset}     ${cfg.browser || 'default (Playwright Chrome)'}\n`);
  if (cfg.executablePath) process.stdout.write(`  ${C.slate}Executable:${C.reset}  ${cfg.executablePath}\n`);
  process.stdout.write(`  ${C.slate}Profile:${C.reset}     ${profileShown}\n`);
  process.stdout.write(`  ${C.slate}Logs:${C.reset}        ${path.join(paths.logsDir, 'requests.log')}\n`);
  process.stdout.write(`  ${C.slate}Tunnel Mode:${C.reset} ${named ? `${C.voltBold}NAMED${C.reset}` : `${C.cyanBold}QUICK${C.reset}`}\n`);
  if (tunnelId) process.stdout.write(`  ${C.slate}Tunnel ID:${C.reset}   ${tunnelId}\n`);
  if (cfg.publicUrl) process.stdout.write(`  ${C.slate}Public URL:${C.reset}  ${C.cyanBold}${cfg.publicUrl}/mcp${C.reset}\n`);
  process.stdout.write(`  ${C.slate}Auth Token:${C.reset}  ${cfg.authToken ? maskToken(cfg.authToken) : '(will be generated on first run)'}\n`);
  process.stdout.write(`  ${C.slate}Port ${port}:${C.reset}   ${listening ? `${C.voltBold}LISTENING${C.reset}` : `${C.slate}FREE${C.reset}`}\n\n`);
}

function appendLogFile(logsDir, line) {
  try {
    fs.mkdirSync(logsDir, { recursive: true });
    const safeLine = redactSecrets(String(line).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''));
    const logPath = path.join(logsDir, 'requests.log');
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${safeLine}\n`);
  } catch {
    // Logging must never crash the server.
  }
}

function describeBrowserMode(cli, browserSettings) {
  let desc;
  if (cli.extension) {
    desc = cli.profileDirName
      ? `Chrome/Edge Extension (${cli.profileDirName})`
      : 'Chrome/Edge Extension (live browser)';
  } else if (cli.cdpEndpoint) {
    desc = `CDP (${cli.cdpEndpoint})`;
  } else if (cli.isolated) {
    desc = `${browserSettings.isBrave ? 'Brave ' : ''}Isolated (in-memory)`;
  } else if (browserSettings.isBrave) {
    desc = `Brave profile (${browserSettings.profileDir})`;
  } else {
    desc = `Profile (${browserSettings.profileDir})`;
  }
  const extras = [];
  if (cli.browser && !browserSettings.isBrave) extras.push(cli.browser);
  if (cli.headless && !cli.extension) extras.push('headless');
  if (cli.caps) extras.push(`caps:${cli.caps}`);
  return extras.length ? `${desc} [${extras.join(', ')}]` : desc;
}

async function main() {
  const paths = getPaths();
  let cli;
  let tunnelCli;

  try {
    cli = parseCliArgs(process.argv.slice(2), process.env);
    tunnelCli = parseTunnelCliOptions(process.argv.slice(2), process.env);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n\n${formatCliHelp(pkg.version)}`);
    process.exit(1);
  }

  if (cli.showHelp) {
    process.stdout.write(formatCliHelp(pkg.version));
    return;
  }

  if (cli.subcommand === 'setup') {
    await runSetup(paths);
    return;
  }

  if (cli.subcommand === 'status') {
    await runStatus(paths, cli.port);
    return;
  }

  if (cli.subcommand === 'rotate-token') {
    const newToken = rotateAuthToken(paths.configPath);
    process.stdout.write(`\n  ${C.voltBold}● [ROTATED]${C.reset} New auth token saved (${maskToken(newToken)}).\n`);
    process.stdout.write(`  ${C.slate}Restart Browser Bridge and press [C] to copy the updated MCP URL.${C.reset}\n\n`);
    return;
  }

  const savedConfig = readConfig(paths.configPath);
  if (cli.subcommand === 'login') {
    const browserSettings = resolveBrowserSettings(cli, savedConfig, paths);
    runLogin(browserSettings, cli.loginUrl);
    return;
  }

  if (savedConfig.tunnelToken && !isValidPublicUrl(savedConfig.publicUrl)) {
    process.stderr.write(`\n  ${C.redBold}● [CONFIG ERROR]${C.reset} A tunnel token is saved but publicUrl is missing or invalid.\n`);
    process.stderr.write(`  ${C.slate}Run \`browser-bridge setup\` to set a valid https:// URL or clear the token.${C.reset}\n\n`);
    process.exit(1);
  }

  const { token: authToken } = loadOrCreateAuthToken({ env: process.env, configPath: paths.configPath });
  const useNamedTunnel = Boolean(savedConfig.tunnelToken && savedConfig.publicUrl);

  const publicPort = await chooseAvailablePort({
    startPort: cli.port,
    explicit: cli.explicitPort || useNamedTunnel
  });

  const browserSettings = resolveBrowserSettings(cli, savedConfig, paths);
  const effectiveProfileDir = browserSettings.profileDir;
  const browserModeDesc = describeBrowserMode(cli, browserSettings);
  const useTui = Boolean(process.stdout.isTTY && !cli.noTui);
  const tui = createTuiController({ version: pkg.version });

  const logPath = path.join(paths.logsDir, 'requests.log');
  const state = {
    version: pkg.version,
    browserModeDesc,
    useNamedTunnel,
    proxyPort: publicPort,
    upstreamPort: 0,
    mcpStatus: 'starting', // starting | online | restarting | failed
    tunnelStatus: 'starting', // starting | online | reconnecting | down
    tunnelAlive: false,
    tunnelDownReason: '',
    tunnelRecoveryNotice: null,
    publicUrl: useNamedTunnel ? savedConfig.publicUrl : '',
    authToken,
    startedAt: Date.now(),
    profileDir: effectiveProfileDir,
    configPath: paths.configPath,
    logPath,
    stats: { total: 0, authErrors: 0, errors: 0, last: '' },
    logs: [],
    flash: '',
    view: 'dashboard', // dashboard | logs | help
    followLogs: true,
    logScrollOffset: 0,
    confirmingExit: false,
    confirmingTunnelReset: false
  };

  let flashTimer = null;
  let refreshTimer = null;
  let isEstablishingTunnel = false;
  let shuttingDown = false;
  let currentMcp = null;
  let tunnelManager = null;

  const render = () => {
    if (!useTui || !tui.isActive() || isEstablishingTunnel || shuttingDown) return;
    if (state.view === 'logs') tui.paintFrame(renderLogsFrame(state));
    else if (state.view === 'help') tui.paintFrame(renderHelpFrame(state));
    else tui.paintFrame(renderDashboardFrame(state));
  };

  const setFlash = (text, ms = 6000) => {
    state.flash = text;
    clearTimeout(flashTimer);
    if (ms > 0) {
      flashTimer = setTimeout(() => {
        state.flash = '';
        render();
      }, ms);
      if (typeof flashTimer.unref === 'function') flashTimer.unref();
    }
    if (!useTui) {
      process.stdout.write(`${text}\n`);
    } else {
      render();
    }
  };

  const logLine = (msg) => {
    const safeMsg = redactSecrets(String(msg));
    appendLogFile(paths.logsDir, safeMsg);
    const ts = new Date().toTimeString().slice(0, 8);
    const entry = `${C.dim}[${ts}]${C.reset} ${safeMsg}`;
    state.logs.push(entry);
    if (state.logs.length > 500) state.logs.shift();
    if (!useTui) {
      process.stdout.write(`[${ts}] ${safeMsg.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')}\n`);
    } else {
      render();
    }
  };

  const restoreTerminal = () => {
    clearTimeout(flashTimer);
    clearInterval(refreshTimer);
    if (process.stdin.isTTY) {
      try { process.stdin.setRawMode(false); } catch {}
      process.stdin.pause();
    }
    tui.leave();
  };

  const shutdown = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    restoreTerminal();
    process.stdout.write(`\n${C.slate}Shutting down Browser Bridge...${C.reset}\n`);
    try {
      if (tunnelManager) await tunnelManager.shutdown();
    } catch {}
    try {
      await proxy.close();
    } catch {}
    try {
      if (currentMcp) await currentMcp.stop();
    } catch {}
    process.exit(exitCode);
  };

  process.on('SIGINT', () => { void shutdown(0); });
  process.on('SIGTERM', () => { void shutdown(0); });
  process.on('uncaughtException', (err) => {
    restoreTerminal();
    process.stderr.write(`\n${C.redBold}● [UNCAUGHT ERROR]${C.reset} ${err && err.stack ? err.stack : err}\n`);
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    restoreTerminal();
    process.stderr.write(`\n${C.redBold}● [UNHANDLED REJECTION]${C.reset} ${reason}\n`);
    process.exit(1);
  });

  if (useTui) {
    await tui.playSplash(1000);
  } else {
    process.stdout.write(`\nBrowser Bridge v${pkg.version} — Playwright MCP + Cloudflare Tunnel\n`);
    process.stdout.write(`Browser: ${browserModeDesc}\n`);
    process.stdout.write(`Tunnel:  ${useNamedTunnel ? `NAMED (${savedConfig.publicUrl})` : 'QUICK (ephemeral trycloudflare.com)'}\n`);
    process.stdout.write('Starting Playwright MCP...\n');
  }

  const startMcp = () => startPlaywrightMcp({
    profileDir: effectiveProfileDir,
    profileDirName: cli.profileDirName,
    outputDir: paths.outputDir,
    isolated: cli.isolated,
    headless: cli.headless,
    extension: cli.extension,
    browser: browserSettings.browser,
    executablePath: browserSettings.executablePath,
    cdpEndpoint: cli.cdpEndpoint,
    caps: cli.caps,
    viewportSize: cli.viewportSize,
    onLog: logLine
  });

  const attachCrashRecovery = (mcpInstance) => {
    mcpInstance.child.once('exit', async (code, signal) => {
      if (shuttingDown) return;
      state.mcpStatus = 'restarting';
      state.upstreamPort = 0;
      logLine(`${C.redBold}Playwright MCP exited unexpectedly (code=${code}, signal=${signal}); restarting...${C.reset}`);
      currentMcp = null;
      await new Promise(r => setTimeout(r, 1500));
      if (shuttingDown) return;
      try {
        currentMcp = await startMcp();
        state.mcpStatus = 'online';
        state.upstreamPort = currentMcp.port;
        attachCrashRecovery(currentMcp);
        logLine(`Playwright MCP restarted on internal port ${currentMcp.port}.`);
      } catch (err) {
        state.mcpStatus = 'failed';
        logLine(`${C.redBold}Failed to restart Playwright MCP: ${err.message}${C.reset}`);
      }
    });
  };

  try {
    currentMcp = await startMcp();
    state.mcpStatus = 'online';
    state.upstreamPort = currentMcp.port;
    attachCrashRecovery(currentMcp);
    logLine(`Playwright MCP ready on internal port ${currentMcp.port}.`);
  } catch (err) {
    state.mcpStatus = 'failed';
    restoreTerminal();
    throw err;
  }

  if (!cli.noLaunch && !cli.headless && !cli.extension && !cli.cdpEndpoint) {
    const targetName = browserSettings.isBrave ? 'Brave' : (browserSettings.browser || 'browser');
    logLine(`Opening dedicated ${targetName} window...`);
    warmUpPlaywrightMcp(currentMcp.port).then(() => {
      logLine(`Dedicated ${targetName} window ready.`);
    }).catch((err) => {
      logLine(`${C.redBold}Browser warm-up failed:${C.reset} ${err.message}`);
    });
  }

  const proxy = createAuthProxy({
    getUpstreamPort: () => (currentMcp ? currentMcp.port : 0),
    isUpstreamReady: () => Boolean(currentMcp),
    authToken,
    onRequestLog: logLine,
    onRequestEvent: (ev) => {
      if (ev.isProbe && ev.statusCode === 200) return;
      state.stats.total += 1;
      if (ev.statusCode === 401) state.stats.authErrors += 1;
      else if (ev.statusCode >= 500) state.stats.errors += 1;
      state.stats.last = `${ev.method} ${ev.pathname} → ${ev.statusCode} (${ev.durationMs}ms)`;
      render();
    }
  });
  await proxy.listen(publicPort, '127.0.0.1');
  logLine(`Auth proxy listening on http://127.0.0.1:${publicPort}`);

  const cloudflaredBin = await ensureCloudflaredBinary({
    scriptDir: path.join(__dirname, '..', 'src'),
    cacheDir: paths.binDir,
    onStatus: logLine
  });

  let latestMcpUrl = '';

  tunnelManager = createTunnelManager({
    getCloudflaredBin: () => cloudflaredBin,
    useNamedTunnel,
    tunnelToken: savedConfig.tunnelToken,
    fixedPublicUrl: savedConfig.publicUrl,
    getConnectHost: () => '127.0.0.1',
    getTunnelTargetHost: () => '127.0.0.1',
    getPort: () => publicPort,
    getAuthToken: () => authToken,
    isServerOnline: () => Boolean(currentMcp),
    healthCheckIntervalMs: tunnelCli.tunnelHealthIntervalMs,
    onLog: logLine,
    onStateChange: (ts) => {
      state.tunnelStatus = ts.status;
      state.tunnelAlive = ts.alive;
      if (ts.url) state.publicUrl = ts.url;
      if ((ts.status === 'down' || ts.status === 'reconnecting') && !state.tunnelDownReason && ts.lastError) {
        state.tunnelDownReason = ts.lastError;
      }
      render();
    },
    onTunnelDown: ({ previousUrl, reason }) => {
      state.confirmingTunnelReset = false;
      state.tunnelDownReason = reason || 'Tunnel disconnected';
      state.tunnelRecoveryNotice = null;
      logLine(`${C.redBold}TUNNEL DOWN:${C.reset} ${state.tunnelDownReason}${previousUrl ? ` (${previousUrl})` : ''}`);
    },
    onTunnelReady: ({ url, isManual, isRecovery }) => {
      state.tunnelDownReason = '';
      state.publicUrl = url;
      latestMcpUrl = `${url}/mcp?token=${authToken}`;
      const copied = copyToClipboard(latestMcpUrl);

      if (isRecovery && !isEstablishingTunnel) {
        state.tunnelRecoveryNotice = {
          fullUrl: latestMcpUrl,
          copied,
          isNamedTunnel: useNamedTunnel
        };
      }

      if (!useTui) {
        process.stdout.write('\n' + '─'.repeat(72) + '\n');
        process.stdout.write(`ONLINE  Paste this URL into Gemini -> Customize -> Connectors:\n`);
        process.stdout.write(`  ${latestMcpUrl}\n`);
        process.stdout.write(`Local:     http://127.0.0.1:${publicPort}/mcp (upstream Playwright :${currentMcp ? currentMcp.port : '?'})\n`);
        process.stdout.write(`Clipboard: ${copied ? 'Copied automatically!' : 'Press [C] to copy'}\n`);
        process.stdout.write('─'.repeat(72) + '\n\n');
        return;
      }

      if (isManual) {
        setFlash(
          copied
            ? `${C.voltBold}● [RECONNECTED]${C.reset} ${C.white}${useNamedTunnel ? 'Fixed MCP URL reconnected and copied!' : 'New quick tunnel URL copied!'}${C.reset}`
            : `${C.voltBold}● [RECONNECTED]${C.reset} ${C.white}URL ready — press [C] to copy.${C.reset}`,
          8000
        );
      } else {
        setFlash(
          copied
            ? `${C.voltBold}● [COPIED]${C.reset} ${C.white}${useNamedTunnel ? 'Fixed authenticated MCP URL' : 'Authenticated MCP URL'} copied to clipboard!${C.reset}`
            : `${C.redBold}● [NO CLIPBOARD]${C.reset} ${C.white}Press [C] or copy: ${latestMcpUrl}${C.reset}`,
          10000
        );
      }
    }
  });

  if (useTui) {
    isEstablishingTunnel = true;
    tunnelManager.start();
    await tui.playTunnelAnimation({
      port: publicPort,
      useNamedTunnel,
      getTunnelUrl: () => (state.tunnelStatus === 'online' ? state.publicUrl : ''),
      minDurationMs: 1400,
      maxDurationMs: 18000
    });
    isEstablishingTunnel = false;
    tui.setRedraw(render);
    render();
    refreshTimer = setInterval(render, 1000);
    if (typeof refreshTimer.unref === 'function') refreshTimer.unref();
  } else {
    tunnelManager.start();
  }

  if (process.stdin.isTTY) {
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('keypress', (_str, key) => {
      if (!key) return;
      if (key.ctrl && key.name === 'c') {
        void shutdown(0);
        return;
      }
      const ch = String(key.name || '').toLowerCase();

      if (state.confirmingExit) {
        if (ch === 'y' || ch === 'return') void shutdown(0);
        else if (ch === 'n' || ch === 'escape') {
          state.confirmingExit = false;
          render();
        }
        return;
      }

      if (state.confirmingTunnelReset) {
        if (ch === 'y' || ch === 'return') {
          state.confirmingTunnelReset = false;
          setFlash(`${C.cyanBold}● [TUNNEL]${C.reset} ${C.white}Provisioning new quick tunnel...${C.reset}`, 6000);
          tunnelManager.regenerate({ reason: 'manual' }).catch(err => logLine(`Regenerate failed: ${err.message}`));
        } else if (ch === 'n' || ch === 'escape') {
          state.confirmingTunnelReset = false;
          render();
        }
        return;
      }

      if (ch === 'escape') {
        if (state.view !== 'dashboard') {
          state.view = 'dashboard';
          render();
        } else if (state.tunnelRecoveryNotice) {
          state.tunnelRecoveryNotice = null;
          render();
        }
        return;
      }

      if (state.view === 'logs') {
        if (ch === 'up') {
          state.followLogs = false;
          state.logScrollOffset = Math.max(0, state.logScrollOffset - 1);
          render();
          return;
        }
        if (ch === 'down') {
          state.followLogs = false;
          state.logScrollOffset = Math.min(Math.max(0, state.logs.length - 1), state.logScrollOffset + 1);
          render();
          return;
        }
        if (ch === 'pageup') {
          state.followLogs = false;
          state.logScrollOffset = Math.max(0, state.logScrollOffset - 10);
          render();
          return;
        }
        if (ch === 'pagedown') {
          state.followLogs = false;
          state.logScrollOffset = Math.min(Math.max(0, state.logs.length - 1), state.logScrollOffset + 10);
          render();
          return;
        }
        if (ch === 'end') {
          state.followLogs = true;
          render();
          return;
        }
      }

      if (ch === 'q') {
        if (useTui) {
          state.confirmingExit = true;
          state.view = 'dashboard';
          render();
        } else {
          void shutdown(0);
        }
      } else if (ch === 'c') {
        if (latestMcpUrl && copyToClipboard(latestMcpUrl)) {
          setFlash(`${C.voltBold}● [COPIED]${C.reset} ${C.white}Authenticated MCP URL copied to clipboard.${C.reset}`, 4000);
        } else {
          setFlash(`${C.redBold}● [WAIT]${C.reset} ${C.white}MCP URL is not ready yet.${C.reset}`, 3000);
        }
      } else if (ch === 't') {
        if (copyToClipboard(authToken)) {
          setFlash(`${C.voltBold}● [COPIED]${C.reset} ${C.white}Bearer auth token copied to clipboard.${C.reset}`, 4000);
        }
      } else if (ch === 'r') {
        if (useNamedTunnel || state.tunnelStatus !== 'online') {
          setFlash(`${C.cyanBold}● [TUNNEL]${C.reset} ${C.white}${useNamedTunnel ? 'Reconnecting named tunnel...' : 'Provisioning new quick tunnel...'}${C.reset}`, 6000);
          tunnelManager.regenerate({ reason: 'manual' }).catch(err => logLine(`Reconnect failed: ${err.message}`));
        } else {
          state.confirmingTunnelReset = true;
          state.view = 'dashboard';
          render();
        }
      } else if (ch === 'l') {
        if (useTui) {
          if (state.view === 'logs') {
            state.view = 'dashboard';
          } else {
            state.view = 'logs';
            state.followLogs = true;
          }
          render();
        }
      } else if (ch === 'h') {
        if (useTui) {
          state.view = state.view === 'help' ? 'dashboard' : 'help';
          render();
        }
      }
    });
  }
}

main().catch((err) => {
  process.stderr.write(`Fatal: ${err.message}\n`);
  process.exit(1);
});
