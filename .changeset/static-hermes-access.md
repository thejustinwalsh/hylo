---
"@hylo/bundler": patch
---

Use guarded property, array, floating-point typed array write and call fast paths for the main Static Hermes application in rebuilt iOS and Android release kits. Record whether the build uses them in `hylo-build.json`. Older kits keep working.
