import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { safeStorage } from "electron";
import type { SourceCredentials } from "./service.js";

function requireSecureStorage() {
  if (!safeStorage.isEncryptionAvailable() || (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")) {
    throw new Error("此电脑没有可用的系统密钥存储，无法保存 Linear API 密钥。");
  }
}

/** Only encrypted key material is written to Studio's user data directory, never to the renderer or app directory. */
export function sourceCredentials(path: string): SourceCredentials {
  return {
    async read() {
      const saved = await readFile(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw new Error("无法读取本机保存的 Linear API 密钥。");
      });
      if (!saved) return null;
      requireSecureStorage();
      try { return safeStorage.decryptString(saved); }
      catch { throw new Error("Linear API 密钥当前无法解密，请重新连接。"); }
    },
    async save(key) {
      requireSecureStorage();
      const encrypted = safeStorage.encryptString(key);
      await mkdir(dirname(path), { recursive: true });
      const temp = path + "." + randomUUID() + ".tmp";
      try {
        await writeFile(temp, encrypted, { flag: "wx", mode: 0o600 });
        await rename(temp, path);
      } finally {
        await rm(temp, { force: true }).catch(() => undefined);
      }
    },
    async clear() {
      await rm(path, { force: true });
    },
  };
}
