'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_HOME_DIR = path.join(os.homedir(), '.browser-bridge');

function normalizePublicUrl(value) {
  let url = String(value || '').trim().replace(/\/+$/, '');
  if (!url) return '';
  url = url.replace(/\/mcp$/i, '');
  return url;
}

function isValidPublicUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function getPaths(homeDir = DEFAULT_HOME_DIR) {
  return {
    homeDir,
    configPath: path.join(homeDir, 'config.json'),
    profileDir: path.join(homeDir, 'profile'),
    braveProfileDir: path.join(homeDir, 'brave-profile'),
    outputDir: path.join(homeDir, 'output'),
    logsDir: path.join(homeDir, 'logs'),
    binDir: path.join(homeDir, 'bin')
  };
}

function getBraveCandidates(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || '';
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    return [
      path.join(programFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.join(programFilesX86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      localAppData ? path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') : ''
    ].filter(Boolean);
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      path.join(os.homedir(), 'Applications', 'Brave Browser.app', 'Contents', 'MacOS', 'Brave Browser')
    ];
  }
  return [
    '/usr/bin/brave-browser',
    '/usr/bin/brave',
    '/snap/bin/brave',
    '/usr/local/bin/brave-browser'
  ];
}

function detectBraveExecutable({ platform = process.platform, env = process.env, exists = fs.existsSync } = {}) {
  for (const candidate of getBraveCandidates(platform, env)) {
    if (exists(candidate)) return candidate;
  }
  return '';
}

function readConfig(configPath = getPaths().configPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return {
      tunnelToken: typeof parsed.tunnelToken === 'string' ? parsed.tunnelToken.trim() : '',
      publicUrl: normalizePublicUrl(parsed.publicUrl),
      authToken: typeof parsed.authToken === 'string' && /^[a-f0-9]{32,}$/i.test(parsed.authToken)
        ? parsed.authToken
        : '',
      browser: typeof parsed.browser === 'string' ? parsed.browser.trim() : '',
      executablePath: typeof parsed.executablePath === 'string' ? parsed.executablePath.trim() : '',
      profileDir: typeof parsed.profileDir === 'string' ? parsed.profileDir.trim() : ''
    };
  } catch {
    return {
      tunnelToken: '',
      publicUrl: '',
      authToken: '',
      browser: '',
      executablePath: '',
      profileDir: ''
    };
  }
}

function writeConfig(partial, configPath = getPaths().configPath) {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const existing = readConfig(configPath);
  const merged = { ...existing, ...partial };
  const payload = {
    tunnelToken: String(merged.tunnelToken || '').trim(),
    publicUrl: normalizePublicUrl(merged.publicUrl),
    authToken: String(merged.authToken || '')
  };
  if (merged.browser) payload.browser = String(merged.browser).trim();
  if (merged.executablePath) payload.executablePath = String(merged.executablePath).trim();
  if (merged.profileDir) payload.profileDir = String(merged.profileDir).trim();
  fs.writeFileSync(configPath, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    // Windows ignores POSIX mode bits.
  }
}

function generateAuthToken() {
  return crypto.randomBytes(24).toString('hex');
}

function loadOrCreateAuthToken({ env = process.env, configPath = getPaths().configPath } = {}) {
  const envToken = env && typeof env.BROWSER_BRIDGE_TOKEN === 'string'
    ? env.BROWSER_BRIDGE_TOKEN.trim()
    : '';
  if (envToken) {
    return { token: envToken, source: 'env' };
  }
  const existing = readConfig(configPath);
  if (existing.authToken) {
    return { token: existing.authToken, source: 'config' };
  }
  const token = generateAuthToken();
  writeConfig({ authToken: token }, configPath);
  return { token, source: 'generated' };
}

function rotateAuthToken(configPath = getPaths().configPath) {
  const token = generateAuthToken();
  writeConfig({ authToken: token }, configPath);
  return token;
}

module.exports = {
  DEFAULT_HOME_DIR,
  normalizePublicUrl,
  isValidPublicUrl,
  getPaths,
  getBraveCandidates,
  detectBraveExecutable,
  readConfig,
  writeConfig,
  generateAuthToken,
  loadOrCreateAuthToken,
  rotateAuthToken
};
