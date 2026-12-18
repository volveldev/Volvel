import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * The mail the instance keeps as files (MAIL_CAPTURE_DIR), as the test sees that folder
 * (E2E_MAIL_DIR). Unset where the instance keeps none.
 */
export const MAIL_DIR = process.env.E2E_MAIL_DIR;

/**
 * The newest link mailed to `to` that `pattern` finds (its first group, or the whole match), once
 * it has been written. Each file starts with `To: <address>`.
 */
export async function mailedLink(to: string, pattern: RegExp): Promise<string> {
  if (!MAIL_DIR) throw new Error(`No mail folder to read a link to ${to} from: set E2E_MAIL_DIR.`);
  for (let i = 0; i < 100; i++) {
    for (const name of (await readdir(MAIL_DIR).catch(() => [])).sort().reverse()) {
      const text = await readFile(join(MAIL_DIR, name), "utf8").catch(() => "");
      if (text.startsWith(`To: ${to}\n`)) {
        const found = pattern.exec(text);
        if (found) return found[1] ?? found[0];
      }
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`No mail to ${to} in ${MAIL_DIR} holds a link.`);
}

/**
 * The link an end user's invitation or reset gave. Where the instance sends mail it is not handed
 * back, and only the person has it: it is read from their mail.
 */
export async function endUserLink(made: { url: string | null }, to: string): Promise<string> {
  return (
    made.url ?? (await mailedLink(to.toLowerCase(), /(https?:\/\/\S+\/set-password\?token=\S+)/))
  );
}
