---
"@hylo/host": patch
"@hylo/bundler": patch
---

Match browser behavior when a forced class toggle leaves the class list unchanged. Such calls preserve the class attribute and do not notify mutation observers.
