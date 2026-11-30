import "../_setup/global-hooks";
import { describe, test, beforeEach, afterEach, mock } from "node:test";
import { strict as assert } from "node:assert";
import * as fs from "fs";
import type * as httpsTypes from "https";
import * as path from "path";
import type { ClientRequest, IncomingMessage } from "http";
import { GitHubAuth } from "../../modules/github-auth";
import { OnlineModuleCache } from "../../modules/online-module-cache";
import { RepositoryQueryService } from "../../modules/repository-query-service";

// Use CJS `require("https")` so `mock.method` patches the exact object imported by runtime code.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const httpsRuntime = require("https") as typeof httpsTypes;

interface RecordedHttpsRequest {
  readonly urlOrOptions: string | httpsTypes.RequestOptions;
  readonly hostname: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
}

interface MockHttpsResponse {
  readonly statusCode: number;
  readonly body: string;
  readonly headers?: Readonly<Record<string, string | undefined>>;
}

type MockResponder = (req: RecordedHttpsRequest) => MockHttpsResponse;

function normalizeRequest(
  urlOrOptions: string | URL | httpsTypes.RequestOptions,
): RecordedHttpsRequest {
  if (typeof urlOrOptions === "string") {
    const parsed = new URL(urlOrOptions);
    return {
      urlOrOptions,
      hostname: parsed.hostname,
      path: `${parsed.pathname}${parsed.search}`,
      headers: {},
    };
  }
  if (urlOrOptions instanceof URL) {
    return {
      urlOrOptions: urlOrOptions.toString(),
      hostname: urlOrOptions.hostname,
      path: `${urlOrOptions.pathname}${urlOrOptions.search}`,
      headers: {},
    };
  }
  const rawHeaders = urlOrOptions.headers ?? {};
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (typeof v === "string") {
      headers[k.toLowerCase()] = v;
    } else if (Array.isArray(v)) {
      headers[k.toLowerCase()] = v.join(", ");
    } else if (typeof v === "number") {
      headers[k.toLowerCase()] = String(v);
    }
  }
  return {
    urlOrOptions,
    hostname: String(urlOrOptions.hostname ?? ""),
    path: String(urlOrOptions.path ?? ""),
    headers,
  };
}

function installHttpsGetMock(responder: MockResponder, recorded: RecordedHttpsRequest[]): void {
  const httpsAny = httpsRuntime as unknown as {
    get: (
      url: string | URL | httpsTypes.RequestOptions,
      optionsOrCb: httpsTypes.RequestOptions | ((res: IncomingMessage) => void),
      cb?: (res: IncomingMessage) => void,
    ) => ClientRequest;
  };

  mock.method(
    httpsAny,
    "get",
    (
      urlOrOptions: string | URL | httpsTypes.RequestOptions,
      optionsOrCb: httpsTypes.RequestOptions | ((res: IncomingMessage) => void),
      maybeCb?: (res: IncomingMessage) => void,
    ): ClientRequest => {
      const callback = typeof optionsOrCb === "function" ? optionsOrCb : maybeCb;
      const reqInfo = normalizeRequest(urlOrOptions);
      if (typeof optionsOrCb === "object" && optionsOrCb !== null && optionsOrCb.headers) {
        const extra: Record<string, string> = { ...reqInfo.headers };
        for (const [k, v] of Object.entries(optionsOrCb.headers)) {
          if (typeof v === "string") {
            extra[k.toLowerCase()] = v;
          }
        }
        recorded.push({ ...reqInfo, headers: extra });
      } else {
        recorded.push(reqInfo);
      }

      const lastRecorded = recorded[recorded.length - 1] ?? reqInfo;
      const mockResPayload = responder(lastRecorded);
      const handlers: Record<string, Array<(arg?: unknown) => void>> = {};

      const mockIncoming = {
        statusCode: mockResPayload.statusCode,
        headers: mockResPayload.headers ?? {},
        on(event: string, fn: (arg?: unknown) => void) {
          const list = handlers[event] ?? [];
          list.push(fn);
          handlers[event] = list;
          return this;
        },
      } as unknown as IncomingMessage;

      const reqHandlers: Record<string, Array<(arg?: unknown) => void>> = {};
      const mockClientRequest = {
        on(event: string, fn: (arg?: unknown) => void) {
          const list = reqHandlers[event] ?? [];
          list.push(fn);
          reqHandlers[event] = list;
          return this;
        },
      } as unknown as ClientRequest;

      queueMicrotask(() => {
        if (callback) {
          callback(mockIncoming);
        }
        if (mockResPayload.body) {
          for (const fn of handlers.data ?? []) {
            fn(Buffer.from(mockResPayload.body, "utf-8"));
          }
        }
        for (const fn of handlers.end ?? []) {
          fn();
        }
      });

      return mockClientRequest;
    },
  );
}

