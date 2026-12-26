'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const {
  buildUpstreamPath,
  rewriteSseEndpointData,
  createAuthProxy
} = require('../src/auth-proxy');
const { startPlaywrightMcp } = require('../src/playwright-runner');

function httpRequest(urlStr, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: `${url.pathname}${url.search}`,
      method,
      headers
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function parseSseOrJsonPayload(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed);
  const dataLines = trimmed
    .split(/\r?\n/)
    .filter(l => l.startsWith('data:'))
    .map(l => l.slice(5).trim())
    .filter(Boolean);
  assert.ok(dataLines.length > 0, `Expected SSE data line in: ${raw}`);
  return JSON.parse(dataLines[dataLines.length - 1]);
}

test('buildUpstreamPath strips auth query params and keeps sessionId', () => {
  const u = new URL('http://127.0.0.1:3100/sse?sessionId=abc-123&token=secret&apiKey=k&auth=a');
  assert.equal(buildUpstreamPath(u), '/sse?sessionId=abc-123');
});

test('rewriteSseEndpointData injects token for relative /sse endpoints', () => {
  const rewritten = rewriteSseEndpointData('data: /sse?sessionId=xyz', {
    proto: 'https',
    host: 'demo.trycloudflare.com',
    token: 'tok123'
  });
  assert.equal(rewritten, 'data: https://demo.trycloudflare.com/sse?sessionId=xyz&token=tok123');
});

test('auth proxy enforces Bearer and ?token= auth and serves /api/status', async () => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ url: req.url, host: req.headers.host, auth: req.headers.authorization || null }));
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  const upstreamPort = upstream.address().port;

  const proxy = createAuthProxy({
    getUpstreamPort: () => upstreamPort,
    authToken: 'secret-token-1234567890abcdef'
  });
  const addr = await proxy.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const unauth = await httpRequest(`${base}/api/status`);
    assert.equal(unauth.statusCode, 401);
    assert.match(unauth.headers['www-authenticate'], /Bearer/);

    const wrong = await httpRequest(`${base}/mcp?token=wrong`);
    assert.equal(wrong.statusCode, 401);

    const statusRes = await httpRequest(`${base}/api/status`, {
      headers: { Authorization: 'Bearer secret-token-1234567890abcdef' }
    });
    assert.equal(statusRes.statusCode, 200);
    const statusJson = JSON.parse(statusRes.body);
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.status, 'online');
    assert.equal(statusJson.service, 'browser-bridge');
    assert.equal(statusJson.upstreamPort, upstreamPort);

    const apiKeyRes = await httpRequest(`${base}/api/status`, {
      headers: { 'X-Api-Key': 'secret-token-1234567890abcdef' }
    });
    assert.equal(apiKeyRes.statusCode, 200);

    const forwarded = await httpRequest(`${base}/mcp?token=secret-token-1234567890abcdef&foo=bar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    assert.equal(forwarded.statusCode, 200);
    const fwdJson = JSON.parse(forwarded.body);
    assert.equal(fwdJson.url, '/mcp?foo=bar');
    assert.equal(fwdJson.host, `localhost:${upstreamPort}`);
    assert.equal(fwdJson.auth, null);
  } finally {
    await proxy.close();
    await new Promise(r => upstream.close(r));
  }
});

test('end-to-end: real Playwright MCP behind auth proxy completes initialize and tools/list', async () => {
  const token = 'test-e2e-token-0123456789abcdef0123456789abcdef';
  const mcp = await startPlaywrightMcp({ isolated: true, headless: true });
  const proxy = createAuthProxy({
    getUpstreamPort: () => mcp.port,
    authToken: token
  });
  const addr = await proxy.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const blocked = await httpRequest(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    });
    assert.equal(blocked.statusCode, 401);

    const initRes = await httpRequest(`${base}/mcp?token=${token}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'browser-bridge-test', version: '1.0.0' }
        }
      })
    });
    assert.equal(initRes.statusCode, 200);
    const sessionId = initRes.headers['mcp-session-id'];
    assert.ok(sessionId, 'Expected mcp-session-id header from Playwright MCP');
    const initPayload = parseSseOrJsonPayload(initRes.body);
    assert.equal(initPayload.id, 1);
    assert.ok(initPayload.result && initPayload.result.serverInfo);

    const notifRes = await httpRequest(`${base}/mcp?token=${token}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Session-Id': sessionId
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
    });
    assert.ok(notifRes.statusCode === 200 || notifRes.statusCode === 202);

    const toolsRes = await httpRequest(`${base}/mcp?token=${token}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Session-Id': sessionId
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
    });
    assert.equal(toolsRes.statusCode, 200);
    const toolsPayload = parseSseOrJsonPayload(toolsRes.body);
    const toolNames = (toolsPayload.result?.tools || []).map(t => t.name);
    assert.ok(toolNames.includes('browser_navigate'), `Expected browser_navigate in ${toolNames.join(', ')}`);
    assert.ok(toolNames.includes('browser_snapshot'), `Expected browser_snapshot in ${toolNames.join(', ')}`);
    assert.ok(toolNames.includes('browser_click'), `Expected browser_click in ${toolNames.join(', ')}`);
  } finally {
    await proxy.close();
    await mcp.stop();
  }
});
