# Changelog

## [3.8.0](https://github.com/Xtosunalive/Cheeses/compare/v3.7.0...v3.8.0) (2026-12-25)


### Features

* [v3.8][M41][W1] 切线 1 整链退役旧 AI 概念治理管线与默认落地页切换 ([#190](https://github.com/Xtosunalive/Cheeses/issues/190)) ([#191](https://github.com/Xtosunalive/Cheeses/issues/191)) ([ed24167](https://github.com/Xtosunalive/Cheeses/commit/ed2416751eea8e6737b08014d5ff41c365cf7aaeca8781a0365d325d1b378479))
* [v3.8][M41][W2] 切线 2 契约、vectors.sqlite、/embeddings 增量队列与混合语义检索接入 ([#192](https://github.com/Xtosunalive/Cheeses/issues/192)) ([#193](https://github.com/Xtosunalive/Cheeses/issues/193)) ([5bb05c3](https://github.com/Xtosunalive/Cheeses/commit/5bb05c39fbca30df2ded099735c092fd79c94b2499884e2392c2df15da4298c9))
* [v3.8][M41][W3] L0/L1/L2 只读分层投影与增量队列 ([#195](https://github.com/Xtosunalive/Cheeses/issues/195)) ([#196](https://github.com/Xtosunalive/Cheeses/issues/196)) ([c74ea6d](https://github.com/Xtosunalive/Cheeses/commit/c74ea6d214ccb79db85f9288db52755d1024b7d1e4bf2e525ed6eb7c49eb3997))
* [v3.8][M41][W4] MCP 升级与目录授权 ([#197](https://github.com/Xtosunalive/Cheeses/issues/197)) ([#198](https://github.com/Xtosunalive/Cheeses/issues/198)) ([baaf956](https://github.com/Xtosunalive/Cheeses/commit/baaf9566c90796ce1e8e37d88d79bb8db305f07cfefbba40dcdd8da6b75f7bfd))
* [v3.8][M41][W5] 前端集成与全链验收 ([#200](https://github.com/Xtosunalive/Cheeses/issues/200)) ([#205](https://github.com/Xtosunalive/Cheeses/issues/205)) ([32bb3bb](https://github.com/Xtosunalive/Cheeses/commit/32bb3bbfdb20ebd438e6269888ebc9fb7c376839dea7e380912b6c716f14f6cc))


### Bug Fixes

* **auth:** 修复切库清缓存后认证态未重拉导致误落入知识库读取异常的问题 ([#187](https://github.com/Xtosunalive/Cheeses/issues/187)) ([2aed0d5](https://github.com/Xtosunalive/Cheeses/commit/2aed0d558eab41e1b2c47e15a324c018b5183dda7ac83286e325afd94096b6d8))
* **auth:** 修复切库清缓存后认证态未重拉导致误落入知识库读取异常的问题（[#186](https://github.com/Xtosunalive/Cheeses/issues/186)） ([2aed0d5](https://github.com/Xtosunalive/Cheeses/commit/2aed0d558eab41e1b2c47e15a324c018b5183dda7ac83286e325afd94096b6d8))
* **v3.8:** clean up W1 review residuals and contract drift ([#190](https://github.com/Xtosunalive/Cheeses/issues/190)) ([#194](https://github.com/Xtosunalive/Cheeses/issues/194)) ([1da968c](https://github.com/Xtosunalive/Cheeses/commit/1da968cf76b9db0c28b0a0de92c5f093ef849861b54202faaa0f083e5d6abf10))
* **v3.8:** resolve W3 re-review findings A/B/C for orphan summaries, pii_blocked retry & library-switch epoch ([#195](https://github.com/Xtosunalive/Cheeses/issues/195)) ([#204](https://github.com/Xtosunalive/Cheeses/issues/204)) ([a2cd18c](https://github.com/Xtosunalive/Cheeses/commit/a2cd18cbf97c06e37a75677290321e950106adca70d9b75beda592555cdc7e82))
* **v3.8:** resolve W3 review findings for summary cache, PII fence, job error & status ([#195](https://github.com/Xtosunalive/Cheeses/issues/195)) ([#199](https://github.com/Xtosunalive/Cheeses/issues/199)) ([cfabfe9](https://github.com/Xtosunalive/Cheeses/commit/cfabfe96cab68b2b01116bdd0bceeb6bdfc4d87929a8fee8e06ab48a8a1076d5))
* **v3.8:** trigger incremental embeddings on enable/sync and clear stale vectors on backup restore ([#200](https://github.com/Xtosunalive/Cheeses/issues/200)) ([#207](https://github.com/Xtosunalive/Cheeses/issues/207)) ([1c8471e](https://github.com/Xtosunalive/Cheeses/commit/1c8471e5977c99e2a9420c23d21a48e3059dfc64dc7cd07395b6eed519b37d83))

## [3.7.0](https://github.com/Xtosunalive/Cheeses/compare/v3.6.2...v3.7.0) (2026-12-24)


### Features

* **evidence:** 事件候选程序状态机与失效降级（v3.7 W4） ([#176](https://github.com/Xtosunalive/Cheeses/issues/176)) ([f511161](https://github.com/Xtosunalive/Cheeses/commit/f5111614b53731f298e75f6ca1a98e1c6bd18bbc23c93d961a31081f1d47e433))
* **evidence:** 修复 v3.7 组状态投影、原文失效提示与测试时间夹具 ([#182](https://github.com/Xtosunalive/Cheeses/issues/182)) ([e7fd426](https://github.com/Xtosunalive/Cheeses/commit/e7fd42633dd7eb06e0c3829ae61eb231d5c53ec12f0ee5f4e73567f730ad679b))
* **evidence:** 动态知识包、对照原文与内置 AI 受限复用（v3.7 W5 [#177](https://github.com/Xtosunalive/Cheeses/issues/177)） ([8c1294d](https://github.com/Xtosunalive/Cheeses/commit/8c1294d26105180c4710dae41e6a97b8656a1beb54ba63343cb6e8adf6b104fb))
* **evidence:** 动态知识包、对照原文与内置 AI 受限复用（v3.7 W5） ([#178](https://github.com/Xtosunalive/Cheeses/issues/178)) ([8c1294d](https://github.com/Xtosunalive/Cheeses/commit/8c1294d26105180c4710dae41e6a97b8656a1beb54ba63343cb6e8adf6b104fb))
* **evidence:** 历史证据契约与协作库 2.3.0 无损升级（v3.7 W1） ([#169](https://github.com/Xtosunalive/Cheeses/issues/169)) ([9acc1fe](https://github.com/Xtosunalive/Cheeses/commit/9acc1fe848be1f64619841849d77610293f711d66ec6977965a2a433cbc125eb))
* **evidence:** 实扫自动采集与历史连续性（v3.7 W2） ([#172](https://github.com/Xtosunalive/Cheeses/issues/172)) ([6632158](https://github.com/Xtosunalive/Cheeses/commit/663215839d633813e3cda6f983b88eeac62014d2b3c857e1f048c9e6616f89cb)), closes [#171](https://github.com/Xtosunalive/Cheeses/issues/171)
* **evidence:** 按库授权自动整理候选证据组（v3.7 W3） ([#174](https://github.com/Xtosunalive/Cheeses/issues/174)) ([0beaf6e](https://github.com/Xtosunalive/Cheeses/commit/0beaf6e890f5574d72e1e7c62c139991e80c12b392883578222953787df4e66f))


### Bug Fixes

* **evidence:** 修复 E3/E4 删除成员文档后知识包误当权限隐藏的问题 ([#183](https://github.com/Xtosunalive/Cheeses/issues/183)) ([88e29b1](https://github.com/Xtosunalive/Cheeses/commit/88e29b1c78021cec254cace29dd97cee39537b517ec857390da3e18cf9614764))
* **hooks:** detect all-zero SHA-256 refs in pre-push and add regression test ([48e53a1](https://github.com/Xtosunalive/Cheeses/commit/48e53a1df71afef6fdc79acb864cb7c6d7d1ddead4d83fe2a805b97b1f00819e))
