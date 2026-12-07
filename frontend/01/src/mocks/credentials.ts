import type { MockAccount } from "./state";

//MSW専用。本番の認証はEcho側で実装する。
type Credential = MockAccount["credential"];
const hex = (bytes: Uint8Array) =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

async function derive(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations: 600_000,
      salt: new TextEncoder().encode(salt),
    },
    key,
    256,
  );
  return hex(new Uint8Array(bits));
}

export async function createCredential(password: string): Promise<Credential> {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return { kind: "hash", salt, hash: await derive(password, salt) };
}

export async function verifyCredential(
  c: Credential,
  password: string,
): Promise<boolean> {
  // 固定のデモアカウントに限り、既存のテスト用パスワードを利用する。
  if (c.kind === "demo") return password === "password123";
  return (await derive(password, c.salt)) === c.hash;
}
