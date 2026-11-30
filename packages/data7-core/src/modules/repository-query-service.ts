import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import * as https from "https";
import { logger } from "../infra/logger";
import { GitHubAuth, type ResolvedGitHubToken } from "./github-auth";
import { OnlineModuleCache } from "./online-module-cache";

export interface ModuleManifest {
  nome: string;
  version: string;
  dependencies?: Record<string, string>;
  [key: string]: unknown;
}

export interface RepositoryModuleEntry {
  readonly name: string;
  readonly source: "local" | "online";
  readonly version: string;
  readonly manifest?: ModuleManifest;
  readonly releaseTag?: string;
}

export interface RepositoryModuleWithReadme extends RepositoryModuleEntry {
  readonly hasReadme: boolean;
  readonly readme?: string;
}

interface GitHubHttpError extends Error {
  statusCode?: number;
  rateLimitResetAt?: number;
}

interface GitHubApiResponse {
  readonly statusCode: number;
  readonly body: string;
  readonly etag?: string;
  readonly nextPath?: string;
}

interface GitTreeEntry {
  readonly path?: string;
  readonly type?: string;
}

interface GitTreeResponse {
  readonly truncated?: boolean;
  readonly tree?: readonly GitTreeEntry[];
}

export class RepositoryQueryService {
  private static get GITHUB_REPO(): string {
    return process.env.DATA7_GITHUB_REPO || "matheusdevelope/data7-modules";
  }
  private static readonly USER_AGENT = "data7-ecosystem-agent";
  private static readonly DEFAULT_RATE_LIMIT_COOLDOWN_MS = 5 * 60 * 1000;
  private static readonly MAX_RATE_LIMIT_COOLDOWN_MS = 2 * 60 * 60 * 1000;
  private static readonly MAX_RELEASE_PAGES = 10;
  private static readonly MAX_RAW_DOWNLOAD_CONCURRENCY = 6;
  private static anonRateLimitResetTime = 0;
  private static authRateLimitResetTime = 0;
  private static readonly rejectedTokens = new Set<string>();
  private static readonly ONLINE_CATALOG_TTL_MS = 30 * 60 * 1000;
  private static onlineCatalogCache:
    | {
        readonly repo: string;
        readonly fetchedAt: number;
        readonly etag?: string;
        readonly entries: readonly RepositoryModuleEntry[];
      }
    | undefined;

  /**
   * Returns the directory path for local private modules.
   */
  public static getLocalPrivateModulesPath(): string {
    const dir = path.join(os.homedir(), ".data7", "local_modules");
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  /**
   * Checks if a module exists in the local private repository and returns its files if found.
   */
  public static findLocalPrivateModule(
    moduleName: string,
  ): { dirPath: string; manifest: ModuleManifest } | undefined {
    const localDir = this.getLocalPrivateModulesPath();
    const moduleDir = this.findLocalPrivateModuleDir(localDir, moduleName);
    if (!moduleDir) return undefined;
    const manifestPath = path.join(moduleDir, "data7.json");

    if (fs.existsSync(manifestPath)) {
      try {
        const content = fs.readFileSync(manifestPath, "utf-8");
        const manifest = JSON.parse(content) as ModuleManifest;
        return { dirPath: moduleDir, manifest };
      } catch (err) {
        logger.error(`Erro ao ler manifesto do módulo local privado: ${moduleName}`, err);
      }
    }
    return undefined;
  }

  public static listLocalPrivateModules(): RepositoryModuleEntry[] {
    const localDir = this.getLocalPrivateModulesPath();
    const entries = fs.readdirSync(localDir, { withFileTypes: true });
    const modules: RepositoryModuleEntry[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(localDir, entry.name, "data7.json");
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as ModuleManifest;
        modules.push({
          name: typeof manifest.nome === "string" && manifest.nome ? manifest.nome : entry.name,
          source: "local",
          version: typeof manifest.version === "string" ? manifest.version : "latest",
          manifest,
        });
      } catch (err) {
        logger.error(`Erro ao ler manifesto do módulo local privado: ${entry.name}`, err);
      }
    }
    return modules.sort((a, b) => a.name.localeCompare(b.name));
  }

