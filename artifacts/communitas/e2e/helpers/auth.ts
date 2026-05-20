import type { Page } from "@playwright/test";
import { loginViaApi, newApiContext, type LoginResult } from "./api";

const TOKEN_KEY = "lns_auth_token";

/** Inject the API auth token into localStorage so the React app starts logged in.
 *  This avoids brittle UI login flows on every test and works regardless of MFA state. */
export async function loginAs(page: Page, creds: { email: string; password: string }): Promise<LoginResult> {
  const apiCtx = await newApiContext();
  try {
    const result = await loginViaApi(apiCtx, creds);
    // localStorage can only be written once an origin is loaded. Open the
    // root, write the token, then reload so AuthProvider reads it on mount.
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.evaluate(
      ({ token, key }) => {
        localStorage.setItem(key, token);
      },
      { token: result.token, key: TOKEN_KEY },
    );
    return result;
  } finally {
    await apiCtx.dispose();
  }
}
