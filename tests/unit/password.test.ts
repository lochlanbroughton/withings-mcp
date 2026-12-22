import { describe, expect, it } from "vitest";
import { hashPassword, PBKDF2_ITERATIONS, verifyPassword } from "../../src/auth/password.ts";

describe("password hashing", () => {
  it("uses the documented format with 100k iterations and verifies", async () => {
    const h = await hashPassword("correct horse battery staple");
    expect(h).toMatch(/^pbkdf2-sha256\$100000\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(PBKDF2_ITERATIONS).toBe(100_000);
    expect(await verifyPassword("correct horse battery staple", h)).toBe(true);
    expect(await verifyPassword("correct horse battery stapl", h)).toBe(false);
    expect(await verifyPassword("", h)).toBe(false);
  });

  it("salts each hash", async () => {
    expect(await hashPassword("pw-123456789")).not.toBe(await hashPassword("pw-123456789"));
  });

  it("matches a known PBKDF2-SHA256 vector", async () => {
    // RFC 7914 §11: PBKDF2-HMAC-SHA256(P="passwd", S="salt", c=1, dkLen=64) begins 55 ac 04 6e 56 e3 08 9f ...
    const h = await hashPassword("passwd", 1, new TextEncoder().encode("salt"));
    const hash = Uint8Array.from(atob(h.split("$")[3]!), (c) => c.charCodeAt(0));
    expect(Array.from(hash.slice(0, 8))).toEqual([0x55, 0xac, 0x04, 0x6e, 0x56, 0xe3, 0x08, 0x9f]);
  });

  it("treats malformed or missing hashes as non-matching", async () => {
    for (const bad of [undefined, "", "plain", "pbkdf2-sha256$abc$x$y", "pbkdf2-sha256$999999999$AAAA$AAAA", "md5$1$a$b"])
      expect(await verifyPassword("anything", bad)).toBe(false);
  });

  it("rejects empty passwords and out-of-range iterations", async () => {
    await expect(hashPassword("")).rejects.toThrow();
    await expect(hashPassword("x", 100_001)).rejects.toThrow();
  });
});
