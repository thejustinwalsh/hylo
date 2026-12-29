---
"@hylo/bundler": patch
"@hylo/oracle-strada": patch
---

Bound optimizer memory by retaining only one idle TypeScript language service. Repeated passes can reuse that service, and overlapping transforms retain independent source versions.
