# Changelog

## [0.1.3](https://github.com/nguyennhutien/nuot/compare/v0.1.2...v0.1.3) (2026-12-30)


### Features

* run a Sonar profile and print Sonar keys ([#24](https://github.com/nguyennhutien/nuot/issues/24)) ([cba4a22](https://github.com/nguyennhutien/nuot/commit/cba4a221b315e91820f5558efdaff54e5adc2787c233f75777559fad783a94a4))


### Bug Fixes

* **scan:** track shifted line references and changes to imported types ([#29](https://github.com/nguyennhutien/nuot/issues/29)) ([8ba7a7a](https://github.com/nguyennhutien/nuot/commit/8ba7a7a3c02347050370b61cc8ffc3098e2614a57c6b76b64c1d8ad38718e7ac))


### Performance

* **scan:** skip unnecessary setup and Git calls for changed files ([#28](https://github.com/nguyennhutien/nuot/issues/28)) ([afea0a1](https://github.com/nguyennhutien/nuot/commit/afea0a17b299d02e785f2de0832013ba8038724c066bdab6659c78551d81c52c))

## [0.1.2](https://github.com/nguyennhutien/nuot/compare/v0.1.1...v0.1.2) (2026-12-24)


### Bug Fixes

* **engine:** bound parsing of unclosed `async` calls ([3a64bca](https://github.com/nguyennhutien/nuot/commit/3a64bca28ff190d48deffa47862b54cf6cca28b7a074fd79d204db97ae80be93))
* **engine:** stop reparsing unclosed calls to `async` ([#22](https://github.com/nguyennhutien/nuot/issues/22)) ([3a64bca](https://github.com/nguyennhutien/nuot/commit/3a64bca28ff190d48deffa47862b54cf6cca28b7a074fd79d204db97ae80be93))
* **scan:** keep existing findings out of `nuot changed` after a rename ([#20](https://github.com/nguyennhutien/nuot/issues/20)) ([d870fc5](https://github.com/nguyennhutien/nuot/commit/d870fc574d295556ccaec6a72e9589e557604121ad187c3d646243b14f04e0f2))

## [0.1.1](https://github.com/nguyennhutien/nuot/compare/v0.1.0...v0.1.1) (2026-12-21)


### Features

* add local Rust pattern checks with a WebAssembly fallback ([#2](https://github.com/nguyennhutien/nuot/issues/2)) ([a885020](https://github.com/nguyennhutien/nuot/commit/a88502091e8f63cabaf4e829f61dc9a0b2c3a856675c3029d4b015799f0d1cd3))

## 0.1.0 (2026-12-15)


### Features

* add standalone code quality CLI ([81de1d1](https://github.com/nguyennhutien/nuot/commit/81de1d1bd3f1b62ed34b9301493e3f051cd07d11cc28c0e8dee605de321233e9))
