import { strict as assert } from "node:assert";
import { test } from "node:test";
import fs from "fs";
import os from "os";
import path from "path";
import { createFarewisePasswordStore } from "./farewise-password.js";

test("stores encrypted credentials and supports replacing them", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "farewise-password-test-"));
  const file = path.join(dir, "password.enc");
  t.after(() => {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  });
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (password) => Buffer.from(password).reverse(),
    decryptString: (buffer) => Buffer.from(buffer).reverse().toString(),
  };
  const store = createFarewisePasswordStore(storage, file);
  assert.equal(store.hasPassword(), false);
  assert.throws(() => store.getPassword(), /Legg inn/);
  store.setPassword("first-test-password");
  assert.equal(store.hasPassword(), true);
  assert.notEqual(fs.readFileSync(file, "utf8"), "first-test-password");
  assert.equal(store.getPassword(), "first-test-password");
  store.setPassword("new-test-password");
  assert.equal(store.getPassword(), "new-test-password");
  assert.throws(() => store.setPassword("  "), /tomt/);
  assert.equal(store.getPassword(), "new-test-password");
});

test("does not store plaintext when OS encryption is unavailable", () => {
  const store = createFarewisePasswordStore({ isEncryptionAvailable: () => false }, "unused");
  assert.throws(() => store.hasPassword(), /ikke tilgjengelig/);
  assert.throws(() => store.setPassword("test-password"), /ikke tilgjengelig/);
});
