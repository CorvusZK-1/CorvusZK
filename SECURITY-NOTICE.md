# Security notice: CorvusZK demo credential signature is not secure

**Date:** 26 November 2026 (America/Los_Angeles)  
**Contact:** [GitHub Security Advisories](https://github.com/CorvusZK-1/CorvusZK/security/advisories/new)

The eligibility demo in CorvusZK (`contracts/eligibility.compact` and the "mock issuer" in `midnight/eligibility.mjs`) uses a custom signature scheme written for demonstration. An engineering review found that anyone who receives **one** credential from that demo issuer can work out the issuer's private signing key and then create valid-looking credentials for anyone.

- **Who is affected:** anyone who has used the CorvusZK eligibility demo issuer, or copied that signature code, to decide who may receive funds. The issuer has always been labelled a mock, and the project is marked "Unaudited. Not for real value." There is no known real-value use. Do not use it for anything that matters.
- **Mainnet deployment:** the eligibility contract already deployed on Midnight mainnet (13 November 2026) uses this insecure demo issuer and must not be used with real value.
- **What is not affected:** the XRPL escrow itself (funds still go only to the fixed destination or back to the payer after `CancelAfter`), and the other three contract templates (`condition`, `age_over`, and `balance_above`), which do not use this signature.
- **What we are doing:** the demo issuer is now clearly marked insecure and test-only in code, and the SDK refuses mainnet release (`mainnet-not-supported`). `eligibility_v3` (pull request #15, shipped in `corvuszk@1.3.0`) replaces the demo signature with the Compact standard library JubJub Schnorr verifier. It is unaudited and awaiting outside cryptographic review, including the known non-canonical `s + n` response and issuer key custody, rotation, and revocation. The mainnet eligibility instance still uses the insecure demo issuer.
- **What you should do:** treat any credential from the demo issuer as untrusted. Do not deploy the eligibility contract with real value.

Questions or new vulnerability reports: use this repository's [GitHub Security Advisories](https://github.com/CorvusZK-1/CorvusZK/security/advisories/new) (Security → Report a vulnerability).
