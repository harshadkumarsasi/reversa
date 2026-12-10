# Reversa: agent rules

Project: Reversa. A merchant checkout plus an AI refund agent on QDay Aevum testnet (chain 44005, token tUSD8).
Based on Aevum Starter Kit (MIT, PQA Labs). Keep its LICENSE and credit it in the README.
The full contract behaviour is in SPEC.md. Read it before writing code.

## Chain rules (verified against the starter kit docs)
- Solidity `evm_version = "shanghai"`. No Cancun opcodes (MCOPY, TSTORE/TLOAD). No OpenZeppelin `*Transient` contracts. `make build` runs a Shanghai check; never skip it.
- Send legacy (type 0) transactions (`--legacy` in forge script, `type: "legacy"` in viem).
- RPC `https://rpc-test.qday.info` is HTTPS only. There is no WebSocket: poll.
- `eth_getLogs` accepts at most 1,000 blocks per call: use `getLogsChunked` from `@aevum-kit/aevum`.
- tUSD8 is `0x456569838f1d43009A91ebA4263147Afd7233483`, 6 decimals, USDC-style: EIP-2612 `permit` and EIP-3009 signed transfers. EIP-712 domain name "tUSD8", version "2".
- Use `receiveWithAuthorization` (not `transferWithAuthorization`) so only our contract can pull the funds.
- The ERC-8004 registry is NOT available for this challenge. Keep any identity mapping in our own contract.
- Everything must run on Aevum testnet only. No other chain counts.
- Explorer contract verification does not work. Record addresses, the exact commit hash and tx hashes in the README instead.
- Local development uses `make fork` (chain 440050). Anvil's public keys are for the local fork only and must never be used on Aevum testnet.

## Safety rules
- Never print, log, commit or ask me to paste private keys or .env files.
- Deploy keys live in Foundry's encrypted keystore (`cast wallet import`), not in files.
- Before every push, check that no secrets are in the repo or its git history.
- The relayer must only submit our own functions, check the price/amount the app expects, simulate before sending, rate-limit, and have a daily cap. Its limits must not live only in memory on a serverless host; document that limitation.

## Working rules
- Small steps. After each step: run it, show me the output, commit.
- Every contract change needs a test. Run `make check` before saying anything is done.
- Do not edit the starter kit's `Checkout.sol`. Add new files next to it.
- Prefer boring, readable code over clever code. I cannot review Solidity line by line, so explain risky parts in plain English.
- If something in SPEC.md is ambiguous or looks unsafe, stop and ask me instead of guessing.
- Do not add features that are not in SPEC.md.
