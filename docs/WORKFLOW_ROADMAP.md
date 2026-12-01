# Workflow depth delivery

Version 0.2.0 implements the approved follow-up to 0.1.21. Keep the established desktop layout, project/session ownership and credential boundaries while completing useful workflows. This document tracks scope; executed verification belongs in VERIFICATION.md.

| Workstream | Required outcome | Status |
| --- | --- | --- |
| Related records | Referenced/referencing rows, composite keys, origin navigation and vertical record inspection using existing grid edits | Implemented; automated and native fixture checks passed, including restart restoration |
| Preferences and context | Persisted settings, environment labels and native read-only connection policy | Implemented; automated and native preference/restart/read-only checks passed |
| SQL intelligence | Broader completion/ranking fixtures, supported semantic diagnostics and measured completion latency | Implemented; automated acceptance and measured fixture benchmark passed |
| Query plans | Navigable EXPLAIN tree, estimates/actual metrics, raw view and explicit comparison | Implemented; automated and native Explain/Analyze/baseline checks passed |
| Services jobs | Captured-source background jobs, progress/cancellation and bounded diagnostics | Implemented; automated progress/cancel guards passed; native DDL completion/source/path checked |
| SQL assistant | Explain, repair and modify the captured SQL with reviewable changes | Implemented; automated review/ownership checks and three real 7B-model inferences passed |
| Schema design | Table properties and bounded structure comparison producing reviewable SQL | Implemented; automated and native catalog/preview checks passed; no automatic DDL execution |
| Portable projects | Versioned import/export, conflict preview, SQL/settings transfer and explicit credential separation | Implemented; automated and native save/open/separate-window checks passed |
| Maintainability | Extract cohesive orchestration/commands without changing ownership invariants | Implemented: workspace menus, plan execution, captured assistant targets, activity store and session-owned initial paging |
| Verification | Required local gates, broader synthetic database/SSH checks and native acceptance | All local gates passed: 342 frontend, 266 Rust and 512 WebKit tests; local signed app installed and native acceptance completed |
| Distribution | Current public installer, hosted download/update feed and second-Mac acceptance | Website overlay and allowlist tests implemented. See [Distribution](DISTRIBUTION.md) for signing, hosting and independent-Mac release checks. |

Mutations use synthetic databases. No Git tags are created without fresh approval. Local and public signing/helper channels remain separate and unchanged. External delivery or independent physical-machine checks must be reported as blocked if their required access is unavailable; local tests do not substitute for those observations.
