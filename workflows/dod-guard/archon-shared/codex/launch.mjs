import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";

const DISABLED_FEATURES = [
  "goals", "multi_agent", "multi_agent_v2", "shell_tool", "unified_exec", "view_image", "image_generation",
  "sleep_tool", "tool_suggest", "apps", "plugins", "browser_use", "computer_use", "hooks",
];
const THREAD_CREATION = new Set(["thread/start", "thread/resume", "thread/fork"]);
const SHELL_GRANT = "archon-native-shell";
const GUARDED_SHELL = "archon-command-guard";
const RESTRICTED_GRANT = "archon-restricted";

function catalogModels(file, patch = null, agents = null) {
  const { models } = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(models) || !models.length || models.some((model) =>
    typeof model.slug !== "string" || !model.slug || model.shell_type !== "unified_exec"
    || model.experimental_supported_tools?.length !== 0
    || (model.apply_patch_tool_type ?? null) !== patch || model.tool_mode != null
    || (model.multi_agent_version ?? null) !== agents
  )) throw new Error("Invalid Archon Codex catalog");
  return models.map((model) => model.slug);
}

export function invocation(
  {
    binary, home, catalog = join(home, "catalog.json"), editCatalog, researchCatalog, contextModeRoot,
    defaultShell = false, openai = false,
  },
  args,
  env = process.env,
  archonBin = dirname(process.execPath),
) {
  if (!isAbsolute(binary) || !isAbsolute(home) || !isAbsolute(catalog)
      || (contextModeRoot !== undefined && !isAbsolute(contextModeRoot))) {
    throw new Error("Codex launcher paths must be absolute");
  }
  if (args[0] !== "app-server" && !(args.length === 1 && args[0] === "--version")) {
    throw new Error("This launcher only serves Archon's Codex app-server");
  }
  const profile = realpathSync(home);
  const childEnv = Object.fromEntries(Object.entries(env).filter(([key]) => key.toUpperCase() !== "CODEX_HOME"));
  childEnv.CODEX_HOME = profile;
  if (process.platform === "win32" && existsSync(join(archonBin, "archon.exe"))) {
    const pathKey = Object.keys(childEnv).find((key) => key.toUpperCase() === "PATH") ?? "Path";
    const shimRoot = join(archonBin, "archon-shim").toLowerCase();
    const entries = childEnv[pathKey]?.split(delimiter) ?? [];
    childEnv[pathKey] = [archonBin, ...entries.filter((entry) => {
      const directory = resolve(entry.replace(/^"(.*)"$/u, "$1")).toLowerCase();
      return directory !== archonBin.toLowerCase() && dirname(directory) !== shimRoot;
    })].join(delimiter);
  }
  const modelCatalog = realpathSync(catalog);
  const models = catalogModels(modelCatalog);
  if (editCatalog && (!isAbsolute(editCatalog) ||
      JSON.stringify(catalogModels(editCatalog, "freeform")) !== JSON.stringify(models))) {
    throw new Error("The edit catalog must contain the same Archon models with native patch support");
  }
  if (researchCatalog && (!isAbsolute(researchCatalog) ||
      JSON.stringify(catalogModels(researchCatalog, null, "v2")) !== JSON.stringify(models))) {
    throw new Error("The research catalog must contain the same Archon models with independent research support");
  }
  const policy = [
    `model_catalog_json=${JSON.stringify(modelCatalog)}`,
    `model=${JSON.stringify(models[0])}`,
    'web_search="disabled"',
    "tools.experimental_request_user_input.enabled=false",
    ...(openai === true ? ['model_provider="openai"'] : []),
    ...DISABLED_FEATURES.map((feature) => `features.${feature}=false`),
  ];
  return {
    binary: realpathSync(binary),
    env: childEnv,
    args: args[0] === "app-server" ? [...args, ...policy.flatMap((setting) => ["-c", setting])] : args,
    models,
    catalog: modelCatalog,
    editCatalog,
    researchCatalog,
    defaultShell: defaultShell === true,
    openai: openai === true,
    contextModeRoot: contextModeRoot === undefined ? undefined : realpathSync(contextModeRoot),
  };
}

