'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');

function sha256(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function constantTimeEquals(a, b) {
  if (!a || !b) return false;
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function extractToken(req, parsedUrl) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match && match[1]) {
      return { token: match[1].trim(), viaQuery: false };
    }
  }
  const bridgeHeader = req.headers['x-bridge-token'] || req.headers['x-api-key'];
  if (typeof bridgeHeader === 'string' && bridgeHeader.trim()) {
    return { token: bridgeHeader.trim(), viaQuery: false };
  }
  const qToken =
    parsedUrl.searchParams.get('token') ||
    parsedUrl.searchParams.get('apiKey') ||
    parsedUrl.searchParams.get('auth') ||
    '';
  if (qToken) {
    return { token: qToken.trim(), viaQuery: true };
  }
  return { token: '', viaQuery: false };
}

function buildUpstreamPath(parsedUrl) {
  const clean = new URL(parsedUrl.toString());
  clean.searchParams.delete('token');
  clean.searchParams.delete('apiKey');
  clean.searchParams.delete('auth');
  const query = clean.searchParams.toString();
  return query ? `${clean.pathname}?${query}` : clean.pathname;
}

function isPortListening(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(true));
    server.listen(port, host, () => {
      server.close(() => resolve(false));
    });
  });
}

async function chooseAvailablePort({ startPort = 3100, fallbackCount = 20, explicit = false, host = '127.0.0.1' } = {}) {
  if (explicit) {
    const busy = await isPortListening(startPort, host);
    if (busy) {
      throw new Error(`Port ${startPort} is already in use on ${host}.`);
    }
    return startPort;
  }

  for (let offset = 0; offset <= fallbackCount; offset++) {
    const candidate = startPort + offset;
    if (candidate > 65535) break;
    const busy = await isPortListening(candidate, host);
    if (!busy) return candidate;
  }

  throw new Error(`No free port found in range ${startPort}-${Math.min(65535, startPort + fallbackCount)}.`);
}

function rewriteSseEndpointData(line, { proto, host, token }) {
  if (!token || !line.startsWith('data:')) return line;
  const rawUri = line.slice('data:'.length).trim();
  if (!rawUri.startsWith('/')) return line;
  const sep = rawUri.includes('?') ? '&' : '?';
  return `data: ${proto}://${host}${rawUri}${sep}token=${encodeURIComponent(token)}`;
}