  private static findLocalPrivateModuleDir(
    localDir: string,
    moduleName: string,
  ): string | undefined {
    const direct = path.join(localDir, moduleName);
    if (fs.existsSync(path.join(direct, "data7.json"))) return direct;
    const expected = moduleName.toLowerCase();
    for (const entry of fs.readdirSync(localDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.toLowerCase() === expected) {
        const candidate = path.join(localDir, entry.name);
        if (fs.existsSync(path.join(candidate, "data7.json"))) return candidate;
      }
    }
    return undefined;
  }

  /**
   * Clears in-memory GitHub rate limit cooldowns (e.g. after connecting an account).
   */
  public static clearRateLimitCooldown(): void {
    this.anonRateLimitResetTime = 0;
    this.authRateLimitResetTime = 0;
    this.rejectedTokens.clear();
  }

  /**
   * Resets in-memory rate limit cooldowns and catalog cache (for unit tests).
   */
  public static resetStateForTesting(): void {
    this.clearRateLimitCooldown();
    this.onlineCatalogCache = undefined;
  }

  private static createHttpError(
    message: string,
    statusCode?: number,
    rateLimitResetAt?: number,
  ): GitHubHttpError {
    const err = new Error(message) as GitHubHttpError;
    if (statusCode !== undefined) {
      err.statusCode = statusCode;
    }
    if (rateLimitResetAt !== undefined) {
      err.rateLimitResetAt = rateLimitResetAt;
    }
    return err;
  }

  private static getHttpStatusCode(err: unknown): number | undefined {
    if (typeof err === "object" && err !== null && "statusCode" in err) {
      const candidate = (err as { statusCode?: unknown }).statusCode;
      return typeof candidate === "number" ? candidate : undefined;
    }
    return undefined;
  }

  private static async resolveUsableToken(): Promise<ResolvedGitHubToken | undefined> {
    const resolved = await GitHubAuth.getQueryToken();
    if (!resolved || this.rejectedTokens.has(resolved.token)) {
      return undefined;
    }
    return resolved;
  }

  private static isBucketRateLimited(authenticated: boolean): boolean {
    const resetAt = authenticated ? this.authRateLimitResetTime : this.anonRateLimitResetTime;
    return Date.now() < resetAt;
  }

  private static computeRateLimitResetAt(
    headers: Readonly<Record<string, string | string[] | undefined>> | undefined,
  ): number {
    const now = Date.now();
    const rawReset = headers?.["x-ratelimit-reset"];
    const resetVal = Array.isArray(rawReset) ? rawReset[0] : rawReset;
    if (resetVal) {
      const epochSeconds = Number(resetVal);
      if (Number.isFinite(epochSeconds) && epochSeconds > 0) {
        const target = epochSeconds * 1000;
        const bounded = Math.min(
          Math.max(target, now + 1000),
          now + this.MAX_RATE_LIMIT_COOLDOWN_MS,
        );
        return bounded;
      }
    }

    const rawRetryAfter = headers?.["retry-after"];
    const retryAfterVal = Array.isArray(rawRetryAfter) ? rawRetryAfter[0] : rawRetryAfter;
    if (retryAfterVal) {
      const waitSeconds = Number(retryAfterVal);
      if (Number.isFinite(waitSeconds) && waitSeconds > 0) {
        return Math.min(now + waitSeconds * 1000, now + this.MAX_RATE_LIMIT_COOLDOWN_MS);
      }
    }

    return now + this.DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  }

  private static parseNextLinkPath(linkHeader: string | string[] | undefined): string | undefined {
    const raw = Array.isArray(linkHeader) ? linkHeader.join(",") : linkHeader;
    if (!raw) {
      return undefined;
    }
    const parts = raw.split(",");
    for (const part of parts) {
      if (!/;\s*rel="next"/.test(part)) {
        continue;
      }
      const urlMatch = /<([^>]+)>/.exec(part);
      const nextUrl = urlMatch?.[1];
      if (!nextUrl) {
        continue;
      }
      try {
        const parsed = new URL(nextUrl);
        if (parsed.hostname === "api.github.com") {
          return `${parsed.pathname}${parsed.search}`;
        }
      } catch {
        // Ignore invalid Link header URLs.
      }
    }
    return undefined;
  }

