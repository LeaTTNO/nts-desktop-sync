import { strict as assert } from "node:assert";
import { test } from "node:test";
import { summarizeFarewiseLoginResponse } from "./farewise-auth-diagnostics.js";

test("classifies an HTTP 200 access-denied response without exposing its message", () => {
  const summary = summarizeFarewiseLoginResponse(
    200,
    { "set-cookie": ["session=secret"] },
    JSON.stringify({ guid: "trace-id", message: "Access denied!", token: "secret" }),
  );

  assert.deepEqual(summary, {
    httpStatus: 200,
    bodyFormat: "json",
    responseKeys: ["guid", "message", "token"],
    outcome: "rejected",
    messageCategory: "access-denied",
    setCookieCount: 1,
  });
  assert.equal(JSON.stringify(summary).includes("secret"), false);
});

test("reports successful auth signals and cookies without exposing cookie values", () => {
  const summary = summarizeFarewiseLoginResponse(
    200,
    { "Set-Cookie": ["session=secret", "refresh=secret"] },
    JSON.stringify({ authenticated: true }),
  );

  assert.equal(summary.outcome, "accepted");
  assert.equal(summary.setCookieCount, 2);
  assert.equal(JSON.stringify(summary).includes("secret"), false);
});

test("marks an unrecognized response as unknown without logging its body", () => {
  const summary = summarizeFarewiseLoginResponse(200, {}, "unexpected response");

  assert.deepEqual(summary, {
    httpStatus: 200,
    bodyFormat: "invalid-json",
    responseKeys: [],
    outcome: "unknown",
    messageCategory: "none",
    setCookieCount: 0,
  });
});
