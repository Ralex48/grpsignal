import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const releaseExe = join(appRoot, "src-tauri", "target", "release", "workspace-helper.exe");
const sourceManifest = join(appRoot, "Package.appxmanifest");
const packageJsonPath = join(appRoot, "package.json");
const distDir = join(appRoot, "store-dist");
const packageDir = join(appRoot, "store-package");
const assetsDir = join(distDir, "Assets");
const iconDir = join(appRoot, "src-tauri", "icons");

const assets = [
  "StoreLogo.png",
  "Square44x44Logo.png",
  "Square150x150Logo.png",
  "Square310x310Logo.png",
  "icon-1024.png",
];

function msixVersion(version) {
  const parts = String(version)
    .split(/[.-]/)
    .map((part) => Number.parseInt(part, 10))
    .filter((part) => Number.isInteger(part) && part >= 0)
    .slice(0, 3);
  while (parts.length < 3) parts.push(0);
  return [...parts, 0].map((part) => Math.min(part, 65535)).join(".");
}

async function main() {
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  const manifest = await readFile(sourceManifest, "utf8");
  const version = msixVersion(packageJson.version);

  await rm(distDir, { recursive: true, force: true });
  await mkdir(assetsDir, { recursive: true });
  await mkdir(packageDir, { recursive: true });

  await copyFile(releaseExe, join(distDir, "workspace-helper.exe"));
  await Promise.all(assets.map((asset) => copyFile(join(iconDir, asset), join(assetsDir, asset))));

  await writeFile(
    join(distDir, "Package.appxmanifest"),
    manifest.replace(/Version="[^"]+"/, `Version="${version}"`),
  );

  console.log(`Staged Windows MSIX payload in ${distDir}`);
  console.log(`Package identity version: ${version}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