  /**
   * Performs an HTTPS GET request to GitHub API, attaching authentication when available
   * and supporting ETag conditional validation (`304 Not Modified`).
   */
  private static async githubApiGetDetailed(
    apiPath: string,
    options?: {
      readonly etag?: string;
      readonly allowUnauthenticatedFallback?: boolean;
    },
  ): Promise<GitHubApiResponse> {
    const resolvedToken = await this.resolveUsableToken();
    const isAuthenticated = Boolean(resolvedToken);

    if (this.isBucketRateLimited(isAuthenticated)) {
      const resetAt = isAuthenticated ? this.authRateLimitResetTime : this.anonRateLimitResetTime;
      throw this.createHttpError("GitHub API rate limit exceeded (cached).", 403, resetAt);
    }

    const headers: Record<string, string> = {
      "User-Agent": this.USER_AGENT,
      Accept: "application/vnd.github.v3+json",
    };
    if (resolvedToken) {
      headers.Authorization = `Bearer ${resolvedToken.token}`;
    }
    if (options?.etag) {
      headers["If-None-Match"] = options.etag;
    }

    const response = await new Promise<{
      readonly statusCode: number;
      readonly body: string;
      readonly headers: Readonly<Record<string, string | string[] | undefined>>;
    }>((resolve, reject) => {
      https
        .get(
          {
            hostname: "api.github.com",
            path: apiPath,
            method: "GET",
            headers,
          },
          (res) => {
            let data = "";
            res.on("data", (chunk: Buffer | string) => {
              data += typeof chunk === "string" ? chunk : chunk.toString("utf-8");
            });
            res.on("end", () => {
              resolve({
                statusCode: res.statusCode ?? 0,
                body: data,
                headers: res.headers as Readonly<Record<string, string | string[] | undefined>>,
              });
            });
          },
        )
        .on("error", (err) => {
          reject(err);
        });
    });

    if (response.statusCode === 304) {
      if (isAuthenticated) {
        this.authRateLimitResetTime = 0;
      } else {
        this.anonRateLimitResetTime = 0;
      }
      const etagHeader = response.headers.etag;
      return {
        statusCode: 304,
        body: "",
        etag: (Array.isArray(etagHeader) ? etagHeader[0] : etagHeader) ?? options?.etag,
      };
    }

    if (response.statusCode >= 200 && response.statusCode < 300) {
      if (isAuthenticated) {
        this.authRateLimitResetTime = 0;
      } else {
        this.anonRateLimitResetTime = 0;
      }
      const etagHeader = response.headers.etag;
      return {
        statusCode: response.statusCode,
        body: response.body,
        etag: Array.isArray(etagHeader) ? etagHeader[0] : etagHeader,
        nextPath: this.parseNextLinkPath(response.headers.link),
      };
    }

    if (
      response.statusCode === 401 &&
      resolvedToken &&
      options?.allowUnauthenticatedFallback !== false
    ) {
      this.rejectedTokens.add(resolvedToken.token);
      if (resolvedToken.source === "config") {
        GitHubAuth.clearTokenIfMatches(resolvedToken.token);
      }
      logger.warn("Token do GitHub rejeitado (401); tentando consulta pública sem autenticação.");
      return this.githubApiGetDetailed(apiPath, {
        ...options,
        allowUnauthenticatedFallback: false,
      });
    }

    const remainingHeader = response.headers["x-ratelimit-remaining"];
    const remaining = Array.isArray(remainingHeader) ? remainingHeader[0] : remainingHeader;
    const isRateLimit =
      response.statusCode === 429 ||
      (response.statusCode === 403 &&
        (remaining === "0" ||
          response.body.toLowerCase().includes("rate limit") ||
          response.headers["retry-after"] !== undefined));

    if (isRateLimit) {
      const resetAt = this.computeRateLimitResetAt(response.headers);
      if (isAuthenticated) {
        this.authRateLimitResetTime = resetAt;
      } else {
        this.anonRateLimitResetTime = resetAt;
      }
      throw this.createHttpError(
        `GitHub API retornou status ${response.statusCode}: ${response.body}`,
        response.statusCode,
        resetAt,
      );
    }

    throw this.createHttpError(
      `GitHub API retornou status ${response.statusCode}: ${response.body}`,
      response.statusCode,
    );
  }

