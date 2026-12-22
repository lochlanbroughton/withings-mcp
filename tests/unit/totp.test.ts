import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, generateTotpSecret, hotp, otpauthUri, totp, totpStep, verifyTotp } from "../../src/auth/totp.ts";

// RFC 6238 Appendix B, SHA-1 seed "12345678901234567890".
const SEED = base32Encode(new TextEncoder().encode("12345678901234567890"));
const VECTORS: Array<[number, string]> = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("TOTP", () => {
  it("base32 round-trips and matches RFC 4648", () => {
    expect(SEED).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(new TextDecoder().decode(base32Decode("mzxw6ytb-oi======"))).toBe("fooba" + "r");
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    expect(() => base32Decode("01!")).toThrow();
  });

  it("matches the RFC 6238 SHA-1 vectors (8 and 6 digits)", async () => {
    const key = base32Decode(SEED);
    for (const [t, code] of VECTORS) {
      expect(await hotp(key, Math.floor(t / 30), 8)).toBe(code);
      expect(await totp(SEED, t * 1000)).toBe(code.slice(2));
    }
  });

  it("accepts ±1 step and returns the matched step", async () => {
    const now = 1111111111_000;
    const step = totpStep(now);
    expect(await verifyTotp(SEED, "050471", now)).toBe(step);
    expect(await verifyTotp(SEED, await totp(SEED, now - 30_000), now)).toBe(step - 1);
    expect(await verifyTotp(SEED, await totp(SEED, now + 30_000), now)).toBe(step + 1);
    expect(await verifyTotp(SEED, await totp(SEED, now - 90_000), now)).toBeNull();
    expect(await verifyTotp(SEED, "050 471", now)).toBe(step);
  });

  it("rejects malformed codes and secrets", async () => {
    const now = 1111111111_000;
    for (const c of ["", "12345", "1234567", "abcdef", "05047a"]) expect(await verifyTotp(SEED, c, now)).toBeNull();
    expect(await verifyTotp(undefined, "050471", now)).toBeNull();
    expect(await verifyTotp("!!!", "050471", now)).toBeNull();
    expect(await verifyTotp("GEZDG", "050471", now)).toBeNull(); // too short a seed
  });

  it("generates 160-bit secrets and an otpauth URI", () => {
    const s = generateTotpSecret();
    expect(base32Decode(s)).toHaveLength(20);
    const uri = otpauthUri(s);
    expect(uri.startsWith("otpauth://totp/Withings%20MCP%3Aowner?")).toBe(true);
    const q = new URL(uri).searchParams;
    expect(q.get("secret")).toBe(s);
    expect(q.get("issuer")).toBe("Withings MCP");
    expect(q.get("digits")).toBe("6");
    expect(q.get("period")).toBe("30");
  });
});
