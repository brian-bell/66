import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const revision = execFileSync("git", ["rev-parse", "--verify", "HEAD"], { encoding: "utf8" }).trim();
if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(revision)) throw new Error("Could not identify the build revision");
writeFileSync(new URL("../dist/src/revision.txt", import.meta.url), `${revision}\n`);
