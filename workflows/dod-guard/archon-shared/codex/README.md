# Archon Codex launcher

This launcher disables Codex's built-in tools by default. A step that
previously allowed Bash can opt into Codex's native shell by declaring
`mcp/native-shell-codex.json` (or `native-shell-context-codex.json` when it
also uses Context Mode). The launcher handles the declaration before starting
the thread. It does not sandbox shell commands.

The native shell marker takes one optional profile argument. `edit` uses
the sidecar's absolute `editCatalog` path and enables image inspection.
Generate that catalog from the base catalog by setting each model's
`apply_patch_tool_type` to `freeform`. `capture` adds image inspection
alone. `research` requests live search and can enable independent investigators.
For the latter, set the absolute `researchCatalog` sidecar path to a copy
of the base catalog with `multi_agent_version` set to `v2` on each model.
Profiles use declared MCP servers such as Context Mode. Desktop plugins
and their hooks aren't loaded into unattended workflows. Other shell nodes retain the base
catalog and offline tools. Keep restricted nodes on the base catalog.

Restricted nodes declare the `archon-restricted` marker, alone or with a
scoped file server. That declaration requires this launcher so these nodes
cannot silently acquire stock Codex's built-in tools.
Set `defaultShell: true` only if unmarked workflows should retain ordinary
native shell access (for example Archon's bundled coding workflows).

Build the executable from the Archon home checkout:

```powershell
bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig workflows/dod-guard/archon-shared/codex/launch.mjs --outfile bin/archon-codex.exe
```

Place `archon-codex.exe.json` beside the executable. Its `binary` and `home`
fields are absolute paths to the real Codex CLI and its authenticated profile.
Set `catalog` to an absolute path outside the profile if sharing an existing
Codex login; otherwise the launcher reads `catalog.json` in the profile.
Each base catalog model must use `shell_type: "unified_exec"`, omit patch, tool and
multi-agent modes, and have an empty `experimental_supported_tools` list.
Set `openai: true` to select native OpenAI rather than a configured custom
provider. `contextModeRoot` can name a separate directory of installed
Context Mode versions, without changing the authenticated profile.
Keep the executable, sidecar, and catalog outside project checkouts. Point
`assistants.codex.codexBinaryPath` at the launcher only after verifying the
workflows' declared tools with that profile.
On Windows, keep the launcher beside `archon.exe` so Codex shells resolve
`archon` to the executable instead of Archon's extensionless Bash shim.
