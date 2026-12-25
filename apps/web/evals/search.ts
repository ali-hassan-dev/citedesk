import { spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import type { FoundSection, SearchOutcome } from "@/lib/chat/answer";
import { EVALS_DIR } from "./questions";

// Searches the demo help centre through services/ingest/evals/serve.py: the
// same splitting, embedding model and SQL as the app, in a transaction that
// is rolled back at the end.

type Reply = { ready?: boolean; sections: FoundSection[] };

export async function openHelpCentre() {
  const helper = spawn("uv", ["run", "--frozen", "python", "-m", "evals.serve"], {
    cwd: path.dirname(EVALS_DIR),
    stdio: ["pipe", "pipe", "inherit"],
  });
  const waiting: { resolve: (reply: Reply) => void; reject: (error: Error) => void }[] = [];
  const next = () => new Promise<Reply>((resolve, reject) => waiting.push({ resolve, reject }));
  // Replies come back in the order the questions were sent.
  createInterface({ input: helper.stdout }).on("line", (line) => waiting.shift()?.resolve(JSON.parse(line) as Reply));
  const stopped = new Promise<void>((resolve) =>
    helper.on("close", (code) => {
      for (const { reject } of waiting.splice(0)) reject(new Error(`The search helper stopped with code ${code}`));
      resolve();
    }),
  );
  await next();

  return {
    async search(question: string): Promise<SearchOutcome> {
      const reply = next();
      helper.stdin.write(`${JSON.stringify({ question })}\n`);
      return { searchedByMeaning: true, sections: (await reply).sections };
    },
    async close(): Promise<void> {
      helper.stdin.end();
      await stopped;
    },
  };
}
