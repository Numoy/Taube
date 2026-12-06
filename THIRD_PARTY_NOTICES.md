# Third-party notices

Builds produced from this revision include `BirdSQL.app/Contents/Resources/THIRD-PARTY-NOTICES.txt`. The release process also places a copy beside the installer. It opens with the MIT license for BirdSQL’s own code. Separate package entries record versions, license terms and available upstream notices from the frontend dependencies and the locked Rust dependency graph used for that release. The Rust inventory can also include build tools and dependencies for other platforms.

## Interface and artwork

The editor uses CodeMirror and Lezer. React renders the interface, and Lucide supplies icons under the ISC license. Some Lucide icons originate in Feather and carry Cole Bemis’s MIT notice. Both notices appear in the distribution. BirdSQL’s bird mark and the database explorer’s SVG symbols have their source in this repository. [CodeMirror](https://codemirror.net/), [Lezer](https://lezer.codemirror.net/), [React](https://github.com/facebook/react/blob/main/LICENSE), [Lucide and Feather license texts](https://lucide.dev/license)

PostgreSQL and Postgres are registered trademarks of the PostgreSQL Community Association of Canada. BirdSQL uses these names to identify the database it supports. [PostgreSQL trademark policy](https://www.postgresql.org/about/policies/trademarks/)

## Native code and optional models

Tauri supplies the desktop runtime. BirdSQL runs local models through `llama-cpp-2` and `llama-cpp-sys-2`, which bundle the llama.cpp inference engine. The release notices include upstream license files for the bindings, the engine and vendored components. The bindings’ crates declare MIT OR Apache-2.0. Their upstream license texts are preserved in `third-party/llama-cpp-rs` from revision `0dd5814c9b061930965d144c1653cd4d05054873`. [Tauri](https://github.com/tauri-apps/tauri), [Rust bindings](https://github.com/utilityai/llama-cpp-rs), [llama.cpp](https://github.com/ggml-org/llama.cpp)

Users can download Qwen2.5-Coder 1.5B or 7B Instruct GGUF from Qwen, or Qwen3-Coder 30B-A3B Instruct GGUF from ggml-org. All three are published under Apache License 2.0. Model weights are downloaded separately from the app. Each model’s upstream revision and SHA-256 digest are recorded in `src-tauri/models/catalog.json`, alongside `LICENSE-QWEN.txt`. [1.5B model](https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF), [7B model](https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF), [30B GGUF conversion](https://huggingface.co/ggml-org/Qwen3-Coder-30B-A3B-Instruct-GGUF)

## Upstream notices for Rust packages

Some Cargo packages provide their full terms in their upstream workspace. `third-party/` preserves supplemental copies for the macOS build. The generated release notices include a source archive link for each crates.io package, including the unmodified MPL-2.0 `selectors` sources.

| Package family | License or attribution source |
| --- | --- |
| `alloc-stdlib` | BSD-3-Clause, copyright © 2016 Dropbox, Inc. [Upstream notice](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE) |
| `delegate` | MIT or Apache-2.0. [Upstream MIT notice](https://github.com/Kobzol/rust-delegate/blob/b129d4cbf4cc499eff7743365dcb0fe5d8d2e820/LICENSE-MIT) |
| `block2`, `dispatch2`, `objc2` and framework bindings | The upstream workspace identifies the license for each crate and describes its use of Apple SDKs. [Upstream terms](https://github.com/madsmtm/objc2/blob/d7d2fa23ceaa5e6096c923b081040e5d81b3b9df/LICENSE.md) |
| `russh`, `russh-cryptovec`, `russh-util` | Apache-2.0. Portions copyright © 2016 Pierre-Étienne Meunier. [Upstream license](https://github.com/warp-tech/russh/blob/4977b1afba8802137ac93f3e2c8bf916c35f437c/LICENSE.txt) |
| `selectors` | Mozilla Public License 2.0. [License](https://www.mozilla.org/MPL/2.0/), [source archive](https://crates.io/api/v1/crates/selectors/0.41.0/download) |

## Build and installer patches

`patches/appdmg-image-size.patch` updates the image-size API used by appdmg. The patch includes context from appdmg, copyright © 2013 Linus Unnebäck, under the MIT license. The complete upstream notice is in `patches/appdmg-LICENSE.txt`. [appdmg](https://github.com/LinusU/node-appdmg)

`patches/node-gyp-tar-input.patch` adapts node-gyp’s tarball extractor for `tar` 8’s `input` stream option, copyright © 2012 Nathan Rajlich, under the MIT license. The complete upstream notice is in `patches/node-gyp-LICENSE.txt`. [node-gyp](https://github.com/nodejs/node-gyp)
