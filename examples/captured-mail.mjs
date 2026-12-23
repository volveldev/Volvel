// The invitations an example's setup reads, so that the example's people can sign in.
//
// Where an instance sends mail, it does not hand an invitation's link back: only the mail has it.
// So a setup needs an instance that keeps its mail in a folder (its MAIL_CAPTURE_DIR) and needs to
// know that folder. A setup asks `mailProblem` before it writes anything: a setup that stops
// halfway leaves a workspace that cannot be filled again.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Where the instance keeps its mail, as this machine sees it: a folder of one file a message (each
 * starts `To: <address>`). Or a mail log of JSON lines (`mail.jsonl`, one message a line with `to`
 * and `text` or `body`), named itself or found in that folder.
 */
const MAIL_DIR = process.env.MAIL_CAPTURE_DIR ?? process.env.E2E_MAIL_DIR;
const SET_PASSWORD = /https?:\/\/\S+\/set-password\?token=[^\s"\\]+/;

/** Why the setup could not read an invitation of the instance at `url`, or undefined when it can. */
export async function mailProblem(url) {
  if (MAIL_DIR) {
    return existsSync(MAIL_DIR)
      ? undefined
      : `MAIL_CAPTURE_DIR is ${MAIL_DIR}, and there is no such folder or file here. Give the folder where the instance keeps its mail, as this machine sees it. Nothing was changed.`;
  }
  const reply = await fetch(`${url}/api/v1/instance`);
  if (!reply.ok) throw new Error(`GET /instance: ${reply.status} ${await reply.text()}`);
  // An instance with no mail hands the link back.
  if (!(await reply.json()).mail) return undefined;
  return "This instance sends mail, so the setup must read the invitations it makes from that mail. Set MAIL_CAPTURE_DIR to the folder where the instance keeps its mail (the instance's own MAIL_CAPTURE_DIR), then run the setup again. If the instance sends its mail to a mail server, this setup cannot be used with it. Nothing was changed.";
}

/** The bodies of the messages to `email`, newest first. */
function mailTo(email) {
  const fromLog = (file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .flatMap((line) => {
        try {
          const message = JSON.parse(line);
          return message.to === email ? [String(message.text ?? message.body ?? "")] : [];
        } catch {
          return [];
        }
      })
      .reverse();
  if (statSync(MAIL_DIR).isFile()) return fromLog(MAIL_DIR);
  const log = join(MAIL_DIR, "mail.jsonl");
  const files = readdirSync(MAIL_DIR)
    .filter((file) => file !== "mail.jsonl")
    .sort()
    .reverse()
    .map((file) => readFileSync(join(MAIL_DIR, file), "utf8"))
    .filter((text) => text.startsWith(`To: ${email}\n`));
  return [...files, ...(existsSync(log) ? fromLog(log) : [])];
}

/** The token of the invitation just made for `email`, from the instance's answer or its mail. */
export async function invitationToken(made, email) {
  const token = (link) => new URL(link).searchParams.get("token");
  if (made.invitation.url) return token(made.invitation.url);
  for (let i = 0; i < 50; i++) {
    for (const text of mailTo(email)) {
      const link = SET_PASSWORD.exec(text);
      if (link) return token(link[0]);
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`No mail to ${email} in ${MAIL_DIR} holds the invitation.`);
}
