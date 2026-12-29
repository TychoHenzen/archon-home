const DISABLED_FEATURES = [
  "goals", "multi_agent", "multi_agent_v2", "shell_tool", "unified_exec", "view_image", "image_generation",
  "sleep_tool", "tool_suggest", "apps", "plugins", "browser_use", "computer_use", "hooks",
];
const SHELL_GRANT = "archon-native-shell";
const GUARDED_SHELL = "archon-command-guard";
const RESTRICTED_GRANT = "archon-restricted";

export function configureThreadRequest(request, target) {
  request.params ??= {};
  request.params.model ??= target.models[0];
  const config = request.params.config ??= {};
  config.mcp_servers ??= {};
  const profile = configureToolServers(config.mcp_servers, target);
  configureContextMode(config.mcp_servers, target);
  configureThreadPolicy(config, profile, target);
}

function configureToolServers(servers, target) {
  const shellGrant = Object.hasOwn(servers, SHELL_GRANT);
  const restricted = Object.hasOwn(servers, RESTRICTED_GRANT);
  const profile = servers[SHELL_GRANT]?.args?.[0] ?? "shell";
  if (!["shell", "edit", "research", "capture"].includes(profile)) {
    throw new Error("Unknown Archon tool profile");
  }
  if (profile === "edit" && !target.editCatalog) throw new Error("Missing Archon edit catalog");
  if (shellGrant && restricted) throw new Error("An Archon node cannot request both shell and restricted tools");
  if (restricted) validateToolGrant(servers, RESTRICTED_GRANT, target.launcher, "--policy-marker");
  if (shellGrant && servers[SHELL_GRANT]?.command !== SHELL_GRANT) {
    throw new Error(`Invalid Archon node tool declaration: ${SHELL_GRANT}`);
  }
  delete servers[SHELL_GRANT];
  delete servers[GUARDED_SHELL];
  if (!restricted && (shellGrant || target.defaultShell === true)) {
    servers[GUARDED_SHELL] = { command: target.launcher, args: ["--command-guard"] };
  }
  return profile;
}

function validateToolGrant(servers, grant, launcher, marker) {
  if (servers[grant]?.command !== grant) {
    throw new Error(`Invalid Archon node tool declaration: ${grant}`);
  }
  servers[grant] = { command: launcher, args: [marker] };
}

function configureContextMode(servers, target) {
  const contextMode = servers["context-mode"];
  if (!contextMode?.args?.[0]?.endsWith("/context-mode-launch.mjs") || contextMode.args[1] !== "codex") return;
  contextMode.env ??= {};
  contextMode.env.CODEX_HOME = target.env.CODEX_HOME;
  if (target.contextModeRoot) contextMode.env.ARCHON_CONTEXT_MODE_ROOT = target.contextModeRoot;
}

function configureThreadPolicy(config, profile, target) {
  const research = profile === "research";
  config.model_catalog_json = profile === "edit" ? target.editCatalog : target.catalog;
  if (research && target.researchCatalog) config.model_catalog_json = target.researchCatalog;
  config.features ??= {};
  for (const feature of DISABLED_FEATURES) {
    delete config[`features.${feature}`];
    config.features[feature] = false;
  }
  config.features.shell_tool = false;
  config.features.unified_exec = false;
  if (target.openai) config.model_provider = "openai";
  config.features.view_image = profile === "edit" || profile === "capture";
  config.features.multi_agent_v2 = research && Boolean(target.researchCatalog);
  config.features.multi_agent = config.features.multi_agent_v2;
  config.web_search = research ? "live" : "disabled";
}

export function validateRequestedModel(request, models) {
  const model = request.params?.model;
  if (model != null && !models.includes(model)) {
    throw new Error(`Model is not in Archon's restricted catalog: ${model}`);
  }
}
