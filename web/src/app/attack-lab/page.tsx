import type { Metadata } from "next";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseEvidence, type EvidenceRow } from "@/lib/attacks";
import { AttackLabClient } from "./AttackLabClient";

export const metadata: Metadata = {
  title: "Attack Lab",
  description: "Try to break Reversa: live checks against the real contract, and attacks recorded on Aevum testnet. No wallet needed.",
};

/** Built into the page at deploy time, so docs/evidence/attacks.json (written by script/evidence/attacks.sh) is read once, not per visitor. */
export const dynamic = "force-static";

function loadEvidence(): EvidenceRow[] {
  // The web app runs from web/; the evidence file lives in the repo's docs folder. A missing file is normal until the script has been run.
  for (const dir of [path.join(process.cwd(), "..", "docs", "evidence"), path.join(process.cwd(), "docs", "evidence")]) {
    try {
      return parseEvidence(JSON.parse(readFileSync(path.join(dir, "attacks.json"), "utf8")));
    } catch {
      // try the next place
    }
  }
  return [];
}

export default function AttackLabPage() {
  return <AttackLabClient evidence={loadEvidence()} />;
}
