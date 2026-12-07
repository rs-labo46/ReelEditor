import { describe, expect, it } from "vitest";
import { createCredential, verifyCredential } from "../src/mocks/credentials";

describe("MSW開発専用認証情報", () => {
  it("登録パスワードを直接保存せず、ソルトを利用する", async () => {
    const password = "test-only-password";
    const a = await createCredential(password);
    const b = await createCredential(password);
    expect(a.kind).toBe("hash");
    expect(a).not.toEqual(b);
    expect(JSON.stringify(a)).not.toContain(password);
    expect(await verifyCredential(a, password)).toBe(true);
    expect(await verifyCredential(a, "wrong-password")).toBe(false);
  });
});
