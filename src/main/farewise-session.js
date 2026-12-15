export function createFarewiseSessionManager(checkSession, openLogin) {
  let pending;
  return async function ensureSession() {
    if (pending) return pending;
    pending = (async () => {
      if (await checkSession()) return;
      await openLogin();
    })();
    try {
      await pending;
    } finally {
      pending = undefined;
    }
  };
}

export function createFarewiseSessionManagers(regions, checkSession, openLogin) {
  return Object.fromEntries(regions.map(region => [
    region,
    createFarewiseSessionManager(() => checkSession(region), () => openLogin(region)),
  ]));
}

export function waitForFarewiseLogin(window, checkSession, intervalMs = 1500, cancelledMessage = "Farewise-innloggingen ble avbrutt.") {
  return new Promise((resolve, reject) => {
    let timer;
    let finished = false;
    const finish = (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      window.removeListener("closed", onClosed);
      if (!window.isDestroyed()) window.close();
      if (error) reject(error);
      else resolve();
    };
    const onClosed = () => finish(new Error(cancelledMessage));
    const check = async () => {
      try {
        const authenticated = await checkSession();
        if (finished) return;
        if (authenticated) finish();
        else timer = setTimeout(check, intervalMs);
      } catch (error) {
        finish(error);
      }
    };
    window.once("closed", onClosed);
    check();
  });
}
