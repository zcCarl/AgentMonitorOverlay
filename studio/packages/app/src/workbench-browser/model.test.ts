import { describe, expect, it } from "vitest";
import { acceptBrowserUrl, normalizeBrowserAddress, parseBrowserRequest, toNativeBrowserBounds } from "./model.js";

describe("workbench browser addresses", () => {
  it("opens a host name securely by default while retaining HTTP for loopback development", () => {
    expect(normalizeBrowserAddress(" example.test/docs ")).toBe("https://example.test/docs");
    expect(normalizeBrowserAddress("localhost:5173/#home")).toBe("http://localhost:5173/#home");
    expect(normalizeBrowserAddress("127.0.0.1:5173")).toBe("http://127.0.0.1:5173/");
    expect(normalizeBrowserAddress("[::1]:5173")).toBe("http://[::1]:5173/");
    expect(normalizeBrowserAddress("http://devbox.test:8080/")).toBe("http://devbox.test:8080/");
  });

  it("rejects executable, local file and credential-bearing destinations", () => {
    for (const value of ["javascript:alert(1)", "file:///C:/secrets", "data:text/html,x", "https://name:secret@example.test/", "http:example.test", "//example.test/", "C:\\Windows", "ftp://example.test", "https://example.test/\nnext", "http://"]) {
      expect(normalizeBrowserAddress(value)).toBeNull();
      expect(acceptBrowserUrl(value)).toBeNull();
    }
  });
});

describe("workbench browser IPC", () => {
  it("accepts only a recognized structured command for a valid tab", () => {
    expect(parseBrowserRequest({ id: "browser-1", action: "navigate", url: "https://example.test" })).toEqual({ id: "browser-1", action: "navigate", url: "https://example.test" });
    expect(parseBrowserRequest({ id: "browser-1", action: "bounds", rect: null })).toEqual({ id: "browser-1", action: "bounds", rect: null });
    expect(parseBrowserRequest({ id: "../something", action: "open" })).toBeNull();
    expect(parseBrowserRequest({ id: "browser-1", action: "navigate", url: ["https://example.test"] })).toBeNull();
    expect(parseBrowserRequest({ id: "browser-1", action: "execute", code: "location.href" })).toBeNull();
    expect(parseBrowserRequest({ id: "browser-1", action: "bounds", rect: { x: Infinity, y: 0, width: 1, height: 1 } })).toBeNull();
  });

  it("accounts for Studio zoom and clips browser children inside the real window", () => {
    expect(toNativeBrowserBounds({ x: -6, y: 41, width: 84, height: 140 }, 1.25, { width: 120, height: 185 })).toEqual({ x: 0, y: 51, width: 97, height: 134 });
    expect(toNativeBrowserBounds({ x: 80, y: 1, width: 15, height: 5 }, 1.5, { width: 100, height: 100 })).toBeNull();
    expect(toNativeBrowserBounds({ x: 4, y: 4, width: 0, height: 5 }, 1, { width: 100, height: 100 })).toBeNull();
  });
});
