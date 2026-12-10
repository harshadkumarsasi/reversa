import { addressUrl } from "@aevum-kit/aevum";
import { defaultNetwork } from "@/lib/env";
import { short } from "@/lib/format";
import { DEMO_DISCLAIMER, EVIDENCE_URL, PROJECT_REPO, STARTER_KIT_URL } from "@/lib/site";

/**
 * Quiet and small. Only what belongs at the bottom of every page: the demo disclaimer, the public repo, the evidence,
 * the starter-kit credit and the contract. The page links live in the top bar, not here.
 */
export function Footer() {
  const contract = defaultNetwork.reversa;
  return (
    <footer className="footer">
      <div className="shell footer-inner">
        <p>{DEMO_DISCLAIMER}</p>
        <ul className="footer-links" aria-label="About this project">
          <li>
            <a href={PROJECT_REPO} target="_blank" rel="noreferrer">
              GitHub<span className="sr-only"> (opens in a new tab)</span>
            </a>
          </li>
          <li>
            <a href={EVIDENCE_URL} target="_blank" rel="noreferrer">
              On-chain evidence<span className="sr-only"> (opens in a new tab)</span>
            </a>
          </li>
          {contract && defaultNetwork.hasExplorer && (
            <li>
              Contract{" "}
              <a className="mono" href={addressUrl(contract)} target="_blank" rel="noreferrer" title={contract}>
                {short(contract, 6, 4)}
                <span className="sr-only"> on the explorer (opens in a new tab)</span>
              </a>
            </li>
          )}
        </ul>
        <p>
          Based on the{" "}
          <a href={STARTER_KIT_URL} target="_blank" rel="noreferrer">
            Aevum Starter Kit<span className="sr-only"> (opens in a new tab)</span>
          </a>{" "}
          (MIT, PQA Labs).
        </p>
      </div>
    </footer>
  );
}
