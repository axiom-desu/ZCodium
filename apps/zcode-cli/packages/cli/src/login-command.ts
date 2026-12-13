import type { GlobalOptions, RunContext } from "@zcode/shared-types";
import type { RunDependencies } from "./cli-types.js";

/** 旧命令仅提示迁移方向，不加载 dotenv、不打开浏览器，也不读写账号凭据。 */
export async function runLoginCommand(
  ctx: RunContext,
  _options: GlobalOptions,
  _deps: RunDependencies,
  _noBrowser: boolean,
  _args: readonly string[] = [],
): Promise<number> {
  ctx.stderr.write("Official account login is not supported by ZCodium. Configure a model with your own API key.\n");
  return 1;
}

export async function runLogoutCommand(
  ctx: RunContext,
  _options: GlobalOptions,
  _deps: RunDependencies,
): Promise<number> {
  ctx.stderr.write("ZCodium has no official account session to sign out of.\n");
  return 1;
}
