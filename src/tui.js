'use strict';

// LN4 Volt Palette (#D2FF00 + Charcoal Grays + Cyan accent), matching Bridge.
const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  volt: '\x1b[38;2;210;255;0m',
  voltBold: '\x1b[1;38;2;210;255;0m',
  bgVolt: '\x1b[48;2;210;255;0m\x1b[38;2;0;0;0m',
  steel: '\x1b[38;2;65;68;82m',
  slate: '\x1b[38;2;142;146;164m',
  white: '\x1b[38;2;240;242;248m',
  whiteBold: '\x1b[1;38;2;255;255;255m',
  darkDivider: '\x1b[38;2;44;47;58m',
  cyan: '\x1b[38;2;80;200;255m',
  cyanBold: '\x1b[1;38;2;80;200;255m',
  red: '\x1b[38;2;239;68;68m',
  redBold: '\x1b[1;38;2;239;68;68m'
};

const getCols = () => Math.max(24, process.stdout.columns || 100);
const getRows = () => Math.max(10, (process.stdout.rows || 30) - 1);
const getFrameWidth = (cols = getCols()) => Math.max(22, cols - 2);
const isCompact = (cols = getCols(), rows = getRows()) => cols < 86 || rows < 22;

function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

function redactSecrets(text) {
  return String(text || '').replace(/([?&](token|apiKey|auth)=)[^&\s]+/gi, '$1[REDACTED]');
}

function maskToken(token) {
  const value = String(token || '');
  if (!value) return '(none)';
  if (value.length <= 10) return '****';
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

function charWidth(cp) {
  if (cp === 0 || cp === 0x200B || cp === 0xFEFF) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  ) {
    return 0;
  }
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x231a && cp <= 0x231b) ||
    (cp >= 0x23e9 && cp <= 0x23ec) ||
    (cp >= 0x26aa && cp <= 0x26ab) ||
    (cp >= 0x2705 && cp <= 0x2705) ||
    (cp >= 0x274c && cp <= 0x274e) ||
    (cp >= 0x2757 && cp <= 0x2757) ||
    (cp >= 0x2b1b && cp <= 0x2b1c) ||
    (cp >= 0x2b50 && cp <= 0x2b50) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0x1f000 && cp <= 0x1faff)
  ) {
    return 2;
  }
  return 1;
}

