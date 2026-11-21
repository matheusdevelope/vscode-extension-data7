import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { safeJoinInside } from "../utils/path-safety";

/**
 * Persistent cache entry for the online module catalog.
 */
export interface CachedOnlineCatalog<TEntry> {
  readonly repo: string;
  readonly fetchedAt: number;
  readonly etag?: string;
  readonly entries: readonly TEntry[];
}

/**
 * Represents a cached online module file relative to the module root.
 */
export interface CachedOnlineFile {
  readonly path: string;
  readonly content: string;
}

/**
 * Cached README lookup result for an immutable release tag (allows negative caching
 * for legacy modules published without a root README.md).
 */
export interface CachedReleaseReadme {
  readonly found: boolean;
  readonly content?: string;
}

interface ReleaseCacheMetadata {
  readonly repo: string;
  readonly moduleName: string;
  readonly releaseTag: string;
  readonly fetchedAt: number;
  readonly files: readonly string[];
}

/**
 * Persistent, EPERM-safe disk cache for GitHub online module catalogs and
 * immutable per-release module snapshots (`<module>-v<version>`).
 */
export class OnlineModuleCache {
  private static customBaseDir: string | undefined;

  /**
   * Overrides the cache directory root (intended for isolated unit tests).
   */
  public static setBaseDirForTesting(dir: string | undefined): void {
    this.customBaseDir = dir;
  }

  /**
   * Resolves the active root directory for persistent module caches.
   */
  public static getBaseDir(): string {
    if (this.customBaseDir) {
      return this.customBaseDir;
    }
    if (process.env.DATA7_CACHE_DIR && process.env.DATA7_CACHE_DIR.trim() !== "") {
      return process.env.DATA7_CACHE_DIR;
    }
    return path.join(os.homedir(), ".data7", "cache");
  }

  /**
   * Reads a cached online catalog for `repo` if present and structurally valid.
   */
  public static readCatalog<TEntry>(repo: string): CachedOnlineCatalog<TEntry> | undefined {
    try {
      const filePath = this.getCatalogFilePath(repo);
      if (!fs.existsSync(filePath)) {
        return undefined;
      }
      const raw = fs.readFileSync(filePath, "utf-8");
      const parsed = JSON.parse(raw) as unknown;
      if (!this.isCatalogPayload<TEntry>(parsed, repo)) {
        return undefined;
      }
      return parsed;
    } catch {
      return undefined;
    }
  }

