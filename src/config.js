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
    logsDir: path.join(homeDir, 'logs'),
    binDir: path.join(homeDir, 'bin')
  };
}

function readConfig(configPath = getPaths().configPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return {
      tunnelToken: typeof parsed.tunnelToken === 'string' ? parsed.tunnelToken.trim() : '',
      publicUrl: normalizePublicUrl(parsed.publicUrl),
      authToken: typeof parsed.authToken === 'string' && /^[a-f0-9]{32,}$/i.test(parsed.authToken)
        ? parsed.authToken
        : ''
    };
  } catch {
    return { tunnelToken: '', publicUrl: '', authToken: '' };
  }
}

function writeConfig(partial, configPath = getPaths().configPath) {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const existing = readConfig(configPath);
  const merged = { ...existing, ...partial };
  const payload = JSON.stringify({
    tunnelToken: String(merged.tunnelToken || '').trim(),
    publicUrl: normalizePublicUrl(merged.publicUrl),
    authToken: String(merged.authToken || '')
  }, null, 2) + '\n';
  fs.writeFileSync(configPath, payload, { mode: 0o600 });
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
  readConfig,
  writeConfig,
  generateAuthToken,
  loadOrCreateAuthToken,
  rotateAuthToken
};
