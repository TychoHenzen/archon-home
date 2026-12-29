import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../scripts/testing.mjs";
import { checkRequest, invocation } from "./launch.mjs";
import { effectiveMemoryLimitMb } from "./command-guard.mjs";

test("the command memory ceiling leaves the dispatch reserve available", () => {
  assert.equal(effectiveMemoryLimitMb({ headroom: 4096 }), 3072);
  assert.equal(effectiveMemoryLimitMb({ requestedMb: 512, headroom: 128 }), 512);
  assert.equal(effectiveMemoryLimitMb({ headroom: null }), null);
});

test("the app-server uses the install profile and disables built-in tools at startup", (t) => {
  const home = scratch(t);
  const config = { home, binary: process.execPath };
  const catalog = join(home, "catalog.json");
  const model = { slug: "restricted-model", shell_type: "unified_exec", experimental_supported_tools: [] };
  writeFileSync(catalog, JSON.stringify({ models: [model] }));
  const request = ["app-server", "-c", "features.shell_tool=true"];
  const launch = invocation(config, request, { Codex_Home: "repo-profile", CODEX_HOME: "other-profile" });
  assert.deepEqual(launch.env, { CODEX_HOME: realpathSync(home) });
  assert.deepEqual(launch.args.slice(0, request.length), request);
  assert.ok(launch.args.lastIndexOf("features.shell_tool=false") > launch.args.indexOf("features.shell_tool=true"));
  assert.throws(() => invocation(config, ["exec"]), /only serves Archon/);
  writeFileSync(catalog, JSON.stringify({ models: [{ ...model, apply_patch_tool_type: "freeform" }] }));
  assert.throws(() => invocation(config, request), /Invalid Archon Codex catalog/);
});

test("threads never fall back to a model outside the restricted catalog", () => {
  const target = { models: ["restricted-model"], catalog: "restricted.json" };
  assert.equal(checkRequest({ method: "thread/start" }, target).params.model, "restricted-model");
  assert.throws(() => checkRequest({ method: "thread/resume", params: { model: "unlisted-model" } }, target), /not in Archon/);
  assert.throws(() => checkRequest({ method: "turn/start", params: { model: "unlisted-model" } }, target), /not in Archon/);
});

test("Windows Codex runs resolve Archon to the executable, not the Bash shim", { skip: process.platform !== "win32" }, (t) => {
  const home = scratch(t);
  const bin = join(home, "bin");
  const shim = join(bin, "archon-shim", "version");
  const other = join(home, "other");
  mkdirSync(shim, { recursive: true });
  writeFileSync(join(bin, "archon.exe"), "");
  writeFileSync(join(shim, "archon"), "#!/bin/sh\n");
  writeFileSync(join(home, "catalog.json"), JSON.stringify({
    models: [{ slug: "known", shell_type: "unified_exec", experimental_supported_tools: [] }],
  }));
  const env = { Path: `"${shim}";${other};${bin.toUpperCase()}` };
  const launch = invocation({ home, binary: process.execPath }, ["app-server"], env, bin);
  assert.equal(launch.env.Path, `${bin};${other}`);
  assert.equal(env.Path, `"${shim}";${other};${bin.toUpperCase()}`);
});

test("the native shell grant applies only to the thread that declares it", () => {
  const target = { models: ["restricted-model"], catalog: "catalog.json", launcher: process.execPath };
  const grant = { "archon-native-shell": { command: "archon-native-shell" }, reader: { command: "reader" } };
  const request = (method, config) => checkRequest({ method, params: { config } }, target).params.config;
  const granted = request("thread/start", { mcp_servers: { ...grant } });
  assert.equal(granted.model_catalog_json, "catalog.json");
  assert.equal(granted.features.unified_exec, false);
  assert.equal(granted.features.shell_tool, false);
  assert.deepEqual(granted.mcp_servers, {
    "archon-command-guard": { command: process.execPath, args: ["--command-guard"] },
    reader: { command: "reader" },
  });
  const restricted = request("thread/resume", {
    "features.shell_tool": true,
    features: { shell_tool: true },
    model_catalog_json: "other.json",
  });
  assert.equal(restricted.model_catalog_json, "catalog.json");
  assert.equal(Object.hasOwn(restricted, "features.shell_tool"), false);
  assert.equal(restricted.features.shell_tool, false);
  assert.equal(restricted.features.unified_exec, false);
  assert.throws(() => request("thread/fork", { mcp_servers: { "archon-native-shell": { command: "another-command" } } }), /Invalid Archon node tool declaration/);
  const restrictedGrant = { "archon-restricted": { command: "archon-restricted" } };
  assert.equal(request("thread/start", { mcp_servers: { ...restrictedGrant } }).features.shell_tool, false);
  assert.throws(() => request("thread/start", { mcp_servers: { ...grant, ...restrictedGrant } }), /cannot request both/);
});

test("the bundled workflow default does not grant shell to explicitly restricted nodes", () => {
  const target = { models: ["known"], catalog: "models.json", launcher: process.execPath, defaultShell: true, openai: true };
  const request = (config) => checkRequest({ method: "thread/start", params: { config } }, target).params.config;
  assert.equal(request({ model_provider: "other" }).model_provider, "openai");
  assert.equal(request({}).features.shell_tool, false);
  assert.deepEqual(request({}).mcp_servers["archon-command-guard"], {
    command: process.execPath,
    args: ["--command-guard"],
  });
  assert.equal(request({ mcp_servers: { "archon-restricted": { command: "archon-restricted" } } }).features.shell_tool, false);
  assert.throws(() => request({ mcp_servers: { "archon-restricted": { command: "wrong" } } }), /Invalid Archon node tool declaration/);
});

test("the declared Context Mode server gets the launcher's profile", () => {
  const contextMode = { args: ["/shared/context-mode-launch.mjs", "codex"], env: { CODEX_HOME: "from-project" } };
  checkRequest({
    method: "thread/start",
    params: { config: { mcp_servers: { "context-mode": contextMode } } },
  }, { models: ["restricted-model"], catalog: "catalog.json", env: { CODEX_HOME: "archon-profile" } });
  assert.deepEqual(contextMode.env, { CODEX_HOME: "archon-profile" });
});

test("edit, research and capture grants are independent and never leak into a restricted resume", () => {
  const target = { models: ["luna"], catalog: "base", editCatalog: "edit", researchCatalog: "research", launcher: process.execPath };
  const thread = (args) => checkRequest({ method: "thread/start", params: { config: {
    mcp_servers: { "archon-native-shell": { command: "archon-native-shell", args } },
  } } }, target).params.config;
  const edit = thread(["edit"]);
  assert.equal(edit.model_catalog_json, "edit");
  assert.equal(edit.features.view_image, true);
  assert.equal(edit.web_search, "disabled");
  assert.equal(thread(["research"]).web_search, "live");
  assert.equal(thread(["research"]).model_catalog_json, "research");
  assert.equal(thread(["research"]).features.multi_agent_v2, true);
  assert.equal(edit.features.multi_agent_v2, false);
  assert.equal(thread(["capture"]).features.view_image, true);
  assert.equal(thread(["capture"]).model_catalog_json, "base");
  assert.throws(() => thread(["admin"]), /Unknown Archon/);
  edit.mcp_servers = { "archon-restricted": { command: "archon-restricted" } };
  checkRequest({ method: "thread/resume", params: { config: edit } }, target);
  assert.equal(edit.model_catalog_json, "base");
  assert.equal(edit.features.view_image, false);
  assert.equal(edit.features.shell_tool, false);
});