  private static async githubApiGet(apiPath: string): Promise<string> {
    const res = await this.githubApiGetDetailed(apiPath);
    return res.body;
  }

  private static buildRawFileUrl(ref: string, repoRelativePath: string): string {
    const encodedPath = repoRelativePath
      .split("/")
      .filter((segment) => segment.length > 0)
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    return `https://raw.githubusercontent.com/${this.GITHUB_REPO}/${encodeURIComponent(ref)}/${encodedPath}`;
  }

  /**
   * Fetches the manifest file of an online module from GitHub, preferring immutable
   * local cache and `raw.githubusercontent.com` (0 REST API quota).
   */
  public static async fetchOnlineModuleManifest(
    moduleName: string,
  ): Promise<ModuleManifest | undefined> {
    const release = await this.findReleasedModule(moduleName, true);
    if (!release?.releaseTag) return undefined;

    const cachedManifest = OnlineModuleCache.readReleaseManifest<ModuleManifest>(
      this.GITHUB_REPO,
      release.name,
      release.releaseTag,
    );
    if (cachedManifest) {
      return cachedManifest;
    }

    const rawUrl = this.buildRawFileUrl(release.releaseTag, `modules/${release.name}/data7.json`);
    try {
      const rawContent = await this.downloadRawFile(rawUrl);
      const parsed = JSON.parse(rawContent) as ModuleManifest;
      OnlineModuleCache.writeReleaseManifest(
        this.GITHUB_REPO,
        release.name,
        release.releaseTag,
        parsed,
      );
      return parsed;
    } catch (rawErr: unknown) {
      // Fallback to authenticated Contents API only if token is available
      // (supports private repositories without penalizing public repos).
      const token = await this.resolveUsableToken();
      if (token) {
        const apiPath = `/repos/${this.GITHUB_REPO}/contents/modules/${encodeURIComponent(release.name)}/data7.json?ref=${encodeURIComponent(release.releaseTag)}`;
        try {
          const response = await this.githubApiGet(apiPath);
          const json = JSON.parse(response) as { content?: string; encoding?: string };
          if (json.encoding === "base64" && json.content) {
            const decoded = Buffer.from(json.content, "base64").toString("utf-8");
            const parsed = JSON.parse(decoded) as ModuleManifest;
            OnlineModuleCache.writeReleaseManifest(
              this.GITHUB_REPO,
              release.name,
              release.releaseTag,
              parsed,
            );
            return parsed;
          }
        } catch (apiErr: unknown) {
          this.logManifestFetchError(moduleName, apiErr);
          return undefined;
        }
      }
      this.logManifestFetchError(moduleName, rawErr);
      return undefined;
    }
  }

  private static logManifestFetchError(moduleName: string, err: unknown): void {
    const statusCode = this.getHttpStatusCode(err);
    if (statusCode === 404) {
      logger.info(`Módulo online '${moduleName}' não encontrado (404).`);
    } else if (statusCode === 403 || statusCode === 429) {
      logger.warn(
        `GitHub API limite de requisições excedido. Busca do módulo '${moduleName}' ignorada (${statusCode}).`,
      );
    } else {
      logger.error(`Erro ao buscar manifesto online do módulo: ${moduleName}`, err);
    }
  }

  /**
   * Lists public modules with a valid release tag (`<module>-v<version>`).
   */
  public static async listOnlineModules(forceRefresh = false): Promise<string[]> {
    const entries = await this.listOnlineModuleEntries(forceRefresh);
    return entries.map((entry) => entry.name);
  }

