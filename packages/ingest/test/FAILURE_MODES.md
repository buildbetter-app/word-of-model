# Catalog ingest parser failure modes

Each numbered line is one isolated test. A line with several inputs exercises them together under the same rule. The smoke command separately exercises the real refresh process with synthetic files.

## models.dev

| ID | Bad input and required handling |
| --- | --- |
| M1 | HTTP failure (including a redirect), invalid JSON, non-object top level or byte cap exceeded: abort. |
| M2 | Missing or malformed configured provider block: abort, not a mass withdrawal. |
| M3 | Missing facts listing: preserve known facts and mark withdrawn; if no committed facts exist, abort. |
| M4 | Explicit non-chat type: treat as a missing listing. |
| M5 | Multiple facts listings in either feed order: exact slug beats canonical fallback, and the first fallback key wins. |
| M17 | An exact-key listing explicitly hosted for another lab cannot supply facts. Same-lab canonical fallback still works. |
| M6 | Mixed-case canonical id: match after lower-casing. |
| M7 | Valid partial dates survive; an unsupported or impossible date becomes null and is counted. |
| M8 | Missing cost or invalid numeric value becomes null, extra fields are dropped, valid prices round to six significant digits. |
| M9 | Missing, zero, fractional, string or excessive token limit: null, never a coerced value. |
| M10 | Malformed options and non-effort options do not set effort; unknown values, including `default`, are counted and dropped. |
| M11 | Unknown status: retain the committed facts and record the model id. |
| M12 | Unrecognised modalities are dropped; known modalities are unique in enum order. |
| M13 | Markers in model and provider display fields never enter the assembled snapshot. |
| M14 | Unknown fields do not flow through; `__proto__`, `constructor` and `prototype` keys abort even in unused feed blocks. |
| M15 | More than half of registered models would newly be withdrawn: abort, even if all were previously known. |
| M16 | More than a twofold price or token-limit change, or transition to deprecated/withdrawn: record it for acknowledgement. |

## Terminal-Bench

| ID | Bad input and required handling |
| --- | --- |
| T1 | Failed or invalid revision resolution, failed download, oversized archive or non-zero tar exit: abort. |
| T2 | An entry outside the direct submissions path, a non-regular entry, or an oversized submission is excluded; more than 2,000 submission entries aborts. |
| T3 | Malformed JSON or non-object file is skipped; above 20% malformed aborts. |
| T4 | No leaderboard key defaults to `4.0.0`; bad present values skip. |
| T5 | Event date is a valid filename prefix, never the metadata date; missing or impossible prefix skips. |
| T6 | Metadata effort wins over the source-filter field; unknown or `default` effort skips. |
| T7 | Model resolves by exact id, registry alias, redirect or curated upstream key; null and uncurated approximations skip. |
| T8 | Unknown/unpublished agent is skipped and counted. |
| T9 | Invalid agent version becomes null. |
| T10 | Invalid percentage or mismatch with successes per trial skips; valid accuracy and interval round to two decimals. |
| T11 | Zero, missing or fractional trial count skips. |
| T12 | Markers in display fields never enter the assembled snapshot. |
| T13 | Duplicate benchmark keys keep the latest filename date, then latest filename, in either input order. |

## Registry validator

| ID | Bad input and required handling |
| --- | --- |
| R1 | Unknown fields, duplicate labs/provider keys, or invalid provider-key shape fail registry validation. |
| R2 | A model slug shaped like a sentence fails structural lint, even though it matches the base pattern. |
| R3 | Models and aliases are sorted, unique, and name a known and consistent lab; violations fail. |
| R4 | Redirect sources cannot be ids or aliases, and targets must be current canonical models, not other redirects. |
| R5 | A model id or alias removed from the base must become a redirect source; redirect sources cannot disappear. |
| R6 | Harness ids and aliases are unique, vendors exist, verification dates are valid, and the reserved pseudo-ids are verified and have the reserved kind. An unverified harness does not become a snapshot harness. |
| R7 | Benchmark ids are unique, URLs are listed, and availability agrees with reason/source nullability. |
| R8 | Source-alias keys obey the upstream grammar, reject special keys, and target canonical registry models. |
| R9 | A legal-looking id outside the registry, or any extra text field, must fail the snapshot guard. The guard does not mistake a legal URL or date-shaped model id for registry membership. |
| R10 | Reject a published alias or redirect attached to the wrong owner, and any unverified published harness. |

| R11 | Registry-owned projection differs for labs, model identity or aliases, redirects, harness attributes, benchmark/link-out definitions, or source definitions and registry provenance. | Fail `snapshot_registry` even when the snapshot schema and referential integrity pass. |
| R12 | A registry-only addition awaits refresh. | Accept the unchanged trusted snapshot against its original registry. A changed snapshot must match the complete current projection. |
