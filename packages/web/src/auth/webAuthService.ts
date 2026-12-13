import type { UserInfo } from "@zcode/shared";
import type { WebAuthContract } from "./contract.js";

export interface WebAuthCallbackResult {
  userInfo: UserInfo;
  appReturnTo: string | null;
}

export interface WebAuthService extends WebAuthContract {
  resolveCallbackReturnTo(url: string): string | null;
  handleCallback(url: string): Promise<WebAuthCallbackResult | null>;
}

/** 浏览器不再读取官方账号会话或向官方发起 OAuth；同源自托管连接继续使用自己的鉴权。 */
export function createWebAuthService(): WebAuthService {
  return {
    async startLogin() {
      throw new Error("Official account login is not supported by ZCodium");
    },
    async logout() {},
    async restoreCachedSession() {
      return null;
    },
    restoreCachedSessionState: () => ({ status: "signed-out" }),
    getZCodeJwtToken: () => null,
    getSessionRevision: () => null,
    getActiveAccount: () => null,
    subscribeSessionChange: () => () => {},
    resolveCallbackReturnTo: () => null,
    async handleCallback() {
      return null;
    },
  };
}