function createAuthProxy({
  getUpstreamPort,
  authToken,
  onRequestLog = () => {},
  onRequestEvent = () => {},
  isUpstreamReady = () => true
}) {
  const startedAt = Date.now();
  const activeSockets = new Set();

  const recordRequest = (method, pathname, statusCode, durationMs, { isProbe = false, error = '' } = {}) => {
    onRequestEvent({ method, pathname, statusCode, durationMs, isProbe, error, ts: Date.now() });
    if (isProbe && statusCode === 200) return;
    const suffix = error ? ` (${error})` : ` (${durationMs}ms)`;
    onRequestLog(`${method} ${pathname} -> ${statusCode}${suffix}`);
  };

  const server = http.createServer((req, res) => {
    const reqStart = Date.now();
    const rawHost = req.headers.host || '127.0.0.1';
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', `http://${rawHost}`);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Bad Request' }));
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, Last-Event-ID, X-Bridge-Token, X-Api-Key, X-Bridge-Health-Probe',
        'Access-Control-Expose-Headers': 'Mcp-Session-Id'
      });
      res.end();
      return;
    }

    const isProbe = parsedUrl.pathname === '/api/status' && req.headers['x-bridge-health-probe'] === '1';
    const { token: suppliedToken, viaQuery } = extractToken(req, parsedUrl);
    if (authToken && !constantTimeEquals(suppliedToken, authToken)) {
      recordRequest(req.method, parsedUrl.pathname, 401, Date.now() - reqStart, { isProbe });
      res.writeHead(401, {
        'Content-Type': 'application/json',
        'WWW-Authenticate': 'Bearer realm="Browser Bridge MCP"'
      });
      res.end(JSON.stringify({
        error: 'Unauthorized: Valid authentication token required via Authorization: Bearer <token> or ?token=<token>.',
        status: 401
      }));
      return;
    }

    if (req.method === 'GET' && parsedUrl.pathname === '/api/status') {
      const upstreamPort = getUpstreamPort();
      const upstreamReady = Boolean(upstreamPort) && Boolean(isUpstreamReady());
      recordRequest(req.method, parsedUrl.pathname, 200, Date.now() - reqStart, { isProbe });
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store'
      });
      res.end(JSON.stringify({
        ok: true,
        status: upstreamReady ? 'online' : 'starting',
        service: 'browser-bridge',
        upstreamPort,
        upstreamReady,
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000)
      }));
      return;
    }

    const upstreamPort = getUpstreamPort();
    if (!upstreamPort) {
      recordRequest(req.method, parsedUrl.pathname, 503, Date.now() - reqStart, { isProbe });
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Playwright MCP server is starting or unavailable.', status: 503 }));
      return;
    }

    const upstreamPath = buildUpstreamPath(parsedUrl);
    const upstreamHeaders = { ...req.headers };
    upstreamHeaders.host = `localhost:${upstreamPort}`;
    delete upstreamHeaders.authorization;
    delete upstreamHeaders['x-bridge-token'];
    delete upstreamHeaders['x-api-key'];
    delete upstreamHeaders.connection;

    const upstreamReq = http.request({
      hostname: '127.0.0.1',
      port: upstreamPort,
      method: req.method,
      path: upstreamPath,
      headers: upstreamHeaders
    }, (upstreamRes) => {
      const contentType = String(upstreamRes.headers['content-type'] || '').toLowerCase();
      const isEventStream = contentType.includes('text/event-stream');
      const responseHeaders = { ...upstreamRes.headers };
      responseHeaders['access-control-allow-origin'] = '*';
      responseHeaders['access-control-expose-headers'] = 'Mcp-Session-Id';

      if (isEventStream) {
        responseHeaders['x-accel-buffering'] = 'no';
        responseHeaders['cache-control'] = 'no-cache, no-transform';
        if (req.socket) {
          req.socket.setKeepAlive(true, 10000);
          req.socket.setNoDelay(true);
        }
        req.setTimeout(0);
        res.setTimeout(0);
      }

      res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
      recordRequest(req.method, parsedUrl.pathname, upstreamRes.statusCode || 502, Date.now() - reqStart, { isProbe });

      if (isEventStream && req.method === 'GET' && parsedUrl.pathname.startsWith('/sse') && viaQuery && authToken) {
        const proto = String(req.headers['x-forwarded-proto'] || 'http');
        const publicHost = String(req.headers['x-forwarded-host'] || rawHost);
        let sseBuffer = '';
        upstreamRes.on('data', (chunk) => {
          sseBuffer += chunk.toString('utf8');
          const lines = sseBuffer.split('\n');
          sseBuffer = lines.pop() || '';
          const rewritten = lines
            .map(line => rewriteSseEndpointData(line, { proto, host: publicHost, token: authToken }))
            .join('\n');
          if (rewritten) {
            res.write(rewritten + '\n');
          }
        });
        upstreamRes.on('end', () => {
          if (sseBuffer) {
            res.write(rewriteSseEndpointData(sseBuffer, { proto, host: publicHost, token: authToken }));
          }
          res.end();
        });
        return;
      }

      upstreamRes.pipe(res);
    });

    upstreamReq.on('error', (err) => {
      recordRequest(req.method, parsedUrl.pathname, 502, Date.now() - reqStart, { isProbe, error: err.message });
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Upstream Playwright MCP error: ${err.message}`, status: 502 }));
      } else {
        res.end();
      }
    });

    res.on('close', () => {
      if (!res.writableFinished && !upstreamReq.destroyed) {
        upstreamReq.destroy();
      }
    });

    req.on('aborted', () => {
      if (!upstreamReq.destroyed) {
        upstreamReq.destroy();
      }
    });

    req.pipe(upstreamReq);
  });

  server.on('connection', (socket) => {
    activeSockets.add(socket);
    socket.on('close', () => activeSockets.delete(socket));
  });

  return {
    server,
    listen: (port, host = '127.0.0.1') => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        resolve(server.address());
      });
    }),
    close: () => new Promise((resolve) => {
      for (const socket of activeSockets) {
        try { socket.destroy(); } catch {}
      }
      server.close(() => resolve());
    })
  };
}

module.exports = {
  extractToken,
  buildUpstreamPath,
  chooseAvailablePort,
  rewriteSseEndpointData,
  createAuthProxy
};
