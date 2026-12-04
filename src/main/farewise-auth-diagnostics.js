const authFlags = ["authenticated", "isAuthenticated", "success", "ok", "valid"];
const messageFields = ["message", "error", "reason", "description"];

export function summarizeFarewiseLoginResponse(status, headers, body) {
  let parsed;
  let bodyFormat = "text";
  try {
    parsed = body ? JSON.parse(body) : undefined;
    bodyFormat = body ? "json" : "empty";
  } catch {
    bodyFormat = body ? "invalid-json" : "empty";
  }

  const responseKeys = parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? Object.keys(parsed).sort()
    : [];
  const message = messageFields
    .map(field => parsed?.[field])
    .filter(value => typeof value === "string")
    .join(" ")
    .toLowerCase();
  const explicitFlag = authFlags
    .map(field => parsed?.[field])
    .find(value => typeof value === "boolean");

  let outcome = explicitFlag === true ? "accepted" : explicitFlag === false ? "rejected" : "unknown";
  let messageCategory = "none";
  if (/access denied|unauthori[sz]ed|forbidden/.test(message)) {
    outcome = "rejected";
    messageCategory = "access-denied";
  } else if (/invalid.{0,30}(credential|password|user)|incorrect.{0,30}(password|user)/.test(message)) {
    outcome = "rejected";
    messageCategory = "invalid-credentials";
  } else if (/login failed|authentication failed/.test(message)) {
    outcome = "rejected";
    messageCategory = "authentication-failed";
  } else if (/successfully logged in|authentication successful/.test(message)) {
    outcome = "accepted";
    messageCategory = "success";
  } else if (message) {
    messageCategory = "other";
  }

  const setCookieHeader = Object.entries(headers || {})
    .find(([name]) => name.toLowerCase() === "set-cookie")?.[1];

  return {
    httpStatus: status,
    bodyFormat,
    responseKeys,
    outcome,
    messageCategory,
    setCookieCount: Array.isArray(setCookieHeader)
      ? setCookieHeader.length
      : setCookieHeader ? 1 : 0,
  };
}
