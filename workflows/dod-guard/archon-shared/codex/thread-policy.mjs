const THREAD_CREATION = new Set(["thread/start", "thread/resume", "thread/fork"]);
const DISABLED_FEATURES = [
  "goals",
  "multi_agent",
  "multi_agent_v2",
  "shell_tool",
  "unified_exec",
  "view_image",
  "image_generation",
  "sleep_tool",
  "tool_suggest",
  "apps",
  "plugins",
  "browser_use",
  "computer_use",
  "hooks",
];
const SHELL_GRANT = "archon-native-shell";
const GUARDED_SHELL = "archon-command-guard";
const RESTRICTED_GRANT = "archon-restricted";
const TOOL_PROFILES = new Set(["shell", "edit", "research", "capture"]);

export function configureThreadRequest(request, target) {
  const {
    models,
    catalog,
    editCatalog,
    researchCatalog,
    launcher,
    env,
    defaultShell,
    openai,
    contextModeRoot,
  } = target;
  if (!THREAD_CREATION.has(request.method)) return;
  request.params ??= {};
  request.params.model ??= models[0];
  const config = request.params.config ??= {};
  config.mcp_servers ??= {};
  const servers = config.mcp_servers;
  const shellGrant = Object.hasOwn(servers, SHELL_GRANT);
  const restricted = Object.hasOwn(servers, RESTRICTED_GRANT);
  const profile = servers[SHELL_GRANT]?.args?.[0] ?? "shell";
  if (!TOOL_PROFILES.has(profile)) throw new Error("Unknown Archon tool profile");
  if (profile === "edit" && !editCatalog) throw new Error("Missing Archon edit catalog");
  if (shellGrant && restricted) {
    throw new Error("An Archon node cannot request both shell and restricted tools");
  }
  if (restricted) configureRestrictedTools(servers, launcher);
  if (!restricted) configureShellTool(servers, shellGrant, defaultShell, launcher);
  configureContextMode(servers, env, contextModeRoot);
  configureCatalog(config, { profile, catalog, editCatalog, researchCatalog });
  configureFeatures(config, { profile, researchCatalog, openai });
}

export function validateRequestedModel(request, models) {
  const model = request.params?.model;
  if (model != null && !models.includes(model)) {
    throw new Error(`Model is not in Archon's restricted catalog: ${model}`);
  }
}

function configureRestrictedTools(servers, launcher) {
  if (servers[RESTRICTED_GRANT]?.command !== RESTRICTED_GRANT) {
    throw new Error(`Invalid Archon node tool declaration: ${RESTRICTED_GRANT}`);
  }
  servers[RESTRICTED_GRANT] = { command: launcher, args: ["--policy-marker"] };
  delete servers[GUARDED_SHELL];
}

function configureShellTool(servers, shellGrant, defaultShell, launcher) {
  const shellEnabled = shellGrant || defaultShell === true;
  if (!shellEnabled) {
    delete servers[GUARDED_SHELL];
    return;
  }
  if (shellGrant && servers[SHELL_GRANT]?.command !== SHELL_GRANT) {
    throw new Error(`Invalid Archon node tool declaration: ${SHELL_GRANT}`);
  }
  delete servers[SHELL_GRANT];
  servers[GUARDED_SHELL] = { command: launcher, args: ["--command-guard"] };
}

function configureContextMode(servers, env, contextModeRoot) {
  const contextMode = servers["context-mode"];
  const launcher = contextMode?.args?.[0];
  if (!launcher?.endsWith("/context-mode-launch.mjs") || contextMode.args[1] !== "codex") return;
  contextMode.env ??= {};
  contextMode.env.CODEX_HOME = env.CODEX_HOME;
  if (contextModeRoot) contextMode.env.ARCHON_CONTEXT_MODE_ROOT = contextModeRoot;
}

function configureCatalog(config, { profile, catalog, editCatalog, researchCatalog }) {
  config.model_catalog_json = profile === "edit" ? editCatalog : catalog;
  if (profile === "research" && researchCatalog) config.model_catalog_json = researchCatalog;
}

function configureFeatures(config, { profile, researchCatalog, openai }) {
  config.features ??= {};
  for (const feature of DISABLED_FEATURES) {
    delete config[`features.${feature}`];
    config.features[feature] = false;
  }
  config.features.shell_tool = false;
  config.features.unified_exec = false;
  if (openai) config.model_provider = "openai";
  config.features.view_image = profile === "edit" || profile === "capture";
  config.features.multi_agent_v2 = profile === "research" && Boolean(researchCatalog);
  config.features.multi_agent = config.features.multi_agent_v2;
  config.web_search = profile === "research" ? "live" : "disabled";
}