  public static async listOnlineModuleEntries(
    forceRefresh = false,
  ): Promise<RepositoryModuleEntry[]> {
    const repo = this.GITHUB_REPO;
    const now = Date.now();

    if (
      !forceRefresh &&
      this.onlineCatalogCache?.repo === repo &&
      now - this.onlineCatalogCache.fetchedAt < this.ONLINE_CATALOG_TTL_MS
    ) {
      return [...this.onlineCatalogCache.entries];
    }

    const diskCached = OnlineModuleCache.readCatalog<RepositoryModuleEntry>(repo);
    if (!forceRefresh && diskCached && now - diskCached.fetchedAt < this.ONLINE_CATALOG_TTL_MS) {
      this.onlineCatalogCache = diskCached;
      return [...diskCached.entries];
    }

    const fallbackCache =
      this.onlineCatalogCache?.repo === repo ? this.onlineCatalogCache : diskCached;

    let currentPath: string | undefined = `/repos/${repo}/releases?per_page=100`;
    let firstPageEtag: string | undefined;
    const latestByModule = new Map<string, RepositoryModuleEntry>();
    let pageCount = 0;

    try {
      while (currentPath && pageCount < this.MAX_RELEASE_PAGES) {
        const res = await this.githubApiGetDetailed(currentPath, {
          etag: pageCount === 0 ? fallbackCache?.etag : undefined,
        });

        if (pageCount === 0 && res.statusCode === 304 && fallbackCache) {
          const refreshed = {
            repo,
            fetchedAt: Date.now(),
            etag: res.etag ?? fallbackCache.etag,
            entries: [...fallbackCache.entries],
          };
          this.onlineCatalogCache = refreshed;
          OnlineModuleCache.writeCatalog(refreshed);
          return [...refreshed.entries];
        }

        if (pageCount === 0) {
          firstPageEtag = res.etag;
        }

        const releases = JSON.parse(res.body) as Array<{ tag_name?: string; draft?: boolean }>;
        for (const release of releases) {
          if (release.draft || typeof release.tag_name !== "string") continue;
          const parsed = this.parseModuleReleaseTag(release.tag_name);
          if (!parsed) continue;
          const existing = latestByModule.get(parsed.name.toLowerCase());
          if (!existing || this.isNewerVersion(parsed.version, existing.version)) {
            latestByModule.set(parsed.name.toLowerCase(), {
              name: parsed.name,
              source: "online",
              version: parsed.version,
              releaseTag: release.tag_name,
            });
          }
        }

        currentPath = res.nextPath;
        pageCount += 1;
      }

      const entries = Array.from(latestByModule.values()).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      const snapshot = {
        repo,
        fetchedAt: Date.now(),
        etag: firstPageEtag,
        entries,
      };
      this.onlineCatalogCache = snapshot;
      OnlineModuleCache.writeCatalog(snapshot);
      return entries;
    } catch (err: unknown) {
      const statusCode = this.getHttpStatusCode(err);
      if (statusCode === 404) {
        logger.info("Nenhuma release pública de módulo encontrada no repositório remoto (404).");
      } else if (statusCode === 403 || statusCode === 429) {
        logger.warn(
          "GitHub API limite de requisições excedido. Usando catálogo online em cache quando disponível.",
        );
      } else {
        logger.error("Erro ao listar releases públicas de módulos.", err);
      }
      if (fallbackCache) {
        this.onlineCatalogCache = fallbackCache;
        return [...fallbackCache.entries];
      }
      return [];
    }
  }

  public static clearOnlineCatalogCache(): void {
    this.onlineCatalogCache = undefined;
    OnlineModuleCache.clearCatalog(this.GITHUB_REPO);
  }

  /**
   * Marks the cached catalog as stale so the next lookup revalidates with GitHub
   * while preserving the stored `ETag` (`304 Not Modified` stays quota-free).
   */
  public static invalidateOnlineCatalogTtl(): void {
    const repo = this.GITHUB_REPO;
    if (this.onlineCatalogCache?.repo === repo) {
      this.onlineCatalogCache = {
        ...this.onlineCatalogCache,
        fetchedAt: 0,
      };
    }
    const diskCached = OnlineModuleCache.readCatalog<RepositoryModuleEntry>(repo);
    if (diskCached) {
      OnlineModuleCache.writeCatalog({
        ...diskCached,
        fetchedAt: 0,
      });
    }
  }

  /**
   * Returns metadata of the latest released online version for `moduleName`.
   */
  public static async getOnlineReleaseInfo(
    moduleName: string,
  ): Promise<RepositoryModuleEntry | undefined> {
    return this.findReleasedModule(moduleName);
  }

