# Browser Bridge

Secure local-to-web **Browser Control MCP** harness with an LN4 Volt terminal UI — runs `@playwright/mcp` locally, wraps it in a Bearer / `?token=` auth proxy on `127.0.0.1:3100`, and exposes it over a **named or ephemeral Cloudflare HTTPS tunnel** so **Gemini Web** and other remote MCP clients can control a browser cleanly.

## Quickstart

```bash
browser-bridge
```

1. Bridge copies the authenticated `https://<host>/mcp?token=...` URL to your clipboard automatically.
2. Open **Gemini → Customize → Connectors** (`https://gemini.google.com/customize/connectors`) and add a custom MCP connector with that URL.
3. Under **App actions**, set each action to **Always allow** (with a named tunnel URL, these settings persist across restarts).

## Browser Modes

```bash
# Persistent isolated profile (default: ~/.browser-bridge/profile, or ~/.browser-bridge/brave-profile for Brave)
browser-bridge

# Dedicated Brave profile (keeps logins separate and never blocks your personal Brave windows)
browser-bridge --browser brave

# Open your dedicated profile directly to sign into sites once and save cookies
browser-bridge login https://example.com

# Ephemeral in-memory browser profile (nothing persisted on disk)
browser-bridge --isolated

# Attach to your live Chrome/Edge browser via the Playwright Extension (keeps logins/cookies/tabs)
browser-bridge --extension
browser-bridge --extension --profile-dir-name "Profile 1"

# Attach to an existing Chrome/Brave instance launched with --remote-debugging-port=9222
browser-bridge --cdp-endpoint http://127.0.0.1:9222
```

To make Brave (or a custom Chromium binary) your permanent default, set `browser`, `executablePath`, and `profileDir` in `~/.browser-bridge/config.json`:

```json
{
  "browser": "brave",
  "executablePath": "/path/to/brave",
  "profileDir": "/path/to/.browser-bridge/brave-profile"
}
```

By default, Browser Bridge warms up and opens the dedicated browser window immediately on startup so Gemini's first tool call does not hit a cold-start timeout. Pass `--no-launch` to keep lazy launch behavior. Playwright snapshot/log files are stored under `~/.browser-bridge/output` so they never clutter your working directory.

## Terminal UI Shortcuts

| Key | Action |
| :--- | :--- |
| `[C]` | Copy authenticated MCP URL (`/mcp?token=...`) |
| `[T]` | Copy raw Bearer auth token |
| `[R]` | Reconnect named tunnel / regenerate quick tunnel (prompts when quick tunnel is online) |
| `[L]` | Open full-screen scrollable live logs (`↑/↓`, `PgUp/PgDn`, `End` to follow) |
| `[H]` | Open help screen |
| `[Q]` | Confirm and shut down MCP server, proxy, and tunnel cleanly |

Pass `--no-tui` (or pipe stdout) for plain-text log output.

## Commands & Options

| Command / Flag | Description |
| :--- | :--- |
| `browser-bridge login [url]` | Open your dedicated configured profile directly to sign into sites and save cookies |
| `browser-bridge setup` | Interactive setup for a fixed Cloudflare named tunnel (`~/.browser-bridge/config.json`; token input is hidden) |
| `browser-bridge status` | Show browser, profile, tunnel mode, tunnel ID, public URL, masked auth token, and port status |
| `browser-bridge rotate-token` | Generate a new auth token (preserves named tunnel and browser config) |
| `-p, --port <port>` | Local auth-proxy port (default `3100`; auto-fallback `3101-3120` unless explicit or using a named tunnel) |
| `--isolated` | Ephemeral in-memory browser profile |
| `--profile <dir>` | Custom user data dir (default `~/.browser-bridge/profile`, or `~/.browser-bridge/brave-profile` for Brave) |
| `--extension` | Connect to your running Chrome/Edge via the Playwright Extension |
| `--profile-dir-name <name>` | Chrome/Edge profile dir name for `--extension` (e.g. `"Profile 1"`) |
| `--headless` | Run browser headless (ignored with `--extension`) |
| `--browser <name>` | `brave`, `chromium`, `chrome`, `msedge`, `firefox`, or `webkit` |
| `--executable-path <path>` | Custom Chromium/Brave executable path |
| `--cdp-endpoint <url>` | Attach to a running browser CDP endpoint (e.g. `http://127.0.0.1:9222`) |
| `--caps <list>` | Extra Playwright capabilities (`vision,pdf,devtools`) |
| `--viewport-size <WxH>` | Initial viewport size (e.g. `1280x720`) |
| `--tunnel-health-interval <s>` | Quick-tunnel probe interval in seconds (default `30`; `0` disables) |
| `--no-tunnel-health-check` | Disable periodic quick-tunnel health probing |
| `--no-launch` | Do not auto-open the browser window on startup |
| `--no-tui` | Disable the full-screen terminal UI |

## Fixed Named Tunnel (With or Without a Custom Domain)

- **With a custom domain:** Add a Public Hostname in Cloudflare Zero Trust pointing to `http://127.0.0.1:3100`, then run `browser-bridge setup`.
- **Without a custom domain:** Create a Cloudflare named tunnel, bind a **Workers VPC connectivity service** targeting `127.0.0.1:3100`, proxy requests from a Worker on `*.workers.dev` (forwarding `X-Forwarded-Host` and `X-Forwarded-Proto: https`), and run `browser-bridge setup` with the tunnel token and `https://<worker>.<subdomain>.workers.dev`.

## Local Chrome MCP Alternatives

| Tool | Reuses Your Live Chrome Logins? | Remote HTTPS Tunnel Built In? | Best For |
| :--- | :---: | :---: | :--- |
| **Browser Bridge (`@playwright/mcp`)** | Yes (`--extension` or `--cdp-endpoint`) | Yes (Named & Quick Cloudflare) | Remote web AI clients (Gemini Web, Claude Web) + deterministic accessibility-tree automation |
| **`chrome-devtools-mcp`** (Google) | With `--browserUrl` / CDP | No (local stdio/HTTP) | DevTools debugging, network traces, console logs, Lighthouse, performance profiles |
| **`@browsermcp/mcp`** | Yes (Chrome extension) | No (local MCP bridge) | Quick local IDE/desktop automation inside your signed-in daily Chrome |
| **`hangwin/mcp-chrome`** | Yes (Chrome extension) | No (local MCP server) | Local open-source extension with bookmarks, history, DOM, and network tools |

## Requirements

- Node.js `>=18`
- `@playwright/mcp` installed globally (`npm install -g @playwright/mcp`) or resolvable from Node
- `cloudflared` on `PATH` (or auto-downloaded into `~/.browser-bridge/bin` on first run)

## Tests

```bash
npm test
```

## Acknowledgements

- `src/cloudflared.js`, `src/tunnel-manager.js`, and the LN4 Volt TUI aesthetic are adapted from [Bridge](https://github.com/Manimaran-tech/bridge) (MIT License, Copyright © 2026 Manimaran).
- Browser automation is powered by [`@playwright/mcp`](https://github.com/microsoft/playwright-mcp).

## License

MIT
