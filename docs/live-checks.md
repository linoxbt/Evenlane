# Live checks

Every row is one run of a script in `scripts/live/` against the hosted app, with real Fiber payments on
CKB testnet. The scripts append their own rows; nothing here is typed by hand. Each payment hash opens a
proof page that checks the payment secret in your browser, and `docs/testnet-evidence.md` lists every
payment the hub has recorded.

| When (UTC) | Check | Result | Payments | Commit |
| --- | --- | --- | --- | --- |
| 2026-12-29 23:43 | Phone browser: part payment | pass: 0.4 CKB of a 1 CKB share paid from the pay sheet in 2.9 s; row shows 0.4 paid, 0.6 left; proof page verified the secret; no page errors | [`0x3ccf0bb4…`](https://evenlane.netlify.app/proof/0x3ccf0bb4174dc8983ed0de7340a39baa53733a8045780cf89c6bb169341fc91d) | `5870e7b` |
| 2026-12-29 23:43 | API: two-part payment | pass: 1.5 CKB share paid as 1 CKB (2.3 s) + 0.5 CKB (2.1 s); both secrets check | [`0x829de1b5…`](https://evenlane.netlify.app/proof/0x829de1b5601f232ff498b1ed24c01f84ed16fd4cf71459410581218495537e0e) [`0x1ac3b636…`](https://evenlane.netlify.app/proof/0x1ac3b6360706f861ca50516598623b34fb26aca990cbf7ff59a33f3b5c7e0a9e) | `5870e7b` |
| 2026-12-30 01:02 | API: two-part payment | pass: 1.5 CKB share paid as 1 CKB (2.2 s) + 0.5 CKB (2.1 s); both secrets check | [`0xf8a57ce2…`](https://evenlane.netlify.app/proof/0xf8a57ce2879ab8fd806ac1e1c03e5d6897f24c7e0f9d47daffcbc6869ac13911) [`0xb06288bc…`](https://evenlane.netlify.app/proof/0xb06288bccddc7f1cb9d19a91c6852d13866ec0c5b63b8ad76b51a8e3f0a2fac6) | `5c5386b` |
| 2026-12-30 01:35 | Own nodes: member to member | pass: 1 CKB paid from Bao's node to Ada's over their own channel in 1.0 s; the hub sent nothing, refused a wrong secret, and accepted the real one | [`0x51fe2a41…`](https://evenlane.netlify.app/proof/0x51fe2a4164580d97e2bfb49b6f5c335545c890738d0d9b7d86eadc81203d9c39) | `f7b2242` |
