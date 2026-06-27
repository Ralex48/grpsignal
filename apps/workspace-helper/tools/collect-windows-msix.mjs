import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const packageDir = join(appRoot, "store-package");

async function main() {
  const entries = await readdir(appRoot, { withFileTypes: true });
  const packages = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".msix"))
    .map((entry) => entry.name);

  if (packages.length === 0) {
    throw new Error("winapp did not produce a .msix package in the app root.");
  }

  await mkdir(packageDir, { recursive: true });
  const oldPackages = await readdir(packageDir).catch(() => []);
  await Promise.all(
    oldPackages
      .filter((name) => name.toLowerCase().endsWith(".msix"))
      .map((name) => rm(join(packageDir, name), { force: true })),
  );

  await Promise.all(packages.map((name) => copyFile(join(appRoot, name), join(packageDir, name))));
  console.log(`Collected ${packages.length} MSIX package(s) in ${packageDir}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
