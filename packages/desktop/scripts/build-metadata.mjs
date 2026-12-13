import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { collectRollingAppVersion } from "../../../scripts/rolling-app-version.mjs";

const require = createRequire(import.meta.url);
const moduleDir = import.meta.dirname;

function findPackageDir(packageName, startDirs) {
  for (const startDir of startDirs) {
    let currentDir = resolve(startDir);

    while (true) {
      const packageJsonPath = resolve(currentDir, "package.json");
      if (existsSync(packageJsonPath)) {
        try {
          const packageJson = readJson(packageJsonPath);
          if (packageJson.name === packageName) {
            return currentDir;
          }
        } catch {
          // ignore invalid package.json and continue walking up
        }
      }

      const parentDir = resolve(currentDir, "..");
      if (parentDir === currentDir) {
        break;
      }
      currentDir = parentDir;
    }
  }

  throw new Error(`Unable to find package directory for ${packageName}`);
}

const desktopDir = findPackageDir("@zcode/desktop", [
  moduleDir,
  resolve(moduleDir, ".."),
  process.cwd(),
]);
const workspaceDir = resolve(desktopDir, "../..");
const metadataDir = resolve(desktopDir, "out/metadata");
const metadataPath = resolve(metadataDir, "build-meta.json");

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf-8"));
}

function normalizeVersion(version) {
  if (typeof version !== "string" || version.length === 0) {
    return "unknown";
  }

  const normalized = version.replace(/^[^\d]*/, "");
  return normalized || version;
}

function resolveInstalledPackageVersion(packageName, fallbackVersion) {
  try {
    const packageJsonPath = require.resolve(`${packageName}/package.json`, { paths: [desktopDir] });
    return normalizeVersion(readJson(packageJsonPath).version);
  } catch {
    return normalizeVersion(fallbackVersion);
  }
}

function resolveCommitId() {
  try {
    return execSync("git rev-parse --short=8 HEAD", {
      cwd: workspaceDir,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return process.env.ZCODE_COMMIT ?? "unknown";
  }
}

/**
 * 发布序号只用于 About 展示（官方发布构建显示“构建 #N”），由 CI 在发版时注入。
 * 禁止让它进入版本串：它和 commitCount 不是同一套序列，混入会让自建构建永远判新于官方构建。
 */
function resolveReleaseBuildNumber() {
  const rawValue = process.env.ZCODE_RELEASE_BUILD_NUMBER;
  if (rawValue === undefined || `${rawValue}`.trim() === "") {
    return null;
  }

  const parsed = Number(rawValue);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function collectBuildMetadata() {
  const desktopPackageJson = readJson(resolve(desktopDir, "package.json"));
  // 版本串唯一来源：与 server、web、Server CLI 同源（scripts/rolling-app-version.mjs），
  // 各端比对的都是同一个 commit 派生出的串。
  const { appVersion, upstreamBaseline } = collectRollingAppVersion();

  return {
    appVersion,
    // Source Server 的最低兼容版本取同一个滚动串：裸基线 4.2.0 在 SemVer 里高于
    // 4.2.0-<日期>.<提交数>，拿基线做下限会把同一构建的远端服务端判成不兼容。
    minCompatibleVersion: appVersion,
    upstreamBaseline,
    buildCommitId: resolveCommitId(),
    buildTime: new Date().toISOString(),
    releaseBuildNumber: resolveReleaseBuildNumber(),
    electronBuilderVersion: resolveInstalledPackageVersion(
      "electron-builder",
      desktopPackageJson.devDependencies?.["electron-builder"],
    ),
  };
}

export function readBuildMetadata() {
  if (!existsSync(metadataPath)) {
    return null;
  }

  try {
    const metadata = readJson(metadataPath);
    return {
      ...metadata,
      minCompatibleVersion:
        typeof metadata.minCompatibleVersion === "string" && metadata.minCompatibleVersion.length > 0
          ? normalizeVersion(metadata.minCompatibleVersion)
          : normalizeVersion(metadata.appVersion),
    };
  } catch {
    return null;
  }
}

export function getBuildMetadata() {
  return readBuildMetadata() ?? collectBuildMetadata();
}

export function writeBuildMetadata() {
  // About 之前分别在 tsup、vite 里各算一份 commit 和时间。
  // 问题原因：两次构建是独立进程，时间点天然不一致；后面再打包时，最终安装包里展示的信息也不一定对应同一次产物。
  // 这里先统一落盘成 build-meta.json，再让构建和运行时都复用同一份数据，保证 about 可追溯。
  const metadata = collectBuildMetadata();
  mkdirSync(metadataDir, { recursive: true });
  writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf-8");
  return metadata;
}

export function getBuildMetadataPath() {
  return metadataPath;
}

const entryFilePath = process.argv[1] ? resolve(process.argv[1]) : null;
const currentFilePath = fileURLToPath(import.meta.url);

if (entryFilePath === currentFilePath) {
  const metadata = writeBuildMetadata();
  process.stdout.write(
    `[build-meta] wrote ${metadataPath}\n[build-meta] version=${metadata.appVersion} commit=${metadata.buildCommitId} time=${metadata.buildTime}\n`,
  );
}