  /**
   * Reads the root `README.md` / `readme.md` from a local private module directory.
   */
  public static readLocalModuleReadme(dirPath: string): string | undefined {
    for (const candidate of ["README.md", "readme.md"]) {
      const fullPath = path.join(dirPath, candidate);
      if (!fs.existsSync(fullPath)) {
        continue;
      }
      try {
        if (fs.statSync(fullPath).isFile()) {
          return fs.readFileSync(fullPath, "utf-8");
        }
      } catch {
        // Ignore unreadable README files.
      }
    }
    return undefined;
  }

  /**
   * Fetches the root `README.md` (or `readme.md`) of an online module release,
   * using immutable per-release cache and `raw.githubusercontent.com` (0 REST API quota).
   */
  public static async fetchOnlineModuleReadme(
    moduleName: string,
    preResolvedEntry?: RepositoryModuleEntry,
  ): Promise<string | undefined> {
    const release = preResolvedEntry ?? (await this.findReleasedModule(moduleName, true));
    if (!release?.releaseTag) {
      return undefined;
    }

    const repo = this.GITHUB_REPO;
    const cached = OnlineModuleCache.readReleaseReadme(repo, release.name, release.releaseTag);
    if (cached !== undefined) {
      return cached.found ? cached.content : undefined;
    }

    for (const candidate of ["README.md", "readme.md"]) {
      try {
        const content = await this.downloadRawRepoFile(
          release.releaseTag,
          `modules/${release.name}/${candidate}`,
        );
        OnlineModuleCache.writeReleaseReadme(repo, release.name, release.releaseTag, content);
        return content;
      } catch (err: unknown) {
        const statusCode = this.getHttpStatusCode(err);
        if (statusCode === 404) {
          continue;
        }
        return undefined;
      }
    }

    // Both `README.md` and `readme.md` returned 404: cache negative result for this immutable tag.
    OnlineModuleCache.writeReleaseReadme(repo, release.name, release.releaseTag, undefined);
    return undefined;
  }

  /**
   * Lists available local and/or online modules enriched with their root `README.md`
   * contract content (loaded concurrently and cached immutably per release).
   */
  public static async listAvailableModulesWithReadme(options?: {
    readonly forceRefresh?: boolean;
    readonly source?: "all" | "local" | "online";
    readonly includeReadme?: boolean;
  }): Promise<RepositoryModuleWithReadme[]> {
    const sourceFilter = options?.source ?? "all";
    const includeReadme = options?.includeReadme !== false;
    const results: RepositoryModuleWithReadme[] = [];

    if (sourceFilter !== "online") {
      const localEntries = this.listLocalPrivateModules();
      const localBaseDir = includeReadme ? this.getLocalPrivateModulesPath() : "";
      for (const entry of localEntries) {
        let readme: string | undefined;
        if (includeReadme) {
          const dir = this.findLocalPrivateModuleDir(localBaseDir, entry.name);
          readme = dir ? this.readLocalModuleReadme(dir) : undefined;
        }
        results.push({
          ...entry,
          hasReadme: readme !== undefined && readme.trim() !== "",
          readme,
        });
      }
    }

    if (sourceFilter !== "local") {
      const onlineEntries = await this.listOnlineModuleEntries(Boolean(options?.forceRefresh));
      if (!includeReadme || onlineEntries.length === 0) {
        for (const entry of onlineEntries) {
          results.push({ ...entry, hasReadme: false });
        }
      } else {
        const enriched: Array<RepositoryModuleWithReadme | undefined> = Array.from(
          { length: onlineEntries.length },
          () => undefined,
        );
        let nextIndex = 0;

        const worker = async (): Promise<void> => {
          while (nextIndex < onlineEntries.length) {
            const idx = nextIndex;
            nextIndex += 1;
            const entry = onlineEntries[idx];
            if (!entry) continue;
            const readme = await this.fetchOnlineModuleReadme(entry.name, entry);
            enriched[idx] = {
              ...entry,
              hasReadme: readme !== undefined && readme.trim() !== "",
              readme,
            };
          }
        };

        const workerCount = Math.min(this.MAX_RAW_DOWNLOAD_CONCURRENCY, onlineEntries.length);
        await Promise.all(Array.from({ length: workerCount }, () => worker()));

        for (const entry of enriched) {
          if (entry) {
            results.push(entry);
          }
        }
      }
    }

    return results;
  }

