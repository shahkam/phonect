# Phonect MCP server

Phonect ships a local [Model Context Protocol](https://modelcontextprotocol.io)
server so AI assistants (Claude, Cursor, VS Code, …) can control your
Android phone through Phonect. It runs **locally over stdio — no external
server, no account, no network listener**. The AI client starts it as a
subprocess; it talks to the phone through Phonect's bundled adb and the
Phonect engine.

## Install

```bash
npm install -g --allow-scripts=phonect,electron phonect
phonect-mcp   # normally started by your AI client, not by hand
```

On the phone: enable **Developer options → USB debugging** and plug it in
(or connect over Wi-Fi). Check with `adb devices` / the `devices` tool.

## Configure your AI client

### Claude Desktop / Claude Code

```json
{
  "mcpServers": {
    "phonect": { "command": "phonect-mcp" }
  }
}
```

Claude Code CLI: `claude mcp add phonect -- phonect-mcp`

### Cursor

`.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "phonect": { "command": "phonect-mcp" }
  }
}
```

### VS Code

`.vscode/mcp.json`:

```json
{
  "servers": {
    "phonect": { "type": "stdio", "command": "phonect-mcp" }
  }
}
```

If `phonect-mcp` is not on PATH, use `npx`:
`"command": "npx", "args": ["-y", "phonect", "phonect-mcp"]` — or point
`command` at the installed `bin/phonect-mcp.js` with `node`.

## Tools

| Tool | What it does |
|---|---|
| `devices`, `device_info`, `battery` | Connected devices; model/Android/display/battery/storage |
| `screenshot` | PNG screenshot returned as an image (optional save path) |
| `tap`, `swipe`, `long_press`, `key` | Touch and key input |
| `text` | Type text incl. Persian/Arabic/CJK/emoji via the Phonect engine |
| `clipboard_get`, `clipboard_set` | Phone clipboard via engine session |
| `app_list` | Installed packages (filter / third-party only) |
| `app_install`, `app_uninstall` | Install APK from local path / uninstall |
| `app_launch`, `app_stop`, `app_clear` | Launch, force-stop, clear data |
| `app_analyze` | Version, SDK levels, requested/granted permissions, components, installer, install times, APK path |
| `apk_analyze` | Analyze a local APK with `aapt2`/`aapt` if installed |
| `file_push`, `file_pull` | Transfer files |
| `shell` | Guarded adb shell (see Security) |
| `logcat` | Recent logcat lines, optional filter |
| `rotate`, `power`, `volume`, `brightness` | Display/power/audio controls |
| `wifi`, `airplane`, `bluetooth` | Radio toggles (airplane needs Android 13+) |
| `record_start`, `record_stop` | Screen recording (MP4 pulled to your computer) |
| `mirror_start`, `mirror_stop`, `mirror_status` | Phonect engine mirror session |
| `ui_dump`, `current_app` | UI hierarchy XML; foreground app/activity |

Every tool accepts an optional `serial` when several devices are connected.

Example prompts: “take a screenshot and tell me what's on screen”,
“install ./app.apk and launch it”, “analyze com.example.app permissions”,
“type سلام into the focused field”, “show the last 200 logcat lines with
FATAL”.

## Security

- The MCP server gives the AI client **full control of the connected
  phone**: it can tap, type, install/uninstall apps, read the clipboard
  and logcat, and transfer files. Only connect AI clients you trust, and
  disconnect the phone / stop the client when done.
- `shell` is guarded: destructive commands (wipe, `rm -rf /`, reboot…)
  are always blocked; mutating commands need `confirm: true`, unless you
  set `PHONECT_MCP_ALLOW_SHELL=1` in the server env.
- `PHONECT_ADB=/path/to/adb` overrides adb resolution (bundled adb is
  used by default, system adb as fallback).
- Nothing is sent to any Phonect server — there is none. Whatever the AI
  client does with tool results (screenshots, clipboard, logs) is governed
  by that client's privacy policy.
