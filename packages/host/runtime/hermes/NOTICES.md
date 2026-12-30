# Third-party code in a Hylo app on Hermes

`vendor.sh`, `wasm/tools.sh` and `packages/bundler/native/hermes/toolchain.sh` fetch these sources at pinned versions. None is in this repository, except for the declarations that the table names.

| Code                                                                                                                                                                                | Version                                  | Copyright                                            | License                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------- | ------------------------ |
| [Hermes](https://github.com/thejustinwalsh/hermes/tree/479f7dcf17513c1584db1c1f5a913460bf682ae0)                                                                                                                                            | 479f7dcf17513c1584db1c1f5a913460bf682ae0 | Meta Platforms, Inc. and affiliates                  | MIT                      |
| [SDL](https://github.com/libsdl-org/SDL), with its Java classes on Android | 3.4.22 | 1997-2026 Sam Lantinga | Zlib |
| [WABT](https://github.com/WebAssembly/wabt): the C that `wasm2c` writes, and the names and types in `wasm/wasm-rt.h` and `wasm/wasm-rt-exceptions.h`. Only in apps with WebAssembly | 1.0.39                                   | 2016 WebAssembly Community Group participants        | Apache-2.0               |
| [SIMDe](https://github.com/simd-everywhere/simde), only for modules with vector instructions                                                                                        | 0.8.4                                    | 2017 Evan Nemerson and contributors                  | MIT                      |
| [Ada](https://github.com/ada-url/ada)                                                                                                                                               | 4.1.1                                    | 2023 Yagiz Nizipli and Daniel Lemire                 | MIT (also Apache-2.0)    |
| [stb_image](https://github.com/nothings/stb)                                                                                                                                        | 1da9ade1e66195252114f5da497f244704a6c58d | 2017 Sean Barrett                                    | MIT (also public domain) |
| [event-target-shim](https://github.com/mysticatea/event-target-shim)                                                                                                                | 6.0.2                                    | 2015 Toru Nagashima                                  | MIT                      |
| [node-web-audio-api](https://github.com/ircam-ismm/node-web-audio-api), its JavaScript                                                                                              | 2.3.0                                    | 2021-present IRCAM – Centre Pompidou (France, Paris) | BSD-3-Clause             |
| [webidl-conversions](https://github.com/jsdom/webidl-conversions)                                                                                                                   | 8.0.1                                    | 2014 Domenic Denicola                                | BSD-2-Clause             |
| [web-audio-api](https://github.com/orottier/web-audio-api-rs)                                                                                                                       | 1.8.0                                    | 2021 Otto Rottier                                    | MIT                      |
| [cpal](https://github.com/RustAudio/cpal)                                                                                                                                           | 0.18.2                                   | The CPAL contributors                                | Apache-2.0               |
| [Symphonia](https://github.com/pdeljanov/Symphonia), unchanged                                                                                                                      | 0.6.1                                    | The Project Symphonia Developers                     | MPL-2.0                  |

The tests also fetch the [Web Platform Tests](https://github.com/web-platform-tests/wpt) (3-Clause BSD, Copyright web-platform-tests contributors). An app does not have them.

The Rust libraries contain more crates. `packages/bundler/native/hermes/licenses.mjs` writes the licenses of all of these parts into each kit. `hylo build` adds those of the npm packages in the game, and puts the text into the app as `licenses.txt`, and beside it for the game's credits.

## The MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## The Zlib License

This software is provided 'as-is', without any express or implied warranty. In no event will the authors be held liable for any damages arising from the use of this software.

Permission is granted to anyone to use this software for any purpose, including commercial applications, and to alter it and redistribute it freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not claim that you wrote the original software. If you use this software in a product, an acknowledgment in the product documentation would be appreciated but is not required.
2. Altered source versions must be plainly marked as such, and must not be misrepresented as being the original software.
3. This notice may not be removed or altered from any source distribution.

## The BSD Licenses

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
3. (3-Clause only) Neither the name of the IRCAM nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
