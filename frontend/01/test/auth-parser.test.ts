import { describe, expect, it } from "vitest";
import { parseAuthView, parseUser } from "../src/api/authParser";
import {
  asRecord,
  integer,
  nat,
  nullable,
  record,
  str,
} from "../src/api/parse";
import { ApiError } from "../src/api/errors";
const user = { id: "1", name: "利用者", email: "test@example.com" };
const auth = {
  access_token: "a".repeat(40),
  token_type: "Bearer",
  expires_in: 900,
  user,
};
describe("認証APIの応答検証", () => {
  it("有効な応答だけを取り出す", () => {
    expect(parseUser({ ...user, password_hash: "secret" })).toEqual(user);
    expect(parseAuthView({ ...auth, refresh_token: "secret" })).toEqual(auth);
    expect(parseUser({ ...user, id: "9223372036854775807" }).id).toBe(
      "9223372036854775807",
    );
  });
  it.each([
    null,
    [],
    {},
    { ...user, id: 1 },
    { ...user, id: "0" },
    { ...user, id: "01" },
    { ...user, id: "-1" },
    { ...user, name: null },
    { ...user, email: 1 },
  ])("不正な利用者情報を拒否 %#", (v) =>
    expect(() => parseUser(v)).toThrow(ApiError),
  );
  it.each([
    null,
    {},
    { ...auth, token_type: "Basic" },
    { ...auth, expires_in: 901 },
    { ...auth, access_token: "a".repeat(39) },
    { ...auth, access_token: "a".repeat(4097) },
    { ...auth, access_token: "a".repeat(39) + " " },
    { ...auth, user: null },
  ])("不正な認証情報を拒否 %#", (v) =>
    expect(() => parseAuthView(v)).toThrow(ApiError),
  );
  it("API共通パーサーの正常値と異常値", () => {
    expect(asRecord({ a: 1 })).toEqual({ a: 1 });
    expect(record({})).toEqual({});
    expect(str("x")).toBe("x");
    for (const v of [null, [], 1, "x", undefined]) {
      expect(asRecord(v)).toBeNull();
      expect(() => record(v)).toThrow(ApiError);
    }
    expect(integer(-1)).toBe(-1);
    expect(nat(0)).toBe(0);
    expect(nullable(null, str)).toBeNull();
    expect(nullable("x", str)).toBe("x");
    for (const v of [1.1, Infinity, NaN, "1", Number.MAX_SAFE_INTEGER + 1])
      expect(() => integer(v)).toThrow(ApiError);
    expect(() => nat(-1)).toThrow(ApiError);
    expect(() => str(1)).toThrow(ApiError);
  });
});
