import assert from "node:assert/strict";
import { test } from "node:test";
import { runLoginCommand, runLogoutCommand } from "../src/login-command.js";

test("legacy official CLI commands do not load auth or modify credentials", async () => {
  let stderr = "";
  const context = {
    stderr: { write: (value: string) => (stderr += value) },
  } as unknown as Parameters<typeof runLoginCommand>[0];
  const options = {} as Parameters<typeof runLoginCommand>[1];
  const dependencies: Parameters<typeof runLoginCommand>[2] = {
    loginZCodeCli: async () => { throw new Error("must not invoke the account login implementation"); },
    logoutZCodeCli: async () => { throw new Error("must not invoke the account logout implementation"); },
  };
  assert.equal(await runLoginCommand(context, options, dependencies, true, ["bigmodel"]), 1);
  assert.equal(await runLogoutCommand(context, options, dependencies), 1);
  assert.match(stderr, /Configure a model with your own API key/);
  assert.match(stderr, /no official account session/);
});
