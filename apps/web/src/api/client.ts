import { ApiClient, createCoreApiClient, type CoreApiClient } from "@okkey/api";
import { AuthClient } from "@okkey/auth";

import { readStoredLocale } from "../locale/localeStorage";
import { getApiBaseUrl } from "./apiBaseUrl";

export {
  getApiBaseUrl,
  resolveApiBaseUrl,
  type ResolveApiBaseUrlOptions,
} from "./apiBaseUrl";

export function createPublicApiClient(): ApiClient {
  return new ApiClient({
    baseUrl: getApiBaseUrl(),
    defaultHeaders: { "Accept-Language": readStoredLocale() },
  });
}

export function createAuthSdk(api: ApiClient): AuthClient {
  return new AuthClient(api);
}

export function createAuthenticatedCoreClient(accessToken: string): CoreApiClient {
  const locale = readStoredLocale();
  return createCoreApiClient(getApiBaseUrl(), accessToken, {
    cryptoRolloutMode: "compat",
    defaultHeaders: { "Accept-Language": locale },
  });
}
