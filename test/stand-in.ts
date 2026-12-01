// The fake site served on this computer, to look at Jira's window without an
// Atlassian site: `node test/stand-in.ts <port>`, then start Matter with
// MATTER_JIRA_STAND_IN=http://127.0.0.1:<port> and connect any site with the
// fake's email and token (`fake-jira.ts`). It ends with its process.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { doc, FakeJira, LEO, ME, SAM, siteAt } from "./fake-jira.ts";
import EVERY_NODE from "./fixtures/every-node.json" with { type: "json" };

const port = Number(process.argv[2] ?? 8790);
const now = Date.now();
const HOUR = 60 * 60 * 1000;
const site = new FakeJira(siteAt(now), now);
// A picture of your own for the attachment, given as the second argument.
if (process.argv[3] !== undefined) site.png = new Uint8Array(readFileSync(process.argv[3]));
// What a long page holds: a description of every kind of node, and a thread.
const long = site.issue("WEB-214");
long.description = EVERY_NODE;
const people = [SAM, LEO, ME];
long.comments = Array.from({ length: 14 }, (_, at) => ({
  id: String(400 + at),
  author: (people[at % people.length] ?? ME).accountId,
  created: now - (30 - at * 2) * HOUR,
  body: doc(
    at % 3 === 0
      ? "I can reproduce it with a 10% coupon on a basket over 100: the total shows the tax twice, once before the coupon and once after."
      : at % 3 === 1
        ? "Checked the rounding in the price breakdown. It rounds each line, then the total."
        : "Pushed a fix to the branch; the review app has it.",
  ),
}));
long.comments.push({
  id: "499",
  author: SAM.accountId,
  created: now - HOUR,
  body: doc("The total is still off by the coupon's tax. Can you check the rounding?"),
});

// One issue Jira refuses to move, to see a refusal in Jira's own words.
site.issue("WEB-231").refuseMoves = "A resolution is required to move this issue.";

const server = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    site.time = Date.now();
    const body = Buffer.concat(chunks).toString("utf8");
    // Someone else comments, as `{ key, text }`: what makes an issue need you.
    if (request.method === "POST" && request.url === "/_stand-in/comment") {
      const { key, text } = JSON.parse(body) as { key: string; text: string };
      const issue = site.issue(key);
      issue.comments.push({
        id: String(Date.now()),
        author: SAM.accountId,
        created: site.time,
        body: doc(text),
      });
      issue.updated = site.time;
      response.writeHead(204);
      response.end();
      return;
    }
    const answer = site.answer({
      method: (request.method ?? "GET") as "GET",
      url: `http://127.0.0.1:${port}${request.url ?? "/"}`,
      headers: Object.fromEntries(
        Object.entries(request.headers).map(([name, value]) => [name, String(value)]),
      ),
      ...(body === "" ? {} : { body }),
    });
    response.writeHead(answer.status, answer.headers as Record<string, string>);
    response.end(Buffer.from(answer.body));
    process.stdout.write(`${request.method} ${request.url} ${answer.status}\n`);
  });
});
server.listen(port, "127.0.0.1", () => process.stdout.write(`Jira stand-in on ${port}\n`));
