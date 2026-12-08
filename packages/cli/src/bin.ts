#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { run } from "./cli.js";

/** A question is put to whoever is at the terminal; with no terminal, nobody can answer it. */
const confirm = process.stdin.isTTY
  ? async (question: string) => {
      const lines = createInterface({ input: process.stdin, output: process.stderr });
      const answer = await lines.question(`${question} [y/N] `);
      lines.close();
      return /^y(es)?$/i.test(answer.trim());
    }
  : undefined;

/** A secret typed at the terminal: nothing of it is shown, and Ctrl+C stops the command. */
const secret = process.stdin.isTTY
  ? (question: string) =>
      new Promise<string>((done) => {
        const input = process.stdin;
        process.stderr.write(question);
        input.setRawMode(true);
        input.setEncoding("utf8");
        input.resume();
        let typed = "";
        const finish = () => {
          input.setRawMode(false);
          input.pause();
          input.off("data", onData);
          process.stderr.write("\n");
        };
        const onData = (chunk: string) => {
          for (const char of chunk) {
            if (char === "\u0003") {
              finish();
              process.exit(130);
            }
            if (char === "\r" || char === "\n" || char === "\u0004") {
              finish();
              done(typed);
              return;
            }
            if (char === "\u007f" || char === "\b") typed = typed.slice(0, -1);
            else typed += char;
          }
        };
        input.on("data", onData);
      })
  : undefined;

/** Standard input to its end: a secret piped in. */
const stdin = async () => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
};

process.exitCode = await run(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  env: process.env,
  stdin,
  ...(confirm ? { confirm } : {}),
  ...(secret ? { secret } : {}),
  // A line that is drawn again as a transfer goes on, on a terminal only.
  ...(process.stderr.isTTY
    ? {
        progress: (line: string) => process.stderr.write(`\r\x1b[K${line}`),
      }
    : {}),
});
