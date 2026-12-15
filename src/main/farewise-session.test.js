import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createFarewiseSessionManager, createFarewiseSessionManagers, waitForFarewiseLogin } from "./farewise-session.js";

class LoginWindow extends EventEmitter {
  destroyed = false;
  isDestroyed() { return this.destroyed; }
  close() {
    this.destroyed = true;
    this.emit("closed");
  }
}

test("reuses valid sessions and shares an in-progress login", async () => {
  let valid = true;
  let opens = 0;
  let finishLogin;
  const ensure = createFarewiseSessionManager(
    async () => valid,
    () => {
      opens++;
      return new Promise(resolve => { finishLogin = resolve; });
    },
  );
  await ensure();
  assert.equal(opens, 0);
  valid = false;
  const first = ensure();
  const second = ensure();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(opens, 1);
  valid = true;
  finishLogin();
  await Promise.all([first, second]);
  await ensure();
  assert.equal(opens, 1);
});

test("waits for a valid session and closes the login window", async () => {
  const window = new LoginWindow();
  let checks = 0;
  await waitForFarewiseLogin(window, async () => ++checks === 2, 1);
  assert.equal(checks, 2);
  assert.equal(window.destroyed, true);
});

test("reports cancellation and session-check failures", async () => {
  const cancelled = new LoginWindow();
  const pending = waitForFarewiseLogin(cancelled, async () => false, 1000);
  cancelled.close();
  await assert.rejects(pending, /avbrutt/);

  const failed = new LoginWindow();
  await assert.rejects(
    waitForFarewiseLogin(failed, async () => { throw new Error("network error"); }),
    /network error/,
  );
  assert.equal(failed.destroyed, true);
});

test("allows a new login after the previous attempt was cancelled", async () => {
  let attempts = 0;
  const ensure = createFarewiseSessionManager(async () => false, async () => {
    if (++attempts === 1) throw new Error("cancelled");
  });
  await assert.rejects(ensure(), /cancelled/);
  await ensure();
  assert.equal(attempts, 2);
});

test("keeps Danish and Norwegian logins separate and reuses each session", async () => {
  const valid = { no: true, da: false };
  const opened = [];
  const sessions = createFarewiseSessionManagers(
    ["no", "da"],
    async region => valid[region],
    async region => { opened.push(region); valid[region] = true; },
  );
  await sessions.no();
  await sessions.da();
  await sessions.da();
  assert.deepEqual(opened, ["da"]);
  valid.no = false;
  await sessions.no();
  assert.deepEqual(opened, ["da", "no"]);
});
