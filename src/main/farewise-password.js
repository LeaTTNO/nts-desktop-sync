import fs from "fs";

export function createFarewisePasswordStore(safeStorage, passwordPath) {
  function checkEncryption() {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("Sikker lagring av Farewise-passord er ikke tilgjengelig på denne maskinen.");
    }
  }

  return {
    hasPassword() {
      checkEncryption();
      return fs.existsSync(passwordPath);
    },
    getPassword() {
      checkEncryption();
      if (!fs.existsSync(passwordPath)) {
        throw new Error("Legg inn Farewise NO-passordet før du søker.");
      }
      return safeStorage.decryptString(fs.readFileSync(passwordPath));
    },
    setPassword(password) {
      if (typeof password !== "string" || !password.trim()) {
        throw new Error("Farewise-passordet kan ikke være tomt.");
      }
      checkEncryption();
      fs.writeFileSync(passwordPath, safeStorage.encryptString(password));
    },
  };
}
