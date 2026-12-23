# Headless μBrowser host

`node.ts` supplies a minimal platform to μBrowser, moves a pointer and checks the order of presentation, input and animation callbacks. Image decoding and network services deliberately fail if called.

From the repository root, run `node examples/ubrowser/node.ts` with Node 26.9.0. Expect `present → pointermove → frame 16 → present`. Keep the host headless and platform dependencies outside the library.

When this work informs code or claims, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the material and link the exact revision. Send fixes upstream and report unresolved bugs in an issue.
