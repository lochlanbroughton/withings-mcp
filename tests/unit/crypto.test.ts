import { describe, expect, it } from "vitest";
import { b64ToBytes, bytesToB64, decryptString, encryptString, importVaultKey, KEY_VERSION, randomBytes, timingSafeEqual } from "../../src/vault/crypto.ts";

const keyB64 = bytesToB64(randomBytes(32));

describe("vault crypto", () => {
  it("round-trips with a random 12-byte IV per value", async () => {
    const key = await importVaultKey(keyB64);
    const a = await encryptString(key, "secret-value", "credentials");
    const b = await encryptString(key, "secret-value", "credentials");
    expect(b64ToBytes(a.iv)).toHaveLength(12);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.ciphertext).not.toContain("secret");
    expect(a.keyVersion).toBe(KEY_VERSION);
    expect(await decryptString(key, a, "credentials")).toBe("secret-value");
  });

  it("detects tampering, wrong AAD, wrong key and unknown key versions", async () => {
    const key = await importVaultKey(keyB64);
    const s = await encryptString(key, "secret-value", "credentials");
    const ct = b64ToBytes(s.ciphertext);
    ct[0]! ^= 1;
    await expect(decryptString(key, { ...s, ciphertext: bytesToB64(ct) }, "credentials")).rejects.toThrow();
    const iv = b64ToBytes(s.iv);
    iv[0]! ^= 1;
    await expect(decryptString(key, { ...s, iv: bytesToB64(iv) }, "credentials")).rejects.toThrow();
    await expect(decryptString(key, s, "token")).rejects.toThrow();
    const other = await importVaultKey(bytesToB64(randomBytes(32)));
    await expect(decryptString(other, s, "credentials")).rejects.toThrow();
    await expect(decryptString(key, { ...s, keyVersion: 99 }, "credentials")).rejects.toThrow(/key_version/);
  });

  it("supports a keyring by version", async () => {
    const k1 = await importVaultKey(keyB64);
    const s = await encryptString(k1, "x", "token", 1);
    expect(await decryptString(new Map([[1, k1]]), s, "token")).toBe("x");
  });

  it("rejects missing or wrong-size keys", async () => {
    await expect(importVaultKey(undefined)).rejects.toThrow(/not set/);
    await expect(importVaultKey(bytesToB64(randomBytes(16)))).rejects.toThrow(/32 bytes/);
    await expect(importVaultKey("***")).rejects.toThrow();
  });

  it("timingSafeEqual", () => {
    expect(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 0]))).toBe(false);
  });
});
