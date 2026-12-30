declare global {
  interface Window {
    /** Populated by env-config.js inside the Docker image */
    _env_?: Record<string, string | undefined>;
  }
}

const runtimeEnv =
  typeof window !== "undefined" && window._env_ ? window._env_ : {};

function firstNonEmpty(...values: (string | undefined | null)[]): string | undefined {
  for (const v of values) {
    if (v !== undefined && v !== null && v.trim() !== "") return v.trim();
  }
  return undefined;
}

/**
 * Read a key, falling back in this order:
 *   1. window._env_.VITE_*
 *   2. import.meta.env.VITE_*
 *   3. Provided default
 */
function get(key: string, fallback: string): string {
  return (
    firstNonEmpty(runtimeEnv[key], import.meta.env[key], fallback) ??
    fallback
  );
}

function withoutTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') {
    end -= 1;
  }

  return value.slice(0, end);
}

export const env = {
  CODE_ORIGIN: get("VITE_GAIA_CODE_ORIGIN", ""),
  CODE_PREVIEW: get("VITE_GAIA_CODE_PREVIEW", "false") === "true",
  API_BASE_URL: withoutTrailingSlashes(get("VITE_API_BASE_URL", "http://localhost:3001")),
  API_BASE_PATH: withoutTrailingSlashes(get("VITE_API_BASE_PATH", "/api/v1")),
  CLIENT_ID: get("VITE_CLIENT_ID", ""),
  AUTHORITY: get("VITE_AUTHORITY", ""),
  REDIRECT_URI: get("VITE_REDIRECT_URI", ""),
  LOGOUT_REDIRECT_URI: get("VITE_LOGOUT_REDIRECT_URI", ""),
  SCOPES: get("VITE_SCOPES", "openid profile email"),

  GAIA_AUTH_EMAIL_ENABLED: get("VITE_GAIA_AUTH_EMAIL_ENABLED", "false") === "true",
  GAIA_AUTH_PASSKEY_ENABLED: get("VITE_GAIA_AUTH_PASSKEY_ENABLED", "false") === "true",
  GAIA_AUTH_TOTP_ENABLED: get("VITE_GAIA_AUTH_TOTP_ENABLED", "false") === "true",
  GAIA_AUTH_ENTRA_ENABLED: get("VITE_GAIA_AUTH_ENTRA_ENABLED", "false") === "true",
  GAIA_AUTH_ENTRA_SSO_LOGOUT_ENABLED: get("VITE_GAIA_AUTH_ENTRA_SSO_LOGOUT_ENABLED", "false") === "true",
  GAIA_AUTH_APPLE_ENABLED: get("VITE_GAIA_AUTH_APPLE_ENABLED", "false") === "true",
  APPLE_POST_LOGIN_REDIRECT_URI: get("VITE_APPLE_POST_LOGIN_REDIRECT_URI", window.location.origin),
  IOS_REDIRECT_URIS: get("VITE_IOS_REDIRECT_URIS", "https://chat.gaiaframework.com/oauth/native/ios/callback"),
  ANDROID_SELF_HOSTED_REDIRECT_URIS: get("VITE_ANDROID_SELF_HOSTED_REDIRECT_URIS", ""),
  ANDROID_SELF_HOSTED_CALLBACK_HOST: get("VITE_ANDROID_SELF_HOSTED_CALLBACK_HOST", "connect.gaiaframework.com"),
  ANDROID_PRODUCTION_HOST: get("VITE_ANDROID_PRODUCTION_HOST", ""),
  ANDROID_DEVELOPMENT_HOST: get("VITE_ANDROID_DEVELOPMENT_HOST", ""),
} as const;

export const {
  API_BASE_URL,
  API_BASE_PATH,
  CLIENT_ID,
  AUTHORITY,
  REDIRECT_URI,
  SCOPES,
  GAIA_AUTH_EMAIL_ENABLED,
  GAIA_AUTH_PASSKEY_ENABLED,
  GAIA_AUTH_TOTP_ENABLED,
  GAIA_AUTH_ENTRA_ENABLED,
  GAIA_AUTH_ENTRA_SSO_LOGOUT_ENABLED,
  GAIA_AUTH_APPLE_ENABLED,
  LOGOUT_REDIRECT_URI,
} = env;
