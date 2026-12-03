const GITHUB_HOST = "github.com";
const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

export class InvalidGitHubRepositoryUrlError extends Error {
  constructor(options?: ErrorOptions) {
    super("Repository URL must identify a GitHub.com repository over HTTPS", options);
    this.name = "InvalidGitHubRepositoryUrlError";
  }
}

export function normalizeGitHubRepositoryUrl(value: string): string {
  if (
    value !== value.trim()
    || hasUnsafeUrlCharacter(value)
  ) {
    throw new InvalidGitHubRepositoryUrlError();
  }

  const parsed = parseUrl(value);
  if (
    parsed.protocol !== "https:"
    || parsed.hostname !== GITHUB_HOST
    || parsed.username
    || parsed.password
    || parsed.port
    || parsed.search
    || parsed.hash
    || parsed.pathname.includes("%")
  ) {
    throw new InvalidGitHubRepositoryUrlError();
  }

  const match = /^\/([^/]+)\/([^/]+)\/?$/.exec(parsed.pathname);
  if (!match) throw new InvalidGitHubRepositoryUrlError();

  const owner = match[1];
  const repository = match[2].endsWith(".git") ? match[2].slice(0, -4) : match[2];
  if (
    !OWNER_PATTERN.test(owner)
    || !REPOSITORY_PATTERN.test(repository)
    || repository === "."
    || repository === ".."
  ) {
    throw new InvalidGitHubRepositoryUrlError();
  }

  return `https://${GITHUB_HOST}/${owner}/${repository}.git`;
}

function hasUnsafeUrlCharacter(value: string): boolean {
  return value.includes("\\") || [...value].some(character => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && (codePoint <= 0x20 || codePoint === 0x7f);
  });
}

function parseUrl(value: string): URL {
  try {
    return new URL(value);
  } catch (error) {
    throw new InvalidGitHubRepositoryUrlError({ cause: error });
  }
}
