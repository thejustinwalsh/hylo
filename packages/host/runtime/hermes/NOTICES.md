# Third-party code in a Hylo app on Hermes

`vendor.sh` and `packages/bundler/native/hermes/toolchain.sh` fetch these sources at pinned versions. None is in this repository.

| Code                                                                 | Version                                  | Copyright                            | License                  |
| -------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------ | ------------------------ |
| [Hermes](https://github.com/facebook/hermes)                         | 4947871513667919bf2fe225134af3e3a1a3772c | Meta Platforms, Inc. and affiliates  | MIT                      |
| [Ada](https://github.com/ada-url/ada)                                | 4.1.1                                    | 2023 Yagiz Nizipli and Daniel Lemire | MIT (also Apache-2.0)    |
| [stb_image](https://github.com/nothings/stb)                         | 1da9ade1e66195252114f5da497f244704a6c58d | 2017 Sean Barrett                    | MIT (also public domain) |
| [event-target-shim](https://github.com/mysticatea/event-target-shim) | 6.0.2                                    | 2015 Toru Nagashima                  | MIT                      |

The tests also fetch the [Web Platform Tests](https://github.com/web-platform-tests/wpt) (3-Clause BSD, Copyright web-platform-tests contributors). An app does not have them.

## The MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
