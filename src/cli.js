'use strict';

const DEFAULT_PORT = 3100;
const FALLBACK_PORT_COUNT = 20;

function parsePortValue(raw, sourceLabel = '--port') {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`Invalid port for ${sourceLabel}: "${raw ?? ''}". Expected an integer between 1 and 65535.`);
  }
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port for ${sourceLabel}: "${raw ?? ''}". Expected an integer between 1 and 65535.`);
  }
  return port;
}

function readFlagValue(argv, index, flag) {
  if (index + 1 >= argv.length) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return argv[index + 1];
}

function parseCliArgs(argv = [], env = process.env) {
  let cliPortRaw = null;
  let cliPortSource = '--port';
  let showHelp = false;
  let isolated = false;
  let headless = false;
  let extension = false;
  let noTui = false;
  let noLaunch = false;
  let profileDir = '';
  let profileDirName = '';
  let browser = '';
  let executablePath = '';
  let cdpEndpoint = '';
  let caps = '';
  let viewportSize = '';
  const positionalArgs = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i]);

    if (arg === '--help' || arg === '-h') {
      showHelp = true;
    } else if (arg === '--isolated') {
      isolated = true;
    } else if (arg === '--headless') {
      headless = true;
    } else if (arg === '--extension') {
      extension = true;
    } else if (arg === '--no-tui') {
      noTui = true;
    } else if (arg === '--no-launch') {
      noLaunch = true;
    } else if (arg === '--port' || arg === '-p') {
      cliPortRaw = readFlagValue(argv, i++, arg);
      cliPortSource = arg;
    } else if (arg.startsWith('--port=') || arg.startsWith('-p=')) {
      const eqIdx = arg.indexOf('=');
      cliPortSource = arg.slice(0, eqIdx);
      cliPortRaw = arg.slice(eqIdx + 1);
      if (!cliPortRaw) throw new Error(`Missing value for ${cliPortSource}.`);
    } else if (/^-p\d+$/.test(arg)) {
      cliPortSource = '-p';
      cliPortRaw = arg.slice(2);
    } else if (arg === '--profile') {
      profileDir = readFlagValue(argv, i++, arg);
    } else if (arg.startsWith('--profile=')) {
      profileDir = arg.slice('--profile='.length);
    } else if (arg === '--profile-dir-name') {
      profileDirName = readFlagValue(argv, i++, arg);
    } else if (arg.startsWith('--profile-dir-name=')) {
      profileDirName = arg.slice('--profile-dir-name='.length);
    } else if (arg === '--browser') {
      browser = readFlagValue(argv, i++, arg);
    } else if (arg.startsWith('--browser=')) {
      browser = arg.slice('--browser='.length);
    } else if (arg === '--executable-path') {
      executablePath = readFlagValue(argv, i++, arg);
    } else if (arg.startsWith('--executable-path=')) {
      executablePath = arg.slice('--executable-path='.length);
    } else if (arg === '--cdp-endpoint') {
      cdpEndpoint = readFlagValue(argv, i++, arg);
    } else if (arg.startsWith('--cdp-endpoint=')) {
      cdpEndpoint = arg.slice('--cdp-endpoint='.length);
    } else if (arg === '--caps') {
      caps = readFlagValue(argv, i++, arg);
    } else if (arg.startsWith('--caps=')) {
      caps = arg.slice('--caps='.length);
    } else if (arg === '--viewport-size') {
      viewportSize = readFlagValue(argv, i++, arg);
    } else if (arg.startsWith('--viewport-size=')) {
      viewportSize = arg.slice('--viewport-size='.length);
    } else if (arg === '--tunnel-health-interval') {
      readFlagValue(argv, i++, arg);
    } else if (arg === '--no-tunnel-health-check' || arg.startsWith('--tunnel-health-interval=')) {
      // Parsed by tunnel-manager.js
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionalArgs.push(arg);
    }
  }

  let port = DEFAULT_PORT;
  let explicitPort = false;
  if (!showHelp) {
    if (cliPortRaw !== null) {
      port = parsePortValue(cliPortRaw, cliPortSource);
      explicitPort = true;
    } else if (env && env.BROWSER_BRIDGE_PORT !== undefined && String(env.BROWSER_BRIDGE_PORT).trim() !== '') {
      port = parsePortValue(env.BROWSER_BRIDGE_PORT, 'BROWSER_BRIDGE_PORT');
      explicitPort = true;
    }
  }

  if (extension && cdpEndpoint) {
    throw new Error('Cannot combine --extension and --cdp-endpoint.');
  }
  if (extension && isolated) {
    throw new Error('Cannot combine --extension and --isolated.');
  }
  if (profileDirName && !extension) {
    throw new Error('--profile-dir-name requires --extension.');
  }

  const subcommand = positionalArgs[0] ? positionalArgs[0].toLowerCase() : '';
  const loginUrl = subcommand === 'login' ? (positionalArgs[1] || '') : '';
  if (subcommand && !['setup', 'rotate-token', 'status', 'login'].includes(subcommand)) {
    throw new Error(`Unknown subcommand: ${positionalArgs[0]}`);
  }

  return {
    port,
    explicitPort,
    showHelp,
    isolated,
    headless,
    extension,
    noTui,
    noLaunch,
    profileDir,
    profileDirName,
    browser,
    executablePath,
    cdpEndpoint,
    caps,
    viewportSize,
    subcommand,
    loginUrl
  };
}

function formatCliHelp(version = '') {
  const header = version ? `Browser Bridge v${version}` : 'Browser Bridge';
  return [
    `${header} — Secure Local-to-Web Browser Control MCP (Playwright + Cloudflare Tunnel)`,
    '',
    'Usage:',
    '  browser-bridge [options]',
    '  browser-bridge login [url]',
    '  browser-bridge setup',
    '  browser-bridge status',
    '  browser-bridge rotate-token',
    '',
    'Options:',
    '  -p, --port <port>                 Local auth-proxy MCP port (default: 3100; auto-fallback 3101-3120 unless explicit)',
    '      --isolated                    Use an ephemeral in-memory browser profile (no saved cookies/state)',
    '      --profile <dir>               Custom Playwright user-data-dir (default: ~/.browser-bridge/brave-profile for Brave)',
    '      --extension                   Connect to your running Chrome/Edge via the Playwright Extension',
    '      --profile-dir-name <name>     Chrome/Edge profile dir name for --extension (e.g. "Profile 1")',
    '      --headless                    Run the browser without a visible window',
    '      --browser <name>              Browser engine/channel (brave, chromium, chrome, msedge, firefox, webkit)',
    '      --executable-path <path>      Custom Chromium/Brave browser binary path',
    '      --cdp-endpoint <url>          Attach to an existing browser CDP endpoint (e.g. http://127.0.0.1:9222)',
    '      --caps <list>                 Extra Playwright MCP capabilities (vision,pdf,devtools)',
    '      --viewport-size <WxH>         Initial viewport size (e.g. 1280x720)',
    '      --tunnel-health-interval <s>  Quick-tunnel probe interval in seconds (default: 30; 0 disables)',
    '      --no-tunnel-health-check      Disable periodic quick-tunnel health probing',
    '      --no-launch                   Do not auto-open the browser window on startup (lazy launch on first tool call)',
    '      --no-tui                      Disable the full-screen terminal UI and print plain logs',
    '  -h, --help                        Show this help message and exit',
    '',
    'Environment:',
    '  BROWSER_BRIDGE_PORT                     Default local MCP port (overridden by --port / -p)',
    '  BROWSER_BRIDGE_TOKEN                    Custom Bearer authentication token',
    '  BROWSER_BRIDGE_TUNNEL_HEALTH_INTERVAL_MS Quick-tunnel health probe interval in ms',
    ''
  ].join('\n');
}

module.exports = {
  DEFAULT_PORT,
  FALLBACK_PORT_COUNT,
  parsePortValue,
  parseCliArgs,
  formatCliHelp
};