export function checkRequest(
  request,
  { models, catalog, editCatalog, researchCatalog, launcher, env, defaultShell, openai, contextModeRoot },
) {
  if (request.method === "review/start") throw new Error("Review RPCs are not supported by this launcher");
  if (THREAD_CREATION.has(request.method)) {
    request.params ??= {};
    request.params.model ??= models[0];
    const config = request.params.config ??= {};
    config.mcp_servers ??= {};
    const servers = config.mcp_servers;
    const shellGrant = Object.hasOwn(servers, SHELL_GRANT);
    const restricted = Object.hasOwn(servers, RESTRICTED_GRANT);
    const profile = servers[SHELL_GRANT]?.args?.[0] ?? "shell";
    if (!["shell", "edit", "research", "capture"].includes(profile)) throw new Error("Unknown Archon tool profile");
    if (profile === "edit" && !editCatalog) throw new Error("Missing Archon edit catalog");
    if (shellGrant && restricted) throw new Error("An Archon node cannot request both shell and restricted tools");
    for (const grant of [restricted && RESTRICTED_GRANT].filter(Boolean)) {
      if (servers[grant]?.command !== grant) throw new Error(`Invalid Archon node tool declaration: ${grant}`);
      config.mcp_servers[grant] = { command: launcher, args: ["--policy-marker"] };
    }
    const shellEnabled = !restricted && (shellGrant || defaultShell === true);
    if (shellEnabled) {
      if (shellGrant && servers[SHELL_GRANT]?.command !== SHELL_GRANT) {
        throw new Error(`Invalid Archon node tool declaration: ${SHELL_GRANT}`);
      }
      delete config.mcp_servers[SHELL_GRANT];
      config.mcp_servers[GUARDED_SHELL] = { command: launcher, args: ["--command-guard"] };
    } else {
      delete config.mcp_servers[GUARDED_SHELL];
    }
    const contextMode = config.mcp_servers?.["context-mode"];
    if (contextMode?.args?.[0]?.endsWith("/context-mode-launch.mjs") && contextMode.args[1] === "codex") {
      contextMode.env ??= {};
      contextMode.env.CODEX_HOME = env.CODEX_HOME;
      if (contextModeRoot) contextMode.env.ARCHON_CONTEXT_MODE_ROOT = contextModeRoot;
    }
    const research = profile === "research";
    config.model_catalog_json = profile === "edit" ? editCatalog : catalog;
    if (research && researchCatalog) config.model_catalog_json = researchCatalog;
    config.features ??= {};
    for (const feature of DISABLED_FEATURES) {
      delete config[`features.${feature}`];
      config.features[feature] = false;
    }
    config.features.shell_tool = false;
    config.features.unified_exec = false;
    if (openai) config.model_provider = "openai";
    config.features.view_image = profile === "edit" || profile === "capture";
    config.features.multi_agent_v2 = research && Boolean(researchCatalog);
    config.features.multi_agent = config.features.multi_agent_v2;
    config.web_search = research ? "live" : "disabled";
  }
  const model = request.params?.model;
  if (model != null && !models.includes(model)) {
    throw new Error(`Model is not in Archon's restricted catalog: ${model}`);
  }
  return request;
}

async function relay(child, target) {
  const output = createInterface({ input: child.stdout });
  output.on("line", (line) => process.stdout.write(`${line}\n`));
  for await (const line of createInterface({ input: process.stdin })) {
    const request = JSON.parse(line);
    let message;
    try {
      message = checkRequest(request, target);
    } catch (error) {
      if (request.id != null) process.stdout.write(`${JSON.stringify({
        jsonrpc: "2.0", id: request.id, error: { code: -32602, message: error.message },
      })}\n`);
      continue;
    }
    if (!child.stdin.write(`${JSON.stringify(message)}\n`)) await once(child.stdin, "drain");
  }
  child.stdin.end();
}

if (import.meta.main) {
  if (process.argv[2] === "--command-guard" && process.argv.length === 3) {
    const { serveTools } = await import("../mcp/stdio.mjs");
    const { DEFAULT_LIMIT_MS, runGuardedCommand } = await import("./command-guard.mjs");
    await serveTools("archon-command-guard", [{
      definition: {
        name: "run_command",
        description: "Run one Windows PowerShell command with a 10-minute time limit and a shared host memory limit.",
        inputSchema: {
          type: "object",
          properties: {
            command: { type: "string", description: "One Windows shell command." },
            cwd: { type: "string", description: "Working directory. Defaults to the workflow checkout." },
          },
          required: ["command"],
          additionalProperties: false,
        },
      },
      run: ({ command, cwd = process.cwd() }) => {
        const result = runGuardedCommand(command, { cwd, limitMs: DEFAULT_LIMIT_MS });
        const details = `Step: ${result.step}\nCommand: ${result.command}\nTime limit: 10 minutes\nMemory limit: ${result.memoryLimitMb} MiB`;
        const output = `${result.stdout}${result.stderr}${result.error}`.slice(-64 * 1024);
        const text = `${output}\n${details}\nExit status: ${result.status ?? "stopped"}`;
        if (result.timedOut || result.memoryLimited || result.status !== 0) {
          return {
            type: "text",
            isError: true,
            text: `${details}\nThe command failed or reached its limit. Try a smaller command or retry the step.\n${output}`,
          };
        }
        return { type: "text", text };
      },
    }]);
    process.exit(0);
  }
  if (process.argv[2] === "--policy-marker" && process.argv.length === 3) {
    const { serveTools } = await import("../mcp/stdio.mjs");
    await serveTools("archon-node-policy", []);
    process.exit(0);
  }
  const config = JSON.parse(readFileSync(`${process.execPath}.json`, "utf8"));
  const target = invocation(config, process.argv.slice(2));
  if (target.binary === realpathSync(process.execPath)) throw new Error("Codex launcher cannot start itself");
  const appServer = target.args[0] === "app-server";
  const child = spawn(target.binary, target.args, {
    env: target.env, stdio: appServer ? ["pipe", "pipe", "inherit"] : "inherit", windowsHide: true,
  });
  child.on("close", (code) => process.exit(code ?? 1));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  if (appServer) await relay(child, { ...target, launcher: process.execPath });
}
