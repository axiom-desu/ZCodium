#!/usr/bin/env node
// ZCodium Exp 发布工具：版本校验、打包产物收集、tag 推送触发的 Draft release。
//
// 版本串由 scripts/rolling-app-version.mjs 从 commit 派生（<上游基线>-<YYYYMMDD>.<提交数>），
// 桌面打包经 packages/desktop/out/metadata/build-meta.json 的 appVersion 进入产物名；
// tag 必须恰好等于 v<滚动版本串>。当前发行范围只有 Linux x64 的 AppImage 与 deb。

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { collectRollingAppVersion } from "../rolling-app-version.mjs";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const number = "(?:0|[1-9][0-9]*)";
const identifier = `(?:${number}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
// 不含 `+build` 段：build metadata 被 SemVer 优先级忽略，进了版本串也区分不了构建。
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

const USAGE = "Usage: desktop-release.mjs check-version | collect <platform> <arch> | publish";
const RELEASE_PRODUCT_NAME = "ZCodium Exp";
// 用户指定发行说明以 Shakespeare《Hamlet》原文开头并附中文，避免默认发行文案偏离授权要求。
const RELEASE_NOTES =
  "To be, or not to be, that is the question.\n\n" +
  "生存还是毁灭，这是一个问题。\n\n" +
  "— William Shakespeare, Hamlet / 莎士比亚《哈姆雷特》";

export function validateVersion(version) {
  if (typeof version !== "string" || version !== version.trim() || !VERSION_PATTERN.test(version)) {
    throw new Error(`Unsupported release version: ${version}`);
  }
}

/** tag 必须恰好等于 v<滚动版本串>：打在别的 commit 上、手改数字、补 `-1` 后缀都拒绝。 */
export function validateTag(tag, rollingVersion) {
  validateVersion(rollingVersion);
  if (tag !== `v${rollingVersion}`) {
    throw new Error(`Expected tag v${rollingVersion}, received ${tag}`);
  }
}

export function installerSuffixes(version, platform, arch) {
  validateVersion(version);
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

/**
 * 发布前复核 collect 的结果：目录里只能有预期的安装包和 SHA256SUMS，校验和必须与文件一致。
 * artifact 在 job 之间传输或人工改动后，不能让残缺或被替换的产物挂到 release 上。
 */
export async function verifyReleaseAssets({ directory, version, platform, arch }) {
  const names = (await readdir(directory)).sort();
  const installers = installerSuffixes(version, platform, arch).map((suffix) => {
    const matches = names.filter((name) => name.endsWith(suffix));
    if (matches.length !== 1) {
      throw new Error(`Expected exactly one asset ending with ${suffix}, found ${matches.length}`);
    }
    return matches[0];
  });
  const expected = [...installers, "SHA256SUMS"].sort();
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    throw new Error(`Unexpected release assets: ${names.join(", ")}`);
  }
  const sums = [];
  for (const name of installers) sums.push(`${await sha256(join(directory, name))}  ${name}`);
  const checksumFile = join(directory, "SHA256SUMS");
  if ((await readFile(checksumFile, "utf8")) !== `${sums.join("\n")}\n`) {
    throw new Error("SHA256SUMS does not match the release assets");
  }
  return [...installers.map((name) => join(directory, name)), checksumFile];
}

export async function publishDraft({ tag, repo, files, run = execFileAsync }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Invalid GitHub repository");
  const gh = (args) => run("gh", [...args, "--repo", repo], { maxBuffer: 4 * 1024 * 1024 });
  // 查询失败必须阻断写入，不能把网络或鉴权故障误当成 Release 不存在。
  const { stdout } = await gh(["release", "list", "--limit", "1000", "--json", "tagName,isDraft"]);
  const existing = JSON.parse(stdout).find((release) => release.tagName === tag);
  if (existing && !existing.isDraft) {
    throw new Error(`Refusing to overwrite published release ${tag}`);
  }
  if (!existing) {
    // CI 只产出草稿。滚动串恒含预发布段：--prerelease 让草稿发布后也不会被当成 Latest。
    await gh([
      "release",
      "create",
      tag,
      "--verify-tag",
      "--draft",
      "--prerelease",
      "--title",
      `${RELEASE_PRODUCT_NAME} ${tag}`,
      "--generate-notes",
      "--notes",
      RELEASE_NOTES,
    ]);
  }
  await gh(["release", "upload", tag, ...files, "--clobber"]);
  // 硬性规则：本仓库只发 prerelease，从不产出正式 release。创建后回读标记，
  // 标记丢失时让工作流失败并点名，不能悄悄留下一个会被当成 Latest 的正式 release。
  const { stdout: detail } = await gh([
    "release",
    "view",
    tag,
    "--json",
    "isDraft,isPrerelease",
  ]);
  const state = JSON.parse(detail);
  if (!state.isPrerelease) {
    throw new Error(
      `Release ${tag} is not marked prerelease; refusing to leave a full release behind`,
    );
  }
}

async function isShallowRepository() {
  const { stdout } = await execFileAsync("git", ["rev-parse", "--is-shallow-repository"], {
    cwd: repoRoot,
  });
  return stdout.trim() === "true";
}

async function main() {
  const [command, platform, arch] = process.argv.slice(2);
  const rollingVersion = collectRollingAppVersion().appVersion;
  const releaseAssetsDir = resolve(repoRoot, "dist/release-assets");
  if (command === "check-version") {
    validateVersion(rollingVersion);
    // 提交数取 git rev-list --count HEAD。浅克隆拿不到全史，同一天的不同 commit 会派生出相同版本串。
    if (process.env.GITHUB_ACTIONS === "true" && (await isShallowRepository())) {
      throw new Error("Shallow checkout: CI must use fetch-depth: 0");
    }
    if (process.env.GITHUB_REF_TYPE === "tag") {
      validateTag(process.env.GITHUB_REF_NAME, rollingVersion);
    }
    console.log(`Release version: ${rollingVersion}`);
  } else if (command === "collect") {
    if (!platform || !arch) throw new Error(USAGE);
    const metadataPath = resolve(repoRoot, "packages/desktop/out/metadata/build-meta.json");
    const { appVersion } = JSON.parse(await readFile(metadataPath, "utf8"));
    // 产物名带的是构建期版本串。构建元数据必须是当前 commit 的派生值，陈旧缓存会让错版本的产物蒙混通过。
    if (appVersion !== rollingVersion) {
      throw new Error(`Build metadata version ${appVersion} does not match ${rollingVersion}`);
    }
    const desktopDistDir = process.env.ZCODE_DESKTOP_DIST_DIR?.trim() || "dist";
    const files = await collectArtifacts({
      distDir: resolve(repoRoot, "packages/desktop", desktopDistDir),
      destination: releaseAssetsDir,
      version: appVersion,
      platform,
      arch,
    });
    console.log(`Release assets (${appVersion}): ${files.join(", ")}, SHA256SUMS`);
  } else if (command === "publish") {
    if (process.env.GITHUB_EVENT_NAME !== "push" || process.env.GITHUB_REF_TYPE !== "tag") {
      throw new Error("Draft releases require a tag push");
    }
    const tag = process.env.GITHUB_REF_NAME;
    // tag 与产物都按当前被打标 commit 派生，不读构建期缓存。
    validateTag(tag, rollingVersion);
    const files = await verifyReleaseAssets({
      directory: releaseAssetsDir,
      version: rollingVersion,
      platform: "linux",
      arch: "x64",
    });
    await publishDraft({ tag, repo: process.env.GITHUB_REPOSITORY, files });
  } else {
    throw new Error(USAGE);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
