import "../_setup/global-hooks";
import { describe, test } from "node:test";
import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  DEFAULT_EXTENSION_SETTINGS,
  EXTENSION_SETTINGS_FILENAME,
  createDiskExtensionSettingsReader,
  createExtensionSettingsFile,
  migrateLegacyVscodeConfiguration,
  normalizeExtensionSettings,
  parseExtensionSettingsFile,
  resolveExtensionSettingsFilePath,
} from "../../infra/extension-settings";

describe("extension-settings", () => {
  test("normalizeExtensionSettings fills defaults for partial input", () => {
    const settings = normalizeExtensionSettings({
      executorPath: "C:\\Executor.exe",
    });
    assert.equal(settings.executorPath, "C:\\Executor.exe");
    assert.equal(settings.features.language.generics, true);
    assert.equal(settings.features.language.stackTrace, true);
    assert.equal(settings.features.language.interceptPrint, true);
    assert.equal(settings.sugars.enabled, true);
    assert.deepEqual(settings.exclude, [...DEFAULT_EXTENSION_SETTINGS.exclude]);
  });

  test("normalizeExtensionSettings preserves features.language.interceptPrint when false", () => {
    const settings = normalizeExtensionSettings({
      features: {
        language: {
          generics: true,
          sugars: true,
          stackTrace: true,
          interceptPrint: false,
        },
      },
    } as Partial<typeof DEFAULT_EXTENSION_SETTINGS>);
    assert.equal(settings.features.language.interceptPrint, false);
  });

  test("migrateLegacyVscodeConfiguration maps deprecated autoFormatOnSave", () => {
    const settings = migrateLegacyVscodeConfiguration({
      autoFormatOnSave: true,
    });
    assert.equal(settings.features.save.autoFormatOnSave, true);
  });

  test("parseExtensionSettingsFile reads schema wrapper", () => {
    const parsed = parseExtensionSettingsFile({
      schemaVersion: 1,
      settings: {
        executorPath: "D:\\bin\\Executor.exe",
      },
    });
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.settings.executorPath, "D:\\bin\\Executor.exe");
  });

  test("resolveExtensionSettingsFilePath finds sibling settings for bundled MCP script", () => {
    const scratchRoot = path.resolve(__dirname, "..", "..", "..", "..", "..", "scratch");
    fs.mkdirSync(scratchRoot, { recursive: true });
    const tempRoot = fs.mkdtempSync(path.join(scratchRoot, "test-ext-settings-"));
    try {
      const mcpDir = path.join(tempRoot, "mcp");
      fs.mkdirSync(mcpDir, { recursive: true });
      const bundlePath = path.join(mcpDir, "server.bundled.js");
      fs.writeFileSync(bundlePath, "", "utf-8");
      const settingsPath = path.join(tempRoot, EXTENSION_SETTINGS_FILENAME);
      fs.writeFileSync(
        settingsPath,
        JSON.stringify(
          createExtensionSettingsFile(
            normalizeExtensionSettings({
              executorPath: "D:\\Custom\\Executor.exe",
              features: {
                ...DEFAULT_EXTENSION_SETTINGS.features,
                language: {
                  ...DEFAULT_EXTENSION_SETTINGS.features.language,
                  interceptPrint: false,
                },
              },
            }),
          ),
          null,
          2,
        ),
        "utf-8",
      );

      const resolved = resolveExtensionSettingsFilePath({ scriptPath: bundlePath, env: {} });
      assert.equal(resolved, settingsPath);

      const reader = createDiskExtensionSettingsReader(resolved);
      assert.equal(reader.read().executorPath, "D:\\Custom\\Executor.exe");
      assert.equal(reader.read().features.language.interceptPrint, false);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
