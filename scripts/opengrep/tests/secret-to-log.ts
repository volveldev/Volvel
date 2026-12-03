import { redactText } from "./redact.js";

export function bad(log: Logger, request: Request, token: string, password: string) {
  // ruleid: secret-to-log
  log.info({ token }, "signed in");
  // ruleid: secret-to-log
  request.log.warn(password);
  // ruleid: secret-to-log
  console.error("refused", token);
}

export function good(log: Logger, message: string, tokenId: string) {
  // ok: secret-to-log
  log.info({ message }, "signed in");
  // ok: secret-to-log
  log.warn(redactText(message, ["token"]));
  // ok: secret-to-log
  log.info("refused");
  return tokenId;
}

export function words(log: Logger, key: string, user: { password: string }) {
  // ok: secret-to-log
  log.warn({ key }, "a stored object could not be removed");
  // ok: secret-to-log
  log.info("an OAuth provider gave no refresh token");
  // ruleid: secret-to-log
  console.log(`The password is now: ${user.password}`);
}