function visibleWidth(s) {
  const plain = stripAnsi(s);
  let w = 0;
  for (let i = 0; i < plain.length;) {
    const cp = plain.codePointAt(i);
    w += charWidth(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  return w;
}

function fitLine(line, width) {
  line = String(line);
  if (visibleWidth(line) <= width) return line;
  let out = '';
  let count = 0;
  const re = /\x1b\[[0-9;?]*[A-Za-z]/y;
  for (let i = 0; i < line.length;) {
    re.lastIndex = i;
    const m = re.exec(line);
    if (m) {
      out += m[0];
      i += m[0].length;
      continue;
    }
    const cp = line.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const w = charWidth(cp);
    if (count + w > width - 1) {
      out += '…';
      break;
    }
    out += ch;
    count += w;
    i += ch.length;
  }
  return out + C.reset;
}

function middleEllipsis(text, max) {
  text = String(text || '');
  if (max <= 1) return text.slice(0, Math.max(0, max));
  if (text.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.45);
  return text.slice(0, head) + '…' + text.slice(text.length - (keep - head));
}

function spreadLine(left, right, width) {
  const gap = width - visibleWidth(left) - visibleWidth(right);
  if (gap >= 2) return left + ' '.repeat(gap) + right;
  return left;
}

function flowItems(items, width, indent = '  ', sep = '   ') {
  const lines = [];
  let current = indent;
  for (const item of items) {
    const candidate = current.trim() ? current + sep + item : current + item;
    if (visibleWidth(candidate) > width && current.trim()) {
      lines.push(current);
      current = indent + item;
    } else {
      current = candidate;
    }
  }
  if (current.trim()) lines.push(current);
  return lines;
}

function wrapPlain(text, width, maxLines = 4) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const safeW = Math.max(8, width);
  const words = clean.split(' ');
  const lines = [];
  let cur = '';
  for (const word of words) {
    if (!cur) {
      if (word.length <= safeW) {
        cur = word;
      } else {
        for (let i = 0; i < word.length && lines.length < maxLines; i += safeW) {
          lines.push(word.slice(i, i + safeW));
        }
        cur = '';
      }
      continue;
    }
    if (cur.length + 1 + word.length <= safeW) {
      cur += ' ' + word;
    } else {
      lines.push(cur);
      if (lines.length >= maxLines) return lines;
      cur = word.length <= safeW ? word : word.slice(0, safeW - 1) + '…';
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

const centerPad = (text, width) => ' '.repeat(Math.max(0, Math.floor((width - visibleWidth(text)) / 2)));

function formatUptime(startedAt) {
  const sec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

// Compact browser window + wordmark art.
const BROWSER_ICON_LINES = [
  `${C.voltBold}╭──────────────╮${C.reset}`,
  `${C.voltBold}│${C.redBold}●${C.voltBold} ${C.cyanBold}●${C.voltBold} ${C.voltBold}●  ${C.steel}───────${C.voltBold}│${C.reset}`,
  `${C.voltBold}├──────────────┤${C.reset}`,
  `${C.voltBold}│${C.cyanBold}  ◢◣  ${C.whiteBold}MCP${C.voltBold}     │${C.reset}`,
  `${C.voltBold}│${C.cyanBold} ◢██◣ ${C.slate}BRIDGE${C.voltBold}  │${C.reset}`,
  `${C.voltBold}╰──────────────╯${C.reset}`
];

const WORDMARK_LINES = [
  `${C.voltBold}██████╗ ██████╗  ██████╗ ██╗    ██╗███████╗███████╗██████╗ ${C.reset}`,
  `${C.voltBold}██╔══██╗██╔══██╗██╔═══██╗██║    ██║██╔════╝██╔════╝██╔══██╗${C.reset}`,
  `${C.voltBold}██████╔╝██████╔╝██║   ██║██║ █╗ ██║███████╗█████╗  ██████╔╝${C.reset}`,
  `${C.voltBold}██╔══██╗██╔══██╗██║   ██║██║███╗██║╚════██║██╔══╝  ██╔══██╗${C.reset}`,
  `${C.voltBold}██████╔╝██║  ██║╚██████╔╝╚███╔███╔╝███████║███████╗██║  ██║${C.reset}`,
  `${C.voltBold}╚═════╝ ╚═╝  ╚═╝ ╚═════╝  ╚══╝╚══╝ ╚══════╝╚══════╝╚═╝  ╚═╝${C.reset}`
];

const COMPACT_WORDMARK = `${C.voltBold}B R O W S E R   B R I D G E${C.reset}`;

function renderHeaderLines(out, { version, badgeText, barWidth, rows }) {
  const thickBar = '━'.repeat(barWidth);
  const thinBar = '─'.repeat(barWidth);

  if (isCompact(barWidth + 2, rows)) {
    out.push(`${C.voltBold}${thickBar}${C.reset}`);
    const left = `  ${COMPACT_WORDMARK}${badgeText ? '  ' + badgeText : ''}`;
    out.push(spreadLine(left, `${C.steel}v${version}  ${C.reset}`, barWidth));
    out.push(`${C.darkDivider}${thinBar}${C.reset}`);
    return;
  }

  out.push(`${C.voltBold}${thickBar}${C.reset}`);
  const rightMeta = `${badgeText ? badgeText + '  ' : ''}${C.steel}v${version}  ${C.reset}`;
  const topLine = spreadLine(`  ${C.voltBold}BROWSER BRIDGE // PLAYWRIGHT MCP + CLOUDFLARE${C.reset}`, rightMeta, barWidth);
  out.push(topLine);
  out.push(`${C.darkDivider}${thinBar}${C.reset}`);
  for (let i = 0; i < WORDMARK_LINES.length; i++) {
    out.push(`  ${BROWSER_ICON_LINES[i]}   ${WORDMARK_LINES[i]}`);
  }
  out.push(`${C.darkDivider}${thinBar}${C.reset}`);
}

function getStatusBadge(state) {
  if (state.mcpStatus === 'failed') return `${C.redBold}● STATUS: MCP DOWN${C.reset}`;
  if (state.mcpStatus === 'restarting') return `${C.redBold}● STATUS: RESTARTING${C.reset}`;
  if (state.mcpStatus !== 'online') return `${C.slate}● STATUS: STARTING${C.reset}`;
  if (state.tunnelStatus === 'down') return `${C.redBold}● STATUS: TUNNEL DOWN${C.reset}`;
  if (state.tunnelStatus === 'reconnecting') return `${C.cyanBold}● STATUS: RECONNECTING${C.reset}`;
  if (!state.publicUrl || !state.tunnelAlive || state.tunnelStatus !== 'online') {
    return `${C.slate}● STATUS: CONNECTING${C.reset}`;
  }
  return `${C.voltBold}● STATUS: ONLINE${C.reset}`;
}

function renderDashboardFrame(state, cols = getCols(), rows = getRows()) {
  const barWidth = getFrameWidth(cols);
  const thickBar = '━'.repeat(barWidth);
  const thinBar = '─'.repeat(barWidth);
  const wide = barWidth >= 72;
  const divider = `${C.darkDivider}${thinBar}${C.reset}`;

  const label = (text) => wide
    ? `  ${C.bgVolt} ${text.padEnd(7)} ${C.reset}  `
    : `  ${C.voltBold}${text.slice(0, 7).padEnd(7)}${C.reset} `;
  const labelWidth = visibleWidth(label('BROWSER'));
  const valueWidth = Math.max(8, barWidth - labelWidth);

  const badge = getStatusBadge(state);
  const header = [];
  renderHeaderLines(header, { version: state.version, badgeText: badge, barWidth, rows });

  // Critical prompts / alerts right below header.
  const critical = [];
  if (state.confirmingExit) {
    critical.push(`  ${C.redBold}● STOP BROWSER BRIDGE?${C.reset} ${C.white}${wide ? 'Closes Playwright MCP, auth proxy, and Cloudflare tunnel.' : 'Stops server + tunnel.'}${C.reset}`);
    critical.push(`    ${C.redBold}[Y]${C.reset} ${C.white}Yes, stop${C.reset}    ${C.voltBold}[N]${C.reset} ${C.white}No, keep running${C.reset}`);
    critical.push(divider);
  } else if (state.confirmingTunnelReset) {
    critical.push(`  ${C.redBold}● RENEW QUICK TUNNEL?${C.reset} ${C.white}${wide ? 'Creates a new trycloudflare.com URL. Gemini must re-paste it.' : 'Replaces URL.'}${C.reset}`);
    critical.push(`    ${C.redBold}[Y]${C.reset} ${C.white}Yes, new link${C.reset}    ${C.voltBold}[N]${C.reset} ${C.white}Cancel${C.reset}`);
    critical.push(divider);
  } else if (state.tunnelStatus === 'down' || state.tunnelStatus === 'reconnecting') {
    const reasonHint = state.tunnelDownReason ? ` (${state.tunnelDownReason})` : '';
    critical.push(`  ${C.redBold}● TUNNEL ${state.tunnelStatus === 'down' ? 'DOWN' : 'RECONNECTING'}${C.reset} ${C.white}${wide ? `Public endpoint unavailable${reasonHint}. Recovering...` : 'Reconnecting...'}${C.reset}`);
    critical.push(`    ${C.voltBold}[R]${C.reset} ${C.white}${state.useNamedTunnel ? 'Reconnect now' : 'New link now'}${C.reset}    ${C.slate}(or wait for auto-recovery)${C.reset}`);
    critical.push(divider);
  } else if (state.tunnelRecoveryNotice) {
    const n = state.tunnelRecoveryNotice;
    if (n.isNamedTunnel) {
      critical.push(`  ${C.voltBold}● TUNNEL RECONNECTED${C.reset} ${C.white}${wide ? 'Fixed MCP URL is back online' + (n.copied ? ' and copied to clipboard.' : ' (press [C] to copy).') : 'Fixed URL online.'}${C.reset}`);
    } else {
      critical.push(`  ${C.voltBold}● NEW TUNNEL PROVISIONED${C.reset} ${C.white}${wide ? 'Paste the new URL into Gemini.' : 'New URL ready.'}${C.reset}`);
      if (n.copied) {
        critical.push(`    ${C.cyanBold}Auto-copied:${C.reset} ${C.white}${middleEllipsis(n.fullUrl, Math.max(12, barWidth - 18))}${C.reset}`);
      } else {
        critical.push(`    ${C.redBold}Copy URL manually:${C.reset} ${C.cyanBold}${n.fullUrl}${C.reset}`);
      }
    }
    critical.push(`    ${C.voltBold}[C]${C.reset} ${C.white}Copy URL${C.reset}    ${C.slate}[Esc] Dismiss${C.reset}`);
    critical.push(divider);
  }

  // Priority-ranked info rows.
  const info = [];
  info.push({ p: 1, line: `${label('BROWSER')}${C.whiteBold}${middleEllipsis(state.browserModeDesc, valueWidth)}${C.reset}` });

  const tunnelLabel = state.useNamedTunnel
    ? `${C.voltBold}NAMED${C.reset} ${C.slate}${wide ? '(Cloudflare tunnel • fixed URL • [R] reconnect)' : '(fixed URL)'}${C.reset}`
    : `${C.cyanBold}QUICK${C.reset} ${C.slate}${wide ? '(ephemeral trycloudflare.com • run `browser-bridge setup` for fixed)' : '(ephemeral)'}${C.reset}`;
  info.push({ p: 1, line: `${label('TUNNEL')}${tunnelLabel}` });

  if (state.publicUrl) {
    const shown = `${state.publicUrl}/mcp?token=${maskToken(state.authToken)}`;
    const suffix = (state.tunnelStatus === 'down' || state.tunnelStatus === 'reconnecting')
      ? ` ${C.redBold}(unreachable)${C.reset}`
      : '';
    const maxW = Math.max(8, valueWidth - (suffix ? 14 : 0));
    info.push({ p: 1, line: `${label('MCP URL')}${C.cyanBold}${middleEllipsis(shown, maxW)}${C.reset}${suffix}` });
  } else {
    info.push({ p: 1, line: `${label('MCP URL')}${C.slate}Establishing Cloudflare HTTPS tunnel...${C.reset}` });
  }

  const serverText = state.mcpStatus === 'online'
    ? `${C.voltBold}RUNNING${C.reset} ${C.slate}127.0.0.1:${state.proxyPort} → playwright :${state.upstreamPort} • up ${formatUptime(state.startedAt)}${C.reset}`
    : state.mcpStatus === 'failed'
      ? `${C.redBold}DOWN${C.reset} ${C.slate}(press [L] for logs)${C.reset}`
      : `${C.slate}${state.mcpStatus.toUpperCase()}...${C.reset}`;
  info.push({ p: 2, line: `${label('SERVER')}${serverText}` });

  const stats = state.stats || { total: 0, authErrors: 0, errors: 0, last: '' };
  const lastHint = stats.last ? ` • last: ${middleEllipsis(stats.last, Math.max(12, valueWidth - 36))}` : '';
  info.push({
    p: 2,
    line: `${label('TRAFFIC')}${C.whiteBold}${stats.total}${C.reset} ${C.slate}req${stats.authErrors ? ` • ${C.redBold}${stats.authErrors} 401${C.slate}` : ''}${stats.errors ? ` • ${C.redBold}${stats.errors} err${C.slate}` : ''}${lastHint}${C.reset}`
  });

  info.push({
    p: 3,
    line: `${label('AUTH')}${C.voltBold}BEARER / ?token=${C.reset} ${C.slate}${wide ? '([T] copy • `browser-bridge rotate-token` to replace)' : '([T] copy)'}${C.reset}`
  });

  let flash = [];
  if (state.flash) {
    const clean = stripAnsi(state.flash).trim();
    flash = visibleWidth(state.flash) <= barWidth
      ? [`  ${state.flash.replace(/^\s+/, '')}`]
      : wrapPlain(clean, Math.max(8, barWidth - 2), 3).map(l => `  ${C.white}${l}${C.reset}`);
    flash.push(divider);
  }

  const keyItems = [
    `${C.voltBold}[C]${C.reset} ${C.white}Copy MCP URL${C.reset}`,
    `${C.voltBold}[T]${C.reset} ${C.white}Copy Token${C.reset}`,
    `${C.voltBold}[R]${C.reset} ${C.white}${state.useNamedTunnel ? 'Reconnect' : 'New Link'}${C.reset}`,
    `${C.voltBold}[L]${C.reset} ${C.white}Logs (${state.logs.length})${C.reset}`,
    `${C.voltBold}[H]${C.reset} ${C.white}Help${C.reset}`,
    `${C.voltBold}[Q]${C.reset} ${C.white}Exit${C.reset}`
  ];
  const keys = flowItems(keyItems, barWidth, '  ', barWidth >= 110 ? '   ' : '  ');
  const keyBar = [`${C.voltBold}${thickBar}${C.reset}`];
  const compatRaw = barWidth >= 110
    ? `  ${C.voltBold}GEMINI TIP:${C.reset} ${C.white}Use Customize → Connectors → add MCP URL • set App actions to Always allow${C.reset} ${C.slate}(fixed named URL keeps settings)${C.reset}`
    : `  ${C.voltBold}CONNECT:${C.reset} ${C.white}Gemini • Claude • ChatGPT • any custom MCP client${C.reset}`;
  let footer = [`${C.voltBold}${thickBar}${C.reset}`, fitLine(compatRaw, barWidth)];

  let infoLines = info.slice();
  let infoDivider = [divider];

  const baseUsed = () => header.length + critical.length + infoLines.length + infoDivider.length + flash.length + keys.length + keyBar.length + footer.length;
  if (baseUsed() > rows) footer = [];
  while (baseUsed() > rows && infoLines.length > 1) {
    const worst = infoLines.reduce((acc, it, i) => (it.p >= infoLines[acc].p ? i : acc), 0);
    infoLines.splice(worst, 1);
  }
  if (baseUsed() > rows && flash.length) flash = [];
  if (baseUsed() > rows && header.length > 3) {
    header.splice(
      0,
      header.length,
      `${C.voltBold}${thickBar}${C.reset}`,
      spreadLine(`  ${COMPACT_WORDMARK}  ${badge}`, `${C.steel}v${state.version}  ${C.reset}`, barWidth),
      divider
    );
  }

  // Fill remaining space with recent log tail so the dashboard feels alive.
  const logRoom = Math.max(0, rows - baseUsed() - (state.logs.length > 0 ? 1 : 0));
  const tailLines = [];
  if (logRoom >= 1 && state.logs.length > 0) {
    tailLines.push(`  ${C.slate}RECENT ACTIVITY${C.reset} ${C.steel}([L] full log view)${C.reset}`);
    const recent = state.logs.slice(-logRoom);
    for (const entry of recent) {
      tailLines.push(`  ${fitLine(entry, barWidth - 2)}`);
    }
  }

  const out = [
    ...header,
    ...critical,
    ...infoLines.map(i => i.line),
    ...infoDivider,
    ...tailLines
  ];
  while (out.length < rows - (flash.length + keys.length + keyBar.length + footer.length)) {
    out.push('');
  }
  out.push(...flash, ...keyBar, ...keys, ...footer);
  return out.slice(0, rows);
}

function renderLogsFrame(state, cols = getCols(), rows = getRows()) {
  const barWidth = getFrameWidth(cols);
  const thickBar = '━'.repeat(barWidth);
  const thinBar = '─'.repeat(barWidth);
  const divider = `${C.darkDivider}${thinBar}${C.reset}`;
  const header = [
    `${C.voltBold}${thickBar}${C.reset}`,
    spreadLine(
      `  ${C.voltBold}LIVE LOGS${C.reset}  ${C.slate}${state.logs.length} entries${state.followLogs ? ' • following' : ' • paused'}${C.reset}`,
      `${C.steel}v${state.version}  ${C.reset}`,
      barWidth
    ),
    divider
  ];
  const footer = [
    divider,
    ...flowItems([
      `${C.voltBold}[↑/↓]${C.reset} ${C.white}Scroll${C.reset}`,
      `${C.voltBold}[PgUp/PgDn]${C.reset} ${C.white}Page${C.reset}`,
      `${C.voltBold}[End]${C.reset} ${C.white}Follow${C.reset}`,
      `${C.voltBold}[C]${C.reset} ${C.white}Copy URL${C.reset}`,
      `${C.voltBold}[Esc]/[L]${C.reset} ${C.white}Back${C.reset}`
    ], barWidth, '  ', '   ')
  ];
  const bodyRows = Math.max(1, rows - header.length - footer.length);
  const total = state.logs.length;
  const maxOffset = Math.max(0, total - bodyRows);
  const offset = state.followLogs ? maxOffset : Math.min(maxOffset, Math.max(0, state.logScrollOffset || 0));
  const slice = state.logs.slice(offset, offset + bodyRows);
  const body = slice.length
    ? slice.map(line => `  ${fitLine(line, barWidth - 2)}`)
    : [`  ${C.slate}(no log entries yet)${C.reset}`];
  while (body.length < bodyRows) body.push('');
  return [...header, ...body, ...footer].slice(0, rows);
}

function renderHelpFrame(state, cols = getCols(), rows = getRows()) {
  const barWidth = getFrameWidth(cols);
  const thickBar = '━'.repeat(barWidth);
  const thinBar = '─'.repeat(barWidth);
  const divider = `${C.darkDivider}${thinBar}${C.reset}`;
  const header = [
    `${C.voltBold}${thickBar}${C.reset}`,
    spreadLine(`  ${C.voltBold}BROWSER BRIDGE — HELP${C.reset}`, `${C.steel}v${state.version}  ${C.reset}`, barWidth),
    divider
  ];
  const footer = [
    divider,
    `  ${C.voltBold}[Esc]/[H]${C.reset} ${C.white}Back to dashboard${C.reset}    ${C.voltBold}[C]${C.reset} ${C.white}Copy MCP URL${C.reset}    ${C.voltBold}[Q]${C.reset} ${C.white}Exit${C.reset}`
  ];
  const lines = [
    `  ${C.voltBold}KEYBOARD SHORTCUTS${C.reset}`,
    `  ${C.cyanBold}[C]${C.reset} Copy authenticated MCP URL (/mcp?token=...)`,
    `  ${C.cyanBold}[T]${C.reset} Copy raw Bearer auth token`,
    `  ${C.cyanBold}[R]${C.reset} ${state.useNamedTunnel ? 'Reconnect named Cloudflare tunnel' : 'Regenerate ephemeral quick tunnel'}`,
    `  ${C.cyanBold}[L]${C.reset} Toggle full-screen scrollable live logs`,
    `  ${C.cyanBold}[H]${C.reset} Toggle this help screen`,
    `  ${C.cyanBold}[Q]${C.reset} Stop MCP server, proxy, and tunnel cleanly`,
    '',
    `  ${C.voltBold}LOCAL BROWSER MODES${C.reset}`,
    `  ${C.white}browser-bridge${C.reset}                 ${C.slate}Dedicated profile (${state.profileDir})${C.reset}`,
    `  ${C.white}browser-bridge login [url]${C.reset}     ${C.slate}Open that profile directly to sign in and save cookies${C.reset}`,
    `  ${C.white}browser-bridge --browser brave${C.reset} ${C.slate}Use isolated Brave profile (never blocks personal Brave)${C.reset}`,
    `  ${C.white}browser-bridge --extension${C.reset}     ${C.slate}Attach to your live Chrome/Edge via Playwright Extension${C.reset}`,
    `  ${C.white}browser-bridge --cdp-endpoint${C.reset}  ${C.slate}Attach to Chrome/Brave on --remote-debugging-port=9222${C.reset}`,
    `  ${C.white}browser-bridge --isolated${C.reset}      ${C.slate}Ephemeral in-memory browser session${C.reset}`,
    '',
    `  ${C.voltBold}TUNNEL & GEMINI SETUP${C.reset}`,
    `  ${C.slate}Config: ${state.configPath}${C.reset}`,
    `  ${C.slate}Logs:   ${state.logPath}${C.reset}`,
    `  ${C.slate}Gemini: Customize → Connectors → paste MCP URL → App actions → Always allow${C.reset}`,
    `  ${C.slate}Named tunnel: run \`browser-bridge setup\` (or clear to revert to quick tunnel)${C.reset}`
  ];
  const bodyRows = Math.max(1, rows - header.length - footer.length);
  const body = lines.slice(0, bodyRows);
  while (body.length < bodyRows) body.push('');
  return [...header, ...body, ...footer].slice(0, rows);
}

function createTuiController({ version, onResize } = {}) {
  let active = false;
  let lastPaintSize = '';
  let lastSeenSize = '';
  let resizeTimer = null;
  let pollInterval = null;
  let currentRedraw = null;

  const paintFrame = (lines) => {
    if (!active) return;
    const cols = getCols();
    const rows = getRows();
    const width = getFrameWidth(cols);
    const size = `${cols}x${rows}`;
    const wipe = size !== lastPaintSize ? '\x1b[?1049l\x1b[?1049h\x1b[2J\x1b[3J' : '';
    lastPaintSize = size;
    const visible = lines.slice(0, rows).map(l => fitLine(l, width) + C.reset + '\x1b[K');
    process.stdout.write('\x1b[?7l\x1b[?25l' + wipe + '\x1b[H' + visible.join('\n') + '\x1b[J');
  };

  const triggerResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      lastPaintSize = '';
      if (currentRedraw) {
        try { currentRedraw(); } catch {}
      }
      if (onResize) {
        try { onResize(); } catch {}
      }
    }, 60);
  };

  const onStdoutResize = () => triggerResize();

  const enter = () => {
    if (active) return;
    active = true;
    lastPaintSize = '';
    lastSeenSize = `${getCols()}x${getRows()}`;
    process.stdout.write('\x1b[?1049h\x1b[?7l\x1b[?25l\x1b[2J\x1b[H');
    process.stdout.on('resize', onStdoutResize);
    pollInterval = setInterval(() => {
      try {
        if (typeof process.stdout._refreshSize === 'function') process.stdout._refreshSize();
      } catch {}
      const size = `${getCols()}x${getRows()}`;
      if (size !== lastSeenSize) {
        lastSeenSize = size;
        triggerResize();
      }
    }, 300);
    if (typeof pollInterval.unref === 'function') pollInterval.unref();
  };

  const leave = () => {
    if (!active) return;
    active = false;
    currentRedraw = null;
    clearTimeout(resizeTimer);
    clearInterval(pollInterval);
    process.stdout.removeListener('resize', onStdoutResize);
    process.stdout.write('\x1b[?7h\x1b[?1049l\x1b[?25h');
  };

  const setRedraw = (fn) => {
    currentRedraw = fn;
  };

  const playSplash = async (durationMs = 1200) => {
    enter();
    const start = Date.now();
    while (active) {
      const progress = Math.min(1, (Date.now() - start) / durationMs);
      const cols = getCols();
      const rows = getRows();
      const w = getFrameWidth(cols);
      const thickBar = '━'.repeat(w);
      const thinBar = '─'.repeat(w);
      const out = [
        `${C.voltBold}${thickBar}${C.reset}`,
        spreadLine(`  ${C.voltBold}${w >= 60 ? 'BROWSER BRIDGE // PLAYWRIGHT MCP HARNESS' : 'BROWSER BRIDGE'}${C.reset}`, `${C.steel}v${version}  ${C.reset}`, w),
        `${C.darkDivider}${thinBar}${C.reset}`
      ];
      const body = [];
      if (w >= 66 && rows >= 18) {
        for (const line of WORDMARK_LINES) body.push(centerPad(line, w) + line);
        body.push('');
      } else {
        body.push(centerPad(COMPACT_WORDMARK, w) + COMPACT_WORDMARK);
      }
      const leftEp = w >= 60 ? '[LOCAL BROWSER]' : '[BROWSER]';
      const rightEp = w >= 60 ? '[CLOUD AI MODEL]' : '[AI]';
      const track = `${C.steel}${leftEp} ${C.voltBold}─────━───── ${C.cyanBold}${rightEp}${C.reset}`;
      body.push(centerPad(track, w) + track);
      body.push('');
      const barLen = Math.max(10, Math.min(60, w - 12));
      const filled = Math.min(barLen, Math.round(progress * barLen));
      const pct = Math.round(progress * 100);
      const bar = `[${C.voltBold}${'█'.repeat(filled)}${C.steel}${'░'.repeat(barLen - filled)}${C.reset}]  ${C.voltBold}${pct}%${C.reset}`;
      body.push(centerPad(bar, w) + bar);
      const msg = progress >= 1 ? 'READY' : 'STARTING BROWSER BRIDGE...';
      body.push(centerPad(msg, w) + `${C.whiteBold}${msg}${C.reset}`);

      const topPad = Math.max(0, Math.floor((rows - out.length - 1 - body.length) / 2));
      for (let i = 0; i < topPad; i++) out.push('');
      out.push(...body);
      while (out.length < rows - 1) out.push('');
      out.push(`${C.voltBold}${thickBar}${C.reset}`);
      paintFrame(out);

      if (progress >= 1) break;
      await new Promise(r => setTimeout(r, 40));
    }
  };

  const playTunnelAnimation = async ({
    port,
    useNamedTunnel,
    getTunnelUrl,
    minDurationMs = 1600,
    maxDurationMs = 18000
  }) => {
    enter();
    const start = Date.now();
    const spinners = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
    const stages = [
      'Playwright MCP + local auth proxy listening',
      'Connecting to Cloudflare edge...',
      useNamedTunnel ? 'Binding named Cloudflare tunnel...' : 'Allocating trycloudflare.com URL...',
      'Ready for Gemini & MCP clients'
    ];
    let frame = 0;
    const rgb = (r, g, b) => `\x1b[38;2;${r};${g};${b}m`;
    const outTrail = [C.voltBold, rgb(170, 210, 0), rgb(115, 145, 0), rgb(70, 88, 10)];
    const backTrail = [C.cyanBold, rgb(60, 160, 210), rgb(40, 110, 150), rgb(28, 66, 90)];

    const buildLane = (len, lit, step, dir, comets, done) => {
      const cells = [];
      for (let i = 0; i < len; i++) {
        const isLit = done || (dir > 0 ? i < lit : i >= len - lit);
        cells.push(isLit
          ? { ch: '━', col: done ? (dir > 0 ? C.volt : C.cyan) : rgb(45, 60, 70) }
          : { ch: i % 2 ? ' ' : '╌', col: C.darkDivider });
      }
      if (comets) {
        const trail = dir > 0 ? outTrail : backTrail;
        const count = Math.max(1, Math.floor(len / 24));
        const span = len + trail.length;
        for (let k = 0; k < count; k++) {
          const p = (step + Math.floor((k * span) / count)) % span;
          for (let t = 0; t < trail.length; t++) {
            const pos = dir > 0 ? p - t : len - 1 - (p - t);
            if (pos < 0 || pos >= len) continue;
            cells[pos] = { ch: t === 0 ? (dir > 0 ? '▶' : '◀') : '━', col: trail[t] };
          }
        }
      }
      return cells.map(c => c.col + c.ch).join('') + C.reset;
    };

    const draw = (pct, url, done) => {
      const cols = getCols();
      const rows = getRows();
      const w = getFrameWidth(cols);
      const thickBar = '━'.repeat(w);
      const thinBar = '─'.repeat(w);
      const out = [];
      const badge = done
        ? `${C.bgVolt} TUNNEL LIVE ${C.reset}`
        : `${C.bgVolt} CONNECTING ${C.reset}`;
      renderHeaderLines(out, { version, badgeText: badge, barWidth: w, rows });

      if (w >= 54) {
        const boxW = 12;
        const len = Math.max(10, w - 4 - boxW * 2);
        const lit = Math.round((pct / 100) * len);
        const replies = done || pct >= 35;
        const localCol = C.voltBold;
        const cloudCol = done ? C.cyanBold : C.slate;
        const center = (s, bw) => {
          const l = Math.floor((bw - s.length) / 2);
          return ' '.repeat(Math.max(0, l)) + s + ' '.repeat(Math.max(0, bw - s.length - l));
        };
        const edgeLabel = done ? 'SECURE TUNNEL LIVE' : (useNamedTunnel ? 'CLOUDFLARE NAMED TUNNEL' : 'CLOUDFLARE EDGE');
        out.push('');
        out.push(`  ${localCol}╭${'─'.repeat(boxW - 2)}╮${C.reset}${done ? C.voltBold : C.slate}${center(edgeLabel, len)}${C.reset}${cloudCol}╭${'─'.repeat(boxW - 2)}╮${C.reset}`);
        out.push(`  ${localCol}│${C.whiteBold}${center('BROWSER', boxW - 2)}${localCol}├${C.reset}${buildLane(len, lit, frame, 1, !done, done)}${cloudCol}┤${C.whiteBold}${center('CLOUD AI', boxW - 2)}${cloudCol}│${C.reset}`);
        out.push(`  ${localCol}│${C.slate}${center(`:${port}`, boxW - 2)}${localCol}├${C.reset}${buildLane(len, replies ? lit : 0, frame + 6, -1, !done && replies, done)}${cloudCol}┤${C.slate}${center('MCP / SSE', boxW - 2)}${cloudCol}│${C.reset}`);
        out.push(`  ${localCol}╰${'─'.repeat(boxW - 2)}╯${C.reset}${' '.repeat(len)}${cloudCol}╰${'─'.repeat(boxW - 2)}╯${C.reset}`);
        out.push('');
      }

      out.push(`${C.darkDivider}${thinBar}${C.reset}`);
      const spin = spinners[frame % spinners.length];
      out.push(done
        ? `  ${C.voltBold}✓${C.reset} ${C.whiteBold}CLOUDFLARE TUNNEL ONLINE${C.reset}`
        : `  ${C.voltBold}${spin}${C.reset} ${C.whiteBold}${useNamedTunnel ? 'CONNECTING NAMED TUNNEL' : 'CREATING QUICK TUNNEL'}${C.reset}  ${C.voltBold}${String(pct).padStart(3, ' ')}%${C.reset}`
      );
      const barLen = Math.max(10, Math.min(72, w - 6));
      const filled = Math.round((pct / 100) * barLen);
      out.push(`  [${C.voltBold}${'█'.repeat(filled)}${C.steel}${'░'.repeat(barLen - filled)}${C.reset}]`);
      if (url) {
        out.push(`  ${C.voltBold}● PUBLIC URL:${C.reset} ${C.cyanBold}${middleEllipsis(url, Math.max(12, w - 18))}${C.reset}`);
      } else {
        out.push('');
        const current = done ? stages.length : Math.min(stages.length - 1, Math.floor((pct / 100) * stages.length));
        stages.forEach((s, i) => {
          if (i < current) out.push(`  ${C.voltBold}✓${C.reset} ${C.slate}${s}${C.reset}`);
          else if (i === current) out.push(`  ${C.cyanBold}${spin}${C.reset} ${C.whiteBold}${s}${C.reset}`);
          else out.push(`  ${C.steel}○ ${s}${C.reset}`);
        });
      }
      while (out.length < rows - 1) out.push('');
      out.push(`${C.voltBold}${thickBar}${C.reset}`);
      paintFrame(out);
    };

    while (active) {
      const elapsed = Date.now() - start;
      const url = getTunnelUrl();
      if ((url && elapsed >= minDurationMs) || elapsed >= maxDurationMs) break;
      const pct = url ? 98 : Math.round(Math.min(0.92, elapsed / (minDurationMs + 900)) * 100);
      draw(pct, null, false);
      frame++;
      await new Promise(r => setTimeout(r, 60));
    }

    const finalUrl = getTunnelUrl();
    if (finalUrl && active) {
      draw(100, finalUrl, true);
      await new Promise(r => setTimeout(r, 450));
    }
  };

  return {
    enter,
    leave,
    paintFrame,
    setRedraw,
    playSplash,
    playTunnelAnimation,
    isActive: () => active
  };
}

module.exports = {
  C,
  getCols,
  getRows,
  getFrameWidth,
  stripAnsi,
  redactSecrets,
  maskToken,
  visibleWidth,
  fitLine,
  middleEllipsis,
  spreadLine,
  flowItems,
  wrapPlain,
  renderDashboardFrame,
  renderLogsFrame,
  renderHelpFrame,
  createTuiController
};