describe("RepositoryQueryService", () => {
  let tempCacheDir: string;

  beforeEach(() => {
    const scratchRoot = path.resolve(__dirname, "..", "..", "..", "..", "..", "scratch");
    fs.mkdirSync(scratchRoot, { recursive: true });
    tempCacheDir = fs.mkdtempSync(path.join(scratchRoot, "test-online-cache-"));
    OnlineModuleCache.setBaseDirForTesting(tempCacheDir);
    RepositoryQueryService.resetStateForTesting();
    GitHubAuth.setExternalTokenResolver(undefined);
  });

  afterEach(() => {
    mock.restoreAll();
    GitHubAuth.setExternalTokenResolver(undefined);
    RepositoryQueryService.resetStateForTesting();
    OnlineModuleCache.setBaseDirForTesting(undefined);
    if (fs.existsSync(tempCacheDir)) {
      fs.rmSync(tempCacheDir, { recursive: true, force: true });
    }
  });

  test("attaches stored or external GitHub token and retries anonymously on 401", async () => {
    mock.method(GitHubAuth, "getStoredToken", () => undefined);
    GitHubAuth.setExternalTokenResolver(async () => "expired-session-token");

    const requests: RecordedHttpsRequest[] = [];
    installHttpsGetMock((req) => {
      if (req.headers.authorization === "Bearer expired-session-token") {
        return { statusCode: 401, body: JSON.stringify({ message: "Bad credentials" }) };
      }
      return {
        statusCode: 200,
        body: JSON.stringify([{ tag_name: "core_json-v1.2.0", draft: false }]),
      };
    }, requests);

    const entries = await RepositoryQueryService.listOnlineModuleEntries(true);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.name, "core_json");
    assert.equal(requests.length, 2);
    assert.equal(requests[0]?.headers.authorization, "Bearer expired-session-token");
    assert.equal(requests[1]?.headers.authorization, undefined);
  });

  test("respects x-ratelimit-reset and allows authenticated queries to bypass anon cooldown", async () => {
    let token: string | undefined;
    mock.method(GitHubAuth, "getStoredToken", () => token);

    const requests: RecordedHttpsRequest[] = [];
    const futureResetEpoch = Math.floor((Date.now() + 120_000) / 1000);
    installHttpsGetMock((req) => {
      if (!req.headers.authorization) {
        return {
          statusCode: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(futureResetEpoch),
          },
          body: JSON.stringify({ message: "API rate limit exceeded" }),
        };
      }
      return {
        statusCode: 200,
        body: JSON.stringify([{ tag_name: "core_ui-v2.0.0", draft: false }]),
      };
    }, requests);

    // 1. Unauthenticated request hits 403 and enters anon cooldown
    const first = await RepositoryQueryService.listOnlineModuleEntries(true);
    assert.equal(first.length, 0);
    assert.equal(requests.length, 1);

    // 2. Subsequent unauthenticated request is short-circuited by cooldown (0 network calls)
    const second = await RepositoryQueryService.listOnlineModuleEntries(true);
    assert.equal(second.length, 0);
    assert.equal(requests.length, 1);

    // 3. Connecting an account bypasses anon cooldown immediately and succeeds
    token = "valid-user-token";
    const third = await RepositoryQueryService.listOnlineModuleEntries(true);
    assert.equal(third.length, 1);
    assert.equal(third[0]?.name, "core_ui");
    assert.equal(requests.length, 2);
    assert.equal(requests[1]?.headers.authorization, "Bearer valid-user-token");
  });

  test("follows Link pagination and revalidates catalog via ETag 304 Not Modified", async () => {
    mock.method(GitHubAuth, "getStoredToken", () => "valid-token");

    const requests: RecordedHttpsRequest[] = [];
    installHttpsGetMock((req) => {
      if (req.headers["if-none-match"] === '"etag-page-1"') {
        return { statusCode: 304, body: "", headers: { etag: '"etag-page-1"' } };
      }
      if (req.path.includes("page=2")) {
        return {
          statusCode: 200,
          body: JSON.stringify([
            { tag_name: "mod_b-v1.0.0", draft: false },
            { tag_name: "mod_a-v1.1.0", draft: false },
          ]),
        };
      }
      return {
        statusCode: 200,
        headers: {
          etag: '"etag-page-1"',
          link: '<https://api.github.com/repos/matheusdevelope/data7-modules/releases?per_page=100&page=2>; rel="next"',
        },
        body: JSON.stringify([
          { tag_name: "mod_a-v1.0.0", draft: false },
          { tag_name: "mod_draft-v0.1.0", draft: true },
        ]),
      };
    }, requests);

    const first = await RepositoryQueryService.listOnlineModuleEntries(true);
    assert.deepEqual(
      first.map((entry) => `${entry.name}@${entry.version}`),
      ["mod_a@1.1.0", "mod_b@1.0.0"],
    );
    assert.equal(requests.length, 2);

    // Simulate process restart (in-memory cache cleared, disk cache preserved) -> serves within TTL with 0 HTTP requests
    RepositoryQueryService.resetStateForTesting();
    const fromDisk = await RepositoryQueryService.listOnlineModuleEntries(false);
    assert.deepEqual(
      fromDisk.map((entry) => `${entry.name}@${entry.version}`),
      ["mod_a@1.1.0", "mod_b@1.0.0"],
    );
    assert.equal(requests.length, 2);

    // Force refresh sends If-None-Match and handles 304 cleanly
    const refreshed = await RepositoryQueryService.listOnlineModuleEntries(true);
    assert.equal(refreshed.length, 2);
    assert.equal(requests.length, 3);
    assert.equal(requests[2]?.headers["if-none-match"], '"etag-page-1"');
  });

  test("fetches manifest via raw.githubusercontent.com and files via single git/trees call with immutable disk cache", async () => {
    mock.method(GitHubAuth, "getStoredToken", () => "valid-token");

    const requests: RecordedHttpsRequest[] = [];
    installHttpsGetMock((req) => {
      if (req.hostname === "api.github.com" && req.path.includes("/releases?")) {
        return {
          statusCode: 200,
          body: JSON.stringify([{ tag_name: "core_net-v1.4.0", draft: false }]),
        };
      }
      if (req.hostname === "api.github.com" && req.path.includes("/git/trees/core_net-v1.4.0")) {
        return {
          statusCode: 200,
          body: JSON.stringify({
            truncated: false,
            tree: [
              { path: "modules/core_net/src", type: "tree" },
              { path: "modules/core_net/data7.json", type: "blob" },
              { path: "modules/core_net/README.md", type: "blob" },
              { path: "modules/core_net/src/http/client.bas", type: "blob" },
              { path: "modules/other_mod/ignored.bas", type: "blob" },
              { path: "modules/core_net/../escape.bas", type: "blob" },
            ],
          }),
        };
      }
      if (req.hostname === "raw.githubusercontent.com") {
        if (req.path.endsWith("/modules/core_net/data7.json")) {
          return {
            statusCode: 200,
            body: JSON.stringify({ nome: "core_net", version: "1.4.0", dependencies: {} }),
          };
        }
        if (req.path.endsWith("/modules/core_net/README.md")) {
          return { statusCode: 200, body: "# core_net" };
        }
        if (req.path.endsWith("/modules/core_net/src/http/client.bas")) {
          return { statusCode: 200, body: "Namespace mod_client\nEnd Namespace" };
        }
      }
      return { statusCode: 404, body: "Not found" };
    }, requests);

    // 1. Fetch manifest: 1 releases call + 1 raw.githubusercontent.com call (0 contents API calls!)
    const manifest = await RepositoryQueryService.fetchOnlineModuleManifest("core_net");
    assert.equal(manifest?.nome, "core_net");
    assert.equal(manifest?.version, "1.4.0");
    const contentsCalls = requests.filter((r) => r.path.includes("/contents/"));
    assert.equal(contentsCalls.length, 0);

    // 2. Fetch full files: 1 git/trees call + 3 raw calls (uses cached releases catalog)
    const files = await RepositoryQueryService.fetchOnlineModuleFiles("core_net");
    assert.ok(files);
    assert.deepEqual(files.map((f) => f.path).sort(), [
      "README.md",
      "data7.json",
      "src/http/client.bas",
    ]);
    const treeCalls = requests.filter((r) => r.path.includes("/git/trees/"));
    assert.equal(treeCalls.length, 1);

    // 3. Re-fetching files hits immutable disk cache -> 0 additional HTTP requests!
    const countBefore = requests.length;
    const filesCached = await RepositoryQueryService.fetchOnlineModuleFiles("core_net");
    assert.equal(filesCached?.length, 3);
    assert.equal(requests.length, countBefore);
  });

  test("falls back to cached catalog on 403 rate limit", async () => {
    mock.method(GitHubAuth, "getStoredToken", () => undefined);
    let failNow = false;
    installHttpsGetMock(() => {
      if (failNow) {
        return {
          statusCode: 403,
          headers: { "x-ratelimit-remaining": "0" },
          body: JSON.stringify({ message: "API rate limit exceeded" }),
        };
      }
      return {
        statusCode: 200,
        body: JSON.stringify([{ tag_name: "core_log-v1.0.0", draft: false }]),
      };
    }, []);

    const initial = await RepositoryQueryService.listOnlineModuleEntries(true);
    assert.equal(initial.length, 1);

    failNow = true;
    const degraded = await RepositoryQueryService.listOnlineModuleEntries(true);
    assert.equal(degraded.length, 1);
    assert.equal(degraded[0]?.name, "core_log");
  });

  test("falls back to recursive /contents when git tree is truncated", async () => {
    mock.method(GitHubAuth, "getStoredToken", () => "valid-token");

    const requests: RecordedHttpsRequest[] = [];
    installHttpsGetMock((req) => {
      if (req.hostname === "api.github.com" && req.path.includes("/releases?")) {
        return {
          statusCode: 200,
          body: JSON.stringify([{ tag_name: "core_big-v1.0.0", draft: false }]),
        };
      }
      if (req.hostname === "api.github.com" && req.path.includes("/git/trees/")) {
        return {
          statusCode: 200,
          body: JSON.stringify({ truncated: true, tree: [] }),
        };
      }
      if (req.hostname === "api.github.com" && req.path.includes("/contents/modules/core_big?")) {
        return {
          statusCode: 200,
          body: JSON.stringify([
            {
              name: "data7.json",
              path: "modules/core_big/data7.json",
              type: "file",
              download_url:
                "https://raw.githubusercontent.com/matheusdevelope/data7-modules/core_big-v1.0.0/modules/core_big/data7.json",
            },
          ]),
        };
      }
      if (req.hostname === "raw.githubusercontent.com") {
        return {
          statusCode: 200,
          body: JSON.stringify({ nome: "core_big", version: "1.0.0" }),
        };
      }
      return { statusCode: 404, body: "Not found" };
    }, requests);

    const files = await RepositoryQueryService.fetchOnlineModuleFiles("core_big");
    assert.equal(files?.length, 1);
    assert.equal(files?.[0]?.path, "data7.json");
    assert.ok(requests.some((r) => r.path.includes("/git/trees/")));
    assert.ok(requests.some((r) => r.path.includes("/contents/modules/core_big")));
  });

  test("refreshes catalog when a newly published module is missing from cache and respects invalidateOnlineCatalogTtl", async () => {
    mock.method(GitHubAuth, "getStoredToken", () => "valid-token");

    let catalogPollCount = 0;
    const requests: RecordedHttpsRequest[] = [];
    installHttpsGetMock((req) => {
      if (req.hostname === "api.github.com" && req.path.includes("/releases?")) {
        catalogPollCount += 1;
        if (catalogPollCount === 1) {
          return {
            statusCode: 200,
            headers: { etag: '"etag-initial"' },
            body: JSON.stringify([{ tag_name: "mod_old-v1.0.0", draft: false }]),
          };
        }
        return {
          statusCode: 200,
          headers: { etag: '"etag-updated"' },
          body: JSON.stringify([
            { tag_name: "mod_old-v1.0.0", draft: false },
            { tag_name: "mod_new-v1.0.0", draft: false },
          ]),
        };
      }
      if (
        req.hostname === "raw.githubusercontent.com" &&
        req.path.endsWith("/modules/mod_new/data7.json")
      ) {
        return {
          statusCode: 200,
          body: JSON.stringify({ nome: "mod_new", version: "1.0.0", dependencies: {} }),
        };
      }
      return { statusCode: 404, body: "Not found" };
    }, requests);

    // 1. Prime cache with only `mod_old`
    const initial = await RepositoryQueryService.listOnlineModuleEntries(true);
    assert.deepEqual(
      initial.map((entry) => entry.name),
      ["mod_old"],
    );

    // 2. Request manifest of newly published `mod_new` -> forces refresh and discovers it
    const manifest = await RepositoryQueryService.fetchOnlineModuleManifest("mod_new");
    assert.equal(manifest?.nome, "mod_new");
    assert.equal(catalogPollCount, 2);

    // 3. `invalidateOnlineCatalogTtl` expires TTL while preserving `etag` for conditional refresh
    RepositoryQueryService.invalidateOnlineCatalogTtl();
    await RepositoryQueryService.listOnlineModuleEntries(false);
    assert.equal(catalogPollCount, 3);
    const releaseRequests = requests.filter((r) => r.path.includes("/releases?"));
    assert.equal(releaseRequests[2]?.headers["if-none-match"], '"etag-updated"');
  });

  test("fetches online module README via raw.githubusercontent.com with positive and 404 negative cache", async () => {
    mock.method(GitHubAuth, "getStoredToken", () => "valid-token");

    const requests: RecordedHttpsRequest[] = [];
    installHttpsGetMock((req) => {
      if (req.hostname === "api.github.com" && req.path.includes("/releases?")) {
        return {
          statusCode: 200,
          body: JSON.stringify([
            { tag_name: "mod_with_readme-v1.0.0", draft: false },
            { tag_name: "mod_no_readme-v1.0.0", draft: false },
          ]),
        };
      }
      if (
        req.hostname === "raw.githubusercontent.com" &&
        req.path.endsWith("/modules/mod_with_readme/README.md")
      ) {
        return { statusCode: 200, body: "# mod_with_readme\nExtra helpers." };
      }
      return { statusCode: 404, body: "Not found" };
    }, requests);

    const list = await RepositoryQueryService.listAvailableModulesWithReadme({
      source: "online",
      forceRefresh: true,
    });
    const withReadme = list.find((m) => m.name === "mod_with_readme");
    const withoutReadme = list.find((m) => m.name === "mod_no_readme");
    assert.equal(withReadme?.hasReadme, true);
    assert.match(withReadme?.readme ?? "", /Extra helpers/);
    assert.equal(withoutReadme?.hasReadme, false);
    assert.equal(withoutReadme?.readme, undefined);

    // Second call uses cached positive & negative `_readme.json` without new HTTP requests.
    const requestCountBefore = requests.length;
    const cachedWith = await RepositoryQueryService.fetchOnlineModuleReadme("mod_with_readme");
    const cachedWithout = await RepositoryQueryService.fetchOnlineModuleReadme("mod_no_readme");
    assert.match(cachedWith ?? "", /Extra helpers/);
    assert.equal(cachedWithout, undefined);
    assert.equal(requests.length, requestCountBefore);
  });
});
