#!/usr/bin/env node
// ZCodium Exp 打包产物收集。
//
// 版本串读 packages/desktop/out/metadata/build-meta.json 的 appVersion，与 electron-builder 的
// extraMetadata.version 同源；产物名模板见 electron-builder.config.js 的 buildDesktopArtifactName。
// 当前发行范围只有 Linux x64 的 AppImage 与 deb。tag 校验与 Draft release 等版本规范确定后再接。

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const number = "(?:0|[1-9][0-9]*)";
const identifier = `(?:${number}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const VERSION_PATTERN = new RegExp(
  `^${number}\\.${number}\\.${number}(?:-${identifier}(?:\\.${identifier})*)?$`,
);

// electron-builder 按格式改写架构名：AppImage 用 x86_64，deb 用 amd64，与历次发行的产物名一致。
const TARGETS = {
  "linux x64": [
    { extension: "AppImage", arch: "x86_64" },
    { extension: "deb", arch: "amd64" },
  ],
};

export function installerSuffixes(version, platform, arch) {
  if (typeof version !== "string" || !VERSION_PATTERN.test(version)) {
    throw new Error(`Unsupported release version: ${version}`);
  }
  const formats = TARGETS[`${platform} ${arch}`];
  if (!formats) throw new Error(`Unsupported release target: ${platform} ${arch}`);
  return formats.map(({ extension, arch: name }) => `-${version}-${platform}-${name}.${extension}`);
}

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function collectArtifacts({ distDir, destination, version, platform, arch }) {
  const entries = await readdir(distDir, { withFileTypes: true });
  // 先定位全部安装包再落盘：任何一个缺失或有歧义都不留下半成品目录。
  const sources = installerSuffixes(version, platform, arch).map((suffix) => {
    const matches = entries.filter((entry) => entry.isFile() && entry.name.endsWith(suffix));
    if (matches.length !== 1) {
      throw new Error(
        `Expected exactly one installer ending with ${suffix}, found ${matches.length}`,
      );
    }
    return join(distDir, matches[0].name);
  });
  await mkdir(destination, { recursive: true });
  if ((await readdir(destination)).length > 0) {
    throw new Error(`Artifact directory must be empty: ${destination}`);
  }
  const files = [];
  for (const source of sources) {
    const target = join(destination, basename(source));
    await copyFile(source, target);
    files.push(target);
  }
  const sums = [];
  for (const file of files) sums.push(`${await sha256(file)}  ${basename(file)}`);
  await writeFile(join(destination, "SHA256SUMS"), `${sums.join("\n")}\n`);
  return files.map((file) => basename(file));
}

async function main() {
  const [command, platform, arch] = process.argv.slice(2);
  if (command !== "collect" || !platform || !arch) {
    throw new Error("Usage: desktop-release.mjs collect <platform> <arch>");
  }
  const metadataPath = resolve(repoRoot, "packages/desktop/out/metadata/build-meta.json");
  const { appVersion } = JSON.parse(await readFile(metadataPath, "utf8"));
  const desktopDistDir = process.env.ZCODE_DESKTOP_DIST_DIR?.trim() || "dist";
  const files = await collectArtifacts({
    distDir: resolve(repoRoot, "packages/desktop", desktopDistDir),
    destination: resolve(repoRoot, "dist/release-assets"),
    version: appVersion,
    platform,
    arch,
  });
  console.log(`Release assets (${appVersion}): ${files.join(", ")}, SHA256SUMS`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