  /**
   * Fetches all files for an online module using:
   * 1. Immutable per-release local cache (0 API calls)
   * 2. Single `git/trees/{tag}?recursive=1` call + bounded `raw.githubusercontent.com` downloads
   * 3. Recursive `/contents` fallback only when the repository tree is truncated
   */
  public static async fetchOnlineModuleFiles(
    moduleName: string,
  ): Promise<Array<{ path: string; content: string }> | undefined> {
    const release = await this.findReleasedModule(moduleName, true);
    if (!release?.releaseTag) {
      logger.info(`Módulo online '${moduleName}' não possui release válida.`);
      return undefined;
    }

    const cachedFiles = OnlineModuleCache.readReleaseFiles(
      this.GITHUB_REPO,
      release.name,
      release.releaseTag,
    );
    if (cachedFiles) {
      return cachedFiles;
    }

    try {
      const treeFiles = await this.fetchOnlineFilesViaGitTree(release.name, release.releaseTag);
      const files =
        treeFiles ??
        (await this.fetchOnlineDirectoryFiles(
          `/repos/${this.GITHUB_REPO}/contents/modules/${encodeURIComponent(release.name)}?ref=${encodeURIComponent(release.releaseTag)}`,
          "",
          release.releaseTag,
        ));

      if (files.length > 0) {
        OnlineModuleCache.writeReleaseFiles(
          this.GITHUB_REPO,
          release.name,
          release.releaseTag,
          files,
        );
      }
      return files;
    } catch (err: unknown) {
      const statusCode = this.getHttpStatusCode(err);
      if (statusCode === 404) {
        logger.info(`Arquivos do módulo online '${moduleName}' não encontrados (404).`);
      } else if (statusCode === 403 || statusCode === 429) {
        logger.warn(
          `GitHub API limite de requisições excedido. Busca de arquivos do módulo '${moduleName}' ignorada (${statusCode}).`,
        );
      } else {
        logger.error(`Erro ao buscar arquivos do módulo online: ${moduleName}`, err);
      }
    }
    return undefined;
  }

  private static async fetchOnlineFilesViaGitTree(
    moduleName: string,
    releaseTag: string,
  ): Promise<Array<{ path: string; content: string }> | undefined> {
    const apiPath = `/repos/${this.GITHUB_REPO}/git/trees/${encodeURIComponent(releaseTag)}?recursive=1`;
    const response = await this.githubApiGet(apiPath);
    const treePayload = JSON.parse(response) as GitTreeResponse;

    if (treePayload.truncated || !Array.isArray(treePayload.tree)) {
      return undefined;
    }

    const modulePrefix = `modules/${moduleName}/`;
    const targets: Array<{ readonly relativePath: string; readonly repoPath: string }> = [];
    for (const entry of treePayload.tree) {
      if (entry.type !== "blob" || typeof entry.path !== "string") {
        continue;
      }
      if (!entry.path.startsWith(modulePrefix)) {
        continue;
      }
      const relativePath = entry.path.slice(modulePrefix.length);
      if (!relativePath || this.hasUnsafeRelativeSegment(relativePath)) {
        continue;
      }
      targets.push({ relativePath, repoPath: entry.path });
    }

    if (targets.length === 0) {
      return [];
    }

    return this.downloadTargetsWithConcurrency(targets, releaseTag);
  }

  private static hasUnsafeRelativeSegment(relativePath: string): boolean {
    const normalized = relativePath.replace(/\\/g, "/");
    return normalized
      .split("/")
      .some((segment) => segment === "" || segment === "." || segment === "..");
  }

