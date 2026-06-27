const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

function findNvmrc(startDir) {
  let dir = startDir;
  while (true) {
    const candidate = path.join(dir, ".nvmrc");
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

function requestedVersion() {
  if (process.env.GROUPSIGNAL_NODE_VERSION) {
    return process.env.GROUPSIGNAL_NODE_VERSION.replace(/^v/, "");
  }

  const nvmrcPath = findNvmrc(process.cwd());
  if (nvmrcPath) {
    const version = fs.readFileSync(nvmrcPath, "utf8").trim();
    if (version) {
      return version.replace(/^v/, "");
    }
  }

  return "20.20.2";
}

function nvmNodeBin(version) {
  if (!process.env.HOME) {
    return null;
  }
  return path.join(process.env.HOME, ".nvm", "versions", "node", `v${version}`, "bin");
}

function prependPath(env, directory) {
  const delimiter = path.delimiter;
  return {
    ...env,
    PATH: [directory, env.PATH].filter(Boolean).join(delimiter),
  };
}

function run(command, args, env) {
  return spawnSync(command, args, {
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

const version = requestedVersion();
let env = process.env;
const nvmBin = nvmNodeBin(version);
if (nvmBin && fs.existsSync(path.join(nvmBin, process.platform === "win32" ? "node.exe" : "node"))) {
  env = prependPath(env, nvmBin);
}

const actualMajor = Number.parseInt(process.versions.node.split(".")[0], 10);
if (!Number.isFinite(actualMajor) || actualMajor < 20) {
  const result = run("node", [__filename, ...process.argv.slice(2)], env);
  if (result.error || result.status !== 0) {
    console.error("Workspace Helper requires Node >=20.");
    console.error(`Requested Node: v${version}`);
    console.error(`Found Node: ${process.versions.node}`);
    console.error(`Run: nvm install ${version} && nvm use ${version}`);
    process.exit(result.status || 1);
  }
  process.exit(0);
}

if (process.argv.length <= 2) {
  process.exit(0);
}

const [command, ...args] = process.argv.slice(2);
const result = run(command, args, env);
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status || 0);