  /**
   * Persists the online catalog (including optional ETag) atomically where possible.
   */
  public static writeCatalog<TEntry>(catalog: CachedOnlineCatalog<TEntry>): void {
    try {
      const filePath = this.getCatalogFilePath(catalog.repo);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(catalog), "utf-8");
    } catch {
      // Cache persistence is best-effort; ignore sandbox/EPERM errors.
    }
  }

  /**
   * Clears cached catalog files (for a specific repo, or all cached catalogs).
   */
  public static clearCatalog(repo?: string): void {
    try {
      if (repo) {
        const filePath = this.getCatalogFilePath(repo);
        if (fs.existsSync(filePath)) {
          fs.rmSync(filePath, { force: true });
        }
        return;
      }
      const catalogDir = safeJoinInside(this.getBaseDir(), "catalogs");
      if (fs.existsSync(catalogDir)) {
        fs.rmSync(catalogDir, { recursive: true, force: true });
      }
    } catch {
      // Best-effort cache cleanup.
    }
  }

  /**
   * Reads a cached `data7.json` manifest for an immutable release tag.
   */
  public static readReleaseManifest<TManifest extends object>(
    repo: string,
    moduleName: string,
    releaseTag: string,
  ): TManifest | undefined {
    try {
      const releaseDir = this.getReleaseDir(repo, moduleName, releaseTag);
      const manifestPath = safeJoinInside(releaseDir, "_manifest.json");
      if (fs.existsSync(manifestPath)) {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as unknown;
        if (this.isManifestObject<TManifest>(parsed)) {
          return parsed;
        }
      }

      // Fall back to `data7.json` stored inside `_files` if full snapshot exists.
      const snapshotManifest = safeJoinInside(releaseDir, "_files", "data7.json");
      if (fs.existsSync(snapshotManifest)) {
        const parsed = JSON.parse(fs.readFileSync(snapshotManifest, "utf-8")) as unknown;
        if (this.isManifestObject<TManifest>(parsed)) {
          return parsed;
        }
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Caches the parsed `data7.json` manifest for an immutable release tag.
   */
  public static writeReleaseManifest<TManifest extends object>(
    repo: string,
    moduleName: string,
    releaseTag: string,
    manifest: TManifest,
  ): void {
    try {
      const releaseDir = this.getReleaseDir(repo, moduleName, releaseTag);
      const manifestPath = safeJoinInside(releaseDir, "_manifest.json");
      fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
      fs.writeFileSync(manifestPath, JSON.stringify(manifest), "utf-8");
    } catch {
      // Best-effort cache write.
    }
  }

  /**
   * Reads a complete cached file set for an immutable release tag, or returns
   * `undefined` if any tracked file is missing or corrupt.
   */
  public static readReleaseFiles(
    repo: string,
    moduleName: string,
    releaseTag: string,
  ): CachedOnlineFile[] | undefined {
    try {
      const releaseDir = this.getReleaseDir(repo, moduleName, releaseTag);
      const metaPath = safeJoinInside(releaseDir, "_meta.json");
      if (!fs.existsSync(metaPath)) {
        return undefined;
      }
      const rawMeta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as unknown;
      if (!this.isReleaseMetadata(rawMeta, repo, moduleName, releaseTag)) {
        return undefined;
      }
      if (rawMeta.files.length === 0) {
        return undefined;
      }

      const filesRoot = safeJoinInside(releaseDir, "_files");
      const loaded: CachedOnlineFile[] = [];
      for (const relPath of rawMeta.files) {
        const diskPath = safeJoinInside(filesRoot, relPath);
        if (!fs.existsSync(diskPath)) {
          return undefined;
        }
        const content = fs.readFileSync(diskPath, "utf-8");
        loaded.push({ path: relPath, content });
      }
      return loaded;
    } catch {
      return undefined;
    }
  }

  /**
   * Persists a complete file snapshot for an immutable release tag.
   * Also refreshes `_manifest.json` when `data7.json` is part of `files`.
   */
  public static writeReleaseFiles(
    repo: string,
    moduleName: string,
    releaseTag: string,
    files: readonly CachedOnlineFile[],
  ): void {
    if (files.length === 0) {
      return;
    }
    try {
      const releaseDir = this.getReleaseDir(repo, moduleName, releaseTag);
      const filesRoot = safeJoinInside(releaseDir, "_files");
      const metaPath = safeJoinInside(releaseDir, "_meta.json");

      // Write files into `_files` first, then commit `_meta.json` last so partial
      // interrupted writes are never treated as a valid cache hit.
      const trackedPaths: string[] = [];
      for (const file of files) {
        const normalizedRel = file.path.replace(/\\/g, "/");
        const destPath = safeJoinInside(filesRoot, normalizedRel);
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, file.content, "utf-8");
        trackedPaths.push(normalizedRel);

        if (normalizedRel.toLowerCase() === "data7.json") {
          try {
            const parsed = JSON.parse(file.content) as unknown;
            if (this.isManifestObject<Record<string, unknown>>(parsed)) {
              const manifestPath = safeJoinInside(releaseDir, "_manifest.json");
              fs.writeFileSync(manifestPath, JSON.stringify(parsed), "utf-8");
            }
          } catch {
            // Ignore malformed JSON manifest during cache save.
          }
        }
        if (normalizedRel.toLowerCase() === "readme.md") {
          const readmePayload: CachedReleaseReadme = { found: true, content: file.content };
          const readmeCachePath = safeJoinInside(releaseDir, "_readme.json");
          fs.writeFileSync(readmeCachePath, JSON.stringify(readmePayload), "utf-8");
        }
      }

      const metadata: ReleaseCacheMetadata = {
        repo,
        moduleName,
        releaseTag,
        fetchedAt: Date.now(),
        files: trackedPaths,
      };
      fs.mkdirSync(releaseDir, { recursive: true });
      fs.writeFileSync(metaPath, JSON.stringify(metadata), "utf-8");
    } catch {
      // Best-effort cache write.
    }
  }

  /**
   * Reads a cached README lookup result for an immutable release tag, falling
   * back to `_files/README.md` / `_files/readme.md` when a full snapshot exists.
   */
  public static readReleaseReadme(
    repo: string,
    moduleName: string,
    releaseTag: string,
  ): CachedReleaseReadme | undefined {
    try {
      const releaseDir = this.getReleaseDir(repo, moduleName, releaseTag);
      const readmeCachePath = safeJoinInside(releaseDir, "_readme.json");
      if (fs.existsSync(readmeCachePath)) {
        const parsed = JSON.parse(fs.readFileSync(readmeCachePath, "utf-8")) as unknown;
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          const candidate = parsed as Record<string, unknown>;
          if (typeof candidate.found === "boolean") {
            return {
              found: candidate.found,
              content: typeof candidate.content === "string" ? candidate.content : undefined,
            };
          }
        }
      }

      for (const relName of ["README.md", "readme.md"]) {
        const snapshotReadme = safeJoinInside(releaseDir, "_files", relName);
        if (fs.existsSync(snapshotReadme)) {
          return {
            found: true,
            content: fs.readFileSync(snapshotReadme, "utf-8"),
          };
        }
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Persists a README lookup result (or negative hit when `content` is undefined)
   * for an immutable release tag.
   */
  public static writeReleaseReadme(
    repo: string,
    moduleName: string,
    releaseTag: string,
    content: string | undefined,
  ): void {
    try {
      const releaseDir = this.getReleaseDir(repo, moduleName, releaseTag);
      const readmeCachePath = safeJoinInside(releaseDir, "_readme.json");
      fs.mkdirSync(path.dirname(readmeCachePath), { recursive: true });
      const payload: CachedReleaseReadme =
        content !== undefined ? { found: true, content } : { found: false };
      fs.writeFileSync(readmeCachePath, JSON.stringify(payload), "utf-8");
    } catch {
      // Best-effort cache write.
    }
  }

  private static getCatalogFilePath(repo: string): string {
    const slug = this.toKeySegment(repo);
    return safeJoinInside(this.getBaseDir(), "catalogs", `${slug}.json`);
  }

  private static getReleaseDir(repo: string, moduleName: string, releaseTag: string): string {
    return safeJoinInside(
      this.getBaseDir(),
      "releases",
      this.toKeySegment(repo),
      this.toKeySegment(moduleName),
      this.toKeySegment(releaseTag),
    );
  }

  private static toKeySegment(raw: string): string {
    const cleanPrefix = raw.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 48) || "item";
    const hash = createHash("sha256").update(raw).digest("hex").slice(0, 12);
    return `${cleanPrefix}-${hash}`;
  }

  private static isCatalogPayload<TEntry>(
    value: unknown,
    expectedRepo: string,
  ): value is CachedOnlineCatalog<TEntry> {
    if (typeof value !== "object" || value === null) {
      return false;
    }
    const candidate = value as Record<string, unknown>;
    return (
      candidate.repo === expectedRepo &&
      typeof candidate.fetchedAt === "number" &&
      Number.isFinite(candidate.fetchedAt) &&
      (candidate.etag === undefined || typeof candidate.etag === "string") &&
      Array.isArray(candidate.entries)
    );
  }

  private static isReleaseMetadata(
    value: unknown,
    expectedRepo: string,
    expectedModule: string,
    expectedTag: string,
  ): value is ReleaseCacheMetadata {
    if (typeof value !== "object" || value === null) {
      return false;
    }
    const candidate = value as Record<string, unknown>;
    return (
      candidate.repo === expectedRepo &&
      candidate.moduleName === expectedModule &&
      candidate.releaseTag === expectedTag &&
      typeof candidate.fetchedAt === "number" &&
      Array.isArray(candidate.files) &&
      candidate.files.every((entry) => typeof entry === "string")
    );
  }

  private static isManifestObject<TManifest extends object>(value: unknown): value is TManifest {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
}
