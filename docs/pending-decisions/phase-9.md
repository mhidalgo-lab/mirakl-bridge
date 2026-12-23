# Decisions (Phase 9)

Questions only the owner could answer, raised while starting Phase 9. Decided on 2026-12-23.

| # | Question | Decision | Where |
|---|---|---|---|
| 1 | Where is the documentation site published? | GitHub Pages, from `main` through Actions. | P9-04 |
| 2 | How long does an older version get security fixes after 1.0? | The latest minor gets every fix; the previous major gets security fixes for 6 months after a new major. Deprecated names keep working for at least one minor release and 3 months. | P9-05 |
| 3 | Writes, MCP Tasks, MCP Apps views and back-office links are not verified in real products: does 1.0 ship without that? | No. 1.0.0 waits for every open real-instance and real-client check. | P9-08 |
| 4 | Who does the external security review? | Not chosen yet. A brief for the reviewer is prepared now; the task stays open and 1.0.0 waits for it. The project's own audits do not count as external. | P9-02, P9-08 |