  private static async downloadTargetsWithConcurrency(
    targets: ReadonlyArray<{ readonly relativePath: string; readonly repoPath: string }>,
    ref: string,
  ): Promise<Array<{ path: string; content: string }>> {
    const results: Array<{ path: string; content: string } | undefined> = Array.from(
      { length: targets.length },
      () => undefined,
    );
    let nextIndex = 0;

    const worker = async (): Promise<void> => {
      while (nextIndex < targets.length) {
        const currentIndex = nextIndex;
        nextIndex += 1;
        const target = targets[currentIndex];
        if (!target) {
          continue;
        }
        const content = await this.downloadRawRepoFile(ref, target.repoPath);
        results[currentIndex] = { path: target.relativePath, content };
      }
    };

    const workerCount = Math.min(this.MAX_RAW_DOWNLOAD_CONCURRENCY, targets.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    const downloaded: Array<{ path: string; content: string }> = [];
    for (const entry of results) {
      if (entry) {
        downloaded.push(entry);
      }
    }
    return downloaded;
  }

  private static async downloadRawRepoFile(ref: string, repoPath: string): Promise<string> {
    const rawUrl = this.buildRawFileUrl(ref, repoPath);
    try {
      return await this.downloadRawFile(rawUrl);
    } catch (rawErr: unknown) {
      const token = await this.resolveUsableToken();
      if (token) {
        return this.downloadRawFile(rawUrl, { Authorization: `Bearer ${token.token}` });
      }
      throw rawErr;
    }
  }

  private static async fetchOnlineDirectoryFiles(
    apiPath: string,
    relativeBase: string,
    ref: string,
  ): Promise<Array<{ path: string; content: string }>> {
    const response = await this.githubApiGet(apiPath);
    const items = JSON.parse(response) as Array<{
      name: string;
      path: string;
      type: string;
      download_url?: string;
      url?: string;
    }>;

    const files: Array<{ path: string; content: string }> = [];
    for (const item of items) {
      const relativePath = relativeBase ? `${relativeBase}/${item.name}` : item.name;
      if (item.type === "file" && item.download_url) {
        const content = await this.downloadRawFile(item.download_url);
        files.push({ path: relativePath, content });
        continue;
      }
      if (item.type === "dir" && item.url) {
        files.push(
          ...(await this.fetchOnlineDirectoryFiles(
            `/repos/${this.GITHUB_REPO}/contents/${item.path}?ref=${encodeURIComponent(ref)}`,
            relativePath,
            ref,
          )),
        );
      }
    }
    return files;
  }

  private static async findReleasedModule(
    moduleName: string,
    refreshIfMissing = false,
  ): Promise<RepositoryModuleEntry | undefined> {
    const expected = moduleName.toLowerCase();
    const entries = await this.listOnlineModuleEntries();
    const found = entries.find((entry) => entry.name.toLowerCase() === expected);
    if (found || !refreshIfMissing) {
      return found;
    }
    const refreshed = await this.listOnlineModuleEntries(true);
    return refreshed.find((entry) => entry.name.toLowerCase() === expected);
  }

  private static parseModuleReleaseTag(
    tagName: string,
  ): { name: string; version: string } | undefined {
    const match = /^(?<name>[a-z0-9_.-]+)-v(?<version>\d+(?:\.\d+){1,3})$/i.exec(tagName);
    if (!match?.groups) return undefined;
    const name = match.groups.name ?? "";
    const version = match.groups.version;
    if (!name || !version) return undefined;
    return { name, version };
  }

  private static isNewerVersion(available: string, current: string): boolean {
    const p1 = available.split(".").map((part) => Number(part));
    const p2 = current.split(".").map((part) => Number(part));
    for (let i = 0; i < Math.max(p1.length, p2.length); i++) {
      const v1 = Number.isFinite(p1[i]) ? (p1[i] as number) : 0;
      const v2 = Number.isFinite(p2[i]) ? (p2[i] as number) : 0;
      if (v1 > v2) return true;
      if (v1 < v2) return false;
    }
    return false;
  }

  private static downloadRawFile(
    url: string,
    extraHeaders?: Record<string, string>,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      https
        .get(
          url,
          { headers: { "User-Agent": this.USER_AGENT, ...(extraHeaders ?? {}) } },
          (res) => {
            let data = "";
            res.on("data", (chunk: Buffer | string) => {
              data += typeof chunk === "string" ? chunk : chunk.toString("utf-8");
            });
            res.on("end", () => {
              if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
                resolve(data);
              } else {
                reject(
                  this.createHttpError(
                    `Erro ao baixar arquivo: status ${res.statusCode}`,
                    res.statusCode,
                  ),
                );
              }
            });
          },
        )
        .on("error", (err) => {
          reject(err);
        });
    });
  }
}
