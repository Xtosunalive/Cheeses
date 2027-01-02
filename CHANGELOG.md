# Changelog

## [3.16.0](https://github.com/Xtosunalive/Cheeses/compare/v3.15.0...v3.16.0) (2027-01-02)


### Features

* **v3.16:** W1 启动脚本、回环默认免登录、无库欢迎页与只读示例库 ([#340](https://github.com/Xtosunalive/Cheeses/issues/340)) ([#341](https://github.com/Xtosunalive/Cheeses/issues/341)) ([75c7ce4](https://github.com/Xtosunalive/Cheeses/commit/75c7ce4a46e76dba521f6686f4823009578f9a8df9ae5e7ddd7aad559cf7ed66))
* **v3.16:** W2 单人清爽外壳、做活搜索首屏、原段存为概念与无双链体验 ([#343](https://github.com/Xtosunalive/Cheeses/issues/343)) ([#344](https://github.com/Xtosunalive/Cheeses/issues/344)) ([47b3703](https://github.com/Xtosunalive/Cheeses/commit/47b3703b136736663124010a788e6f4244c28e7cb4a5d39d76e175db93d17dac))
* **v3.16:** W3 MCP 30 秒首连、0 域纯目录令牌、本机模型探测与新版 README/架构文档 ([#345](https://github.com/Xtosunalive/Cheeses/issues/345)) ([#346](https://github.com/Xtosunalive/Cheeses/issues/346)) ([acc7879](https://github.com/Xtosunalive/Cheeses/commit/acc787939d185795da53ff554f5afae4d2bf1d1750126c96db89a2806eab97a8))
* **v3.16:** 落地 W1 启动脚本、回环默认免登录、无库欢迎页与只读示例库 ([#340](https://github.com/Xtosunalive/Cheeses/issues/340)) ([75c7ce4](https://github.com/Xtosunalive/Cheeses/commit/75c7ce4a46e76dba521f6686f4823009578f9a8df9ae5e7ddd7aad559cf7ed66))

## [3.15.0](https://github.com/Xtosunalive/Cheeses/compare/v3.14.5...v3.15.0) (2027-01-02)


### Features

* **mcp:** 实现 search_memory 只读证据记忆编排入口 ([#333](https://github.com/Xtosunalive/Cheeses/issues/333)) ([#334](https://github.com/Xtosunalive/Cheeses/issues/334)) ([8a5132d](https://github.com/Xtosunalive/Cheeses/commit/8a5132d57ba6a2292adf044a1e995da10c7e640faeaa4dc47ad6615cb7fda355))


### Bug Fixes

* **passages:** 原段 FTS 补齐英文停用词过滤与拉丁实词宽松 OR 回退 ([#336](https://github.com/Xtosunalive/Cheeses/issues/336)) ([#337](https://github.com/Xtosunalive/Cheeses/issues/337)) ([10f3ff0](https://github.com/Xtosunalive/Cheeses/commit/10f3ff0f65ecd36f68c405fc156bcd0bfbc74272a92418db08cbb358efcc3303))

## [3.14.5](https://github.com/Xtosunalive/Cheeses/compare/v3.14.4...v3.14.5) (2027-01-01)


### Bug Fixes

* **cleanup:** 移除已退役 v3.7 历史证据八表、ai_processing 与旧安全配置兼容层 ([#331](https://github.com/Xtosunalive/Cheeses/issues/331)) ([#332](https://github.com/Xtosunalive/Cheeses/issues/332)) ([ea757d2](https://github.com/Xtosunalive/Cheeses/commit/ea757d259793aee913ff301e06e38f01205ab66addb0a9e178be37a97ba44e0b))
* **glossary:** 别名词典抽屉新增「来自概念」只读汇总页签并支持跳转编辑 ([#318](https://github.com/Xtosunalive/Cheeses/issues/318)) ([#324](https://github.com/Xtosunalive/Cheeses/issues/324)) ([f9d8f93](https://github.com/Xtosunalive/Cheeses/commit/f9d8f9341d22beb9d341d745e0b5b904af0b475fe33329046df4a0578293be13))
* **glossary:** 含来源变更引用的证据分组默认展开并在分组头标记 ([#319](https://github.com/Xtosunalive/Cheeses/issues/319)) ([#320](https://github.com/Xtosunalive/Cheeses/issues/320)) ([874f66c](https://github.com/Xtosunalive/Cheeses/commit/874f66c77819d82a2e1ebbe89c6ea6ea4d0fa7a9622de3ba176bf1d56c45c59d))
* **glossary:** 来源变更无法唯一匹配时提供就地重定位与快捷入口 ([#325](https://github.com/Xtosunalive/Cheeses/issues/325)) ([#326](https://github.com/Xtosunalive/Cheeses/issues/326)) ([bba1cd6](https://github.com/Xtosunalive/Cheeses/commit/bba1cd6f94e583ceeb2076606aa4ae71b2e86b33b24cb0789f7ac417d39059d1))
* **runtime:** 新增跨进程库级排他锁、向量内存矩阵缓存与生产单端口静态托管 ([#328](https://github.com/Xtosunalive/Cheeses/issues/328)) ([#330](https://github.com/Xtosunalive/Cheeses/issues/330)) ([8afd46d](https://github.com/Xtosunalive/Cheeses/commit/8afd46d0c5ac67a6ecb1c277c34de7f6fe8a056873889c93f3bac52e53fbacef))
* **search:** 检索扩展接入概念别名并收口词典职责与 MCP 隔离 ([#318](https://github.com/Xtosunalive/Cheeses/issues/318)) ([#323](https://github.com/Xtosunalive/Cheeses/issues/323)) ([37b213a](https://github.com/Xtosunalive/Cheeses/commit/37b213a8565506cfd57b361d98e9ea4b983a1910151cc624fbf3ee04b633b274))
* **security:** 升级高危依赖并加固写接口同源校验、反代头、SSRF 与 PII 规则 ([#327](https://github.com/Xtosunalive/Cheeses/issues/327)) ([#329](https://github.com/Xtosunalive/Cheeses/issues/329)) ([c31c416](https://github.com/Xtosunalive/Cheeses/commit/c31c4165b0f6a4cbce5cc11ac58396f2bbb8d96f6a39943557968f350c1be90b))

## [3.14.4](https://github.com/Xtosunalive/Cheeses/compare/v3.14.3...v3.14.4) (2026-12-31)


### Bug Fixes

* **search:** 同步左右栏 AI 摘要状态并统一原段卡折叠交互 ([#314](https://github.com/Xtosunalive/Cheeses/issues/314)) ([#315](https://github.com/Xtosunalive/Cheeses/issues/315)) ([83ddc0f](https://github.com/Xtosunalive/Cheeses/commit/83ddc0f8ea5b8ab2772ad3ec7de3d7f3c952dbc6e240c5f6072c38acb0b48d06))
* **search:** 改用 Tailwind line-clamp-8 修复 React 19 内联 WebkitLineClamp 失效 ([#309](https://github.com/Xtosunalive/Cheeses/issues/309)) ([#313](https://github.com/Xtosunalive/Cheeses/issues/313)) ([b522fdd](https://github.com/Xtosunalive/Cheeses/commit/b522fddbb310d6f9b500251cf8b8063d6fd39a528df70d7bcebf451ff15aa620))
* **search:** 默认折叠超长原段卡并支持展开全文 ([#309](https://github.com/Xtosunalive/Cheeses/issues/309)) ([#311](https://github.com/Xtosunalive/Cheeses/issues/311)) ([98204b9](https://github.com/Xtosunalive/Cheeses/commit/98204b9dd485c1e81e098937e5e0266a35d1609d61ac58e6262667d7979e7205))

## [3.14.3](https://github.com/Xtosunalive/Cheeses/compare/v3.14.2...v3.14.3) (2026-12-31)


### Bug Fixes

* 恢复损坏的向量库，隔离按需摘要并优化引用读取 ([#307](https://github.com/Xtosunalive/Cheeses/issues/307)) ([5d3ae3c](https://github.com/Xtosunalive/Cheeses/commit/5d3ae3ca658f50e290ec3b0dc574fbb5045ecf344eee0b77a518328a080c5124))

## [3.14.2](https://github.com/Xtosunalive/Cheeses/compare/v3.14.1...v3.14.2) (2026-12-30)


### Bug Fixes

* 修正引用漂移定位、备份预检计数和关键词索引状态 ([#302](https://github.com/Xtosunalive/Cheeses/issues/302)) ([57cf9af](https://github.com/Xtosunalive/Cheeses/commit/57cf9af17b4eae82220a4bf2700743d3f29489936283d3a8d77477f49c887abf))
* 修正补丁路线与同头 CI 重跑判定 ([#297](https://github.com/Xtosunalive/Cheeses/issues/297)) ([#305](https://github.com/Xtosunalive/Cheeses/issues/305)) ([9e872ac](https://github.com/Xtosunalive/Cheeses/commit/9e872acb7249fd5458293ee989c99fa9f0fb2cdee61bcbd69ee8364847a735c5))
* 补齐独立复核证据与交付门禁，统一流程接续 ([#300](https://github.com/Xtosunalive/Cheeses/issues/300)) ([#306](https://github.com/Xtosunalive/Cheeses/issues/306)) ([c36fbe9](https://github.com/Xtosunalive/Cheeses/commit/c36fbe9ed98472db1e28f9b1ca435b96f9178e62b03fd504c697d27ca7be9bcf))

## [3.14.1](https://github.com/Xtosunalive/Cheeses/compare/v3.14.0...v3.14.1) (2026-12-29)


### Bug Fixes

* **mcp:** allow unlocked owner passage exposure ([#286](https://github.com/Xtosunalive/Cheeses/issues/286)) ([#287](https://github.com/Xtosunalive/Cheeses/issues/287)) ([153baa0](https://github.com/Xtosunalive/Cheeses/commit/153baa0773803947612f418cb02f833a2f126ace6a0767b4529efedc12c82ea2))
* **v3.14:** address final review blockers ([#290](https://github.com/Xtosunalive/Cheeses/issues/290)) ([#292](https://github.com/Xtosunalive/Cheeses/issues/292)) ([64df1b7](https://github.com/Xtosunalive/Cheeses/commit/64df1b728f787ae267f775444a32006a4739a2bc2c3f35492a0baf00590f5b23))
* **v3.14:** resolve walkthrough display defects ([#290](https://github.com/Xtosunalive/Cheeses/issues/290)) ([#291](https://github.com/Xtosunalive/Cheeses/issues/291)) ([c3c74f7](https://github.com/Xtosunalive/Cheeses/commit/c3c74f7d04052d6615bc4a61cfac198ff9d9a9265fa19c1a6078ec2b4b3b8dce))
* **v3.15:** consolidate walkthrough followup ux ([#298](https://github.com/Xtosunalive/Cheeses/issues/298)) ([#299](https://github.com/Xtosunalive/Cheeses/issues/299)) ([5ee4862](https://github.com/Xtosunalive/Cheeses/commit/5ee486210a26e3290794df1c6db688665e8d87e48916babd0a02d414c3823179))
* **v3.15:** optimize followup walkthrough ux ([#293](https://github.com/Xtosunalive/Cheeses/issues/293)) ([#294](https://github.com/Xtosunalive/Cheeses/issues/294)) ([d69188d](https://github.com/Xtosunalive/Cheeses/commit/d69188d52dc64d7671911b9437309848ff08febc54e053109dc89c7805452198))
* **v3.15:** resolve bare wikilink titles ([#295](https://github.com/Xtosunalive/Cheeses/issues/295)) ([#296](https://github.com/Xtosunalive/Cheeses/issues/296)) ([14e9704](https://github.com/Xtosunalive/Cheeses/commit/14e97045dd2c13ae4743534acd609765f9173da33b39ad08a8ccb88763ac9310))

## [3.14.0](https://github.com/Xtosunalive/Cheeses/compare/v3.13.0...v3.14.0) (2026-12-28)


### Features

* **v3.14:** align read locators and add inbox bulk sync ([#274](https://github.com/Xtosunalive/Cheeses/issues/274)) ([#281](https://github.com/Xtosunalive/Cheeses/issues/281)) ([3ee2fae](https://github.com/Xtosunalive/Cheeses/commit/3ee2fae678bee0476dcebaa2f3b4abaca434b2db1bb29de2702b869cc46f0da9))
* **v3.14:** validate full-chain anchoring ([#275](https://github.com/Xtosunalive/Cheeses/issues/275)) ([#282](https://github.com/Xtosunalive/Cheeses/issues/282)) ([339ed9e](https://github.com/Xtosunalive/Cheeses/commit/339ed9ec9dd94a7c58f4e56f9dc8f0df4051a50f6d581d0a075c368254a21b02))
* **v3.14:** W1 读时内容寻址锚定引擎、哈希缓存与四读侧透传 ([#262](https://github.com/Xtosunalive/Cheeses/issues/262)) ([#272](https://github.com/Xtosunalive/Cheeses/issues/272)) ([a155eff](https://github.com/Xtosunalive/Cheeses/commit/a155eff5bbd0859887822c0360d327146b6c8cf39f04815f829973839296ea64))


### Bug Fixes

* **ci:** split Quality gate, fast-path docs-only, parallelize E2E with cache, and scope PR Windows gate ([c0de18a](https://github.com/Xtosunalive/Cheeses/commit/c0de18aa1205b7ed277f9ee485926f5e4184d1f8235fb8f060452174f2d46979))
* **ci:** 拆分 Quality 门禁、纯文档秒过、E2E 并行缓存与 Windows 分层提速 ([#268](https://github.com/Xtosunalive/Cheeses/issues/268)) ([c0de18a](https://github.com/Xtosunalive/Cheeses/commit/c0de18aa1205b7ed277f9ee485926f5e4184d1f8235fb8f060452174f2d46979))
* **v3.14:** reject duplicate substring hits ([#276](https://github.com/Xtosunalive/Cheeses/issues/276)) ([#280](https://github.com/Xtosunalive/Cheeses/issues/280)) ([e0d609c](https://github.com/Xtosunalive/Cheeses/commit/e0d609c2761926b981eec9bcf2566096837e53715e932f9a4a3ef519b177f27f))

## [3.13.0](https://github.com/Xtosunalive/Cheeses/compare/v3.12.0...v3.13.0) (2026-12-27)


### Features

* **v3.13:** W1 全站黑白极简主题与双主题对比度收口（[#250](https://github.com/Xtosunalive/Cheeses/issues/250)） ([#256](https://github.com/Xtosunalive/Cheeses/issues/256)) ([c88c7dc](https://github.com/Xtosunalive/Cheeses/commit/c88c7dc36b85090110df3ad33c1491981056fdbb01ca5f6860fb796ada11df04))
* **v3.13:** W2 拆分 AppWorkspace 并落地合并侧栏外壳（[#251](https://github.com/Xtosunalive/Cheeses/issues/251)） ([#259](https://github.com/Xtosunalive/Cheeses/issues/259)) ([abf56f2](https://github.com/Xtosunalive/Cheeses/commit/abf56f24c8b8909db2f3bc2bf88f32bf0c678d9a09ad30850d2492511c68115f))
* **v3.13:** W3 拆分概念浮卡并收敛阅读页与右栏本文概念（[#252](https://github.com/Xtosunalive/Cheeses/issues/252)） ([#258](https://github.com/Xtosunalive/Cheeses/issues/258)) ([c83ab5a](https://github.com/Xtosunalive/Cheeses/commit/c83ab5ae958bb9b60431e45bdc4487a002d418d86c98be761d7e12eb979e2d0d))
* **v3.13:** W4 五大工作区黑白视觉收敛与超线组件拆分（[#253](https://github.com/Xtosunalive/Cheeses/issues/253)） ([#260](https://github.com/Xtosunalive/Cheeses/issues/260)) ([0c5706c](https://github.com/Xtosunalive/Cheeses/commit/0c5706c4925aaa2bfc6c11d0223690a5550516dc85b61e6efb5e7431ac15dbe7))
* **v3.13:** W5 回填定版架构拓扑、补齐对比度断言并刷新五主视图视觉基线（[#254](https://github.com/Xtosunalive/Cheeses/issues/254)） ([#261](https://github.com/Xtosunalive/Cheeses/issues/261)) ([350eb90](https://github.com/Xtosunalive/Cheeses/commit/350eb901a291f68810505ea453461d986eed133d8180c7be4f5ef0598b42f8fb))


### Bug Fixes

* 对齐 Mono 字体抗锯齿与图标描边并修复数据源表格长路径挤出列头 ([#263](https://github.com/Xtosunalive/Cheeses/issues/263)) ([4573c61](https://github.com/Xtosunalive/Cheeses/commit/4573c612a0f290f24e83b0cc4fd377b09d776a4c3fdaba8e77352fc46c5f64bc))

## [3.12.0](https://github.com/Xtosunalive/Cheeses/compare/v3.11.0...v3.12.0) (2026-12-26)


### Features

* **v3.12:** W1 设置与 MCP 视觉收敛、快速接入弹窗与回调边界拆分（[#243](https://github.com/Xtosunalive/Cheeses/issues/243)） ([#246](https://github.com/Xtosunalive/Cheeses/issues/246)) ([ca609e7](https://github.com/Xtosunalive/Cheeses/commit/ca609e7c29cad9458c12954961fe3339646be8a4807d75e0d379c75138ef59f6))
* **v3.12:** W2 MCP 片段按行定位原文、返回复核重查与焦点恢复（[#244](https://github.com/Xtosunalive/Cheeses/issues/244)） ([#248](https://github.com/Xtosunalive/Cheeses/issues/248)) ([33b7c90](https://github.com/Xtosunalive/Cheeses/commit/33b7c909ca7449c1e08162077929a91dab2a00186c500b116b4f9f9487ace358))


### Bug Fixes

* 修复返页策略 500 重试丢现场、补齐往返 E2E 并刷新 MCP 视觉基线 ([#249](https://github.com/Xtosunalive/Cheeses/issues/249)) ([6cab946](https://github.com/Xtosunalive/Cheeses/commit/6cab946ba802b8f572862d4186882c135dde2dc09f376dfac627b8f97a363b16))

## [3.11.0](https://github.com/Xtosunalive/Cheeses/compare/v3.10.0...v3.11.0) (2026-12-26)


### Features

* **v3.11:** W1 共享鲜度契约锁签名、合并概念详情记录 Tab 与拆分超线组件（[#235](https://github.com/Xtosunalive/Cheeses/issues/235)） ([#239](https://github.com/Xtosunalive/Cheeses/issues/239)) ([d994df2](https://github.com/Xtosunalive/Cheeses/commit/d994df2f501bf3c5d3c25e256a156572ee679ea843357107d93e07ff609f174c))
* **v3.11:** W2 概念来源鲜度检测、原地对比同步与 MCP 鲜度透传 ([#240](https://github.com/Xtosunalive/Cheeses/issues/240)) ([e192132](https://github.com/Xtosunalive/Cheeses/commit/e192132fcc63a7a9016139d28a496f93ebedb1aa6640693c9819276559bf605c))
* **v3.11:** W3 合并 MCP 检索测试、新增最近调用记录与纯只读快速接入 ([#241](https://github.com/Xtosunalive/Cheeses/issues/241)) ([06820a7](https://github.com/Xtosunalive/Cheeses/commit/06820a7bbfaaaaf88c6743457c6167d92186132c9f9422f9bd5904d12f8dab5f))


### Bug Fixes

* **pending:** 已缓存按需 L0 简介的待确认概念纳入可直接确认与批量确认并清理 VAL-03 文案 ([#234](https://github.com/Xtosunalive/Cheeses/issues/234)) ([ddd1b2b](https://github.com/Xtosunalive/Cheeses/commit/ddd1b2b6b79269e7c50944d0d677b4eaf8bb5ffdfde553834f400c368d94d495))
* **v3.11:** 修复仅看待更新筛选后组卡右上角 count 未同步及 1024px 对比卡单列折行 ([#236](https://github.com/Xtosunalive/Cheeses/issues/236)) ([3852770](https://github.com/Xtosunalive/Cheeses/commit/38527706073b40b1b521b592fd723263df285fa878fee7d1447d0cfa6974f991))
* 修复仅看待更新筛选后组卡右上角计数未同步及 1024px 对比卡折行 ([#242](https://github.com/Xtosunalive/Cheeses/issues/242)) ([3852770](https://github.com/Xtosunalive/Cheeses/commit/38527706073b40b1b521b592fd723263df285fa878fee7d1447d0cfa6974f991))

## [3.10.0](https://github.com/Xtosunalive/Cheeses/compare/v3.9.0...v3.10.0) (2026-12-26)


### Features

* **v3.10:** W1 清旧退役包——整链退役 v3.7 历史证据链路、后台摘要队列与 MCP l1_gaps（[#222](https://github.com/Xtosunalive/Cheeses/issues/222)） ([#223](https://github.com/Xtosunalive/Cheeses/issues/223)) ([f88aea2](https://github.com/Xtosunalive/Cheeses/commit/f88aea29492e927e0234afcc0ce917fb10e20e0d02704d6b045cd9bbda1c64c3))
* **v3.10:** W2 模型槽位 3 合 2、2A 黑名单免许可与设置页瘦身（[#224](https://github.com/Xtosunalive/Cheeses/issues/224)） ([#226](https://github.com/Xtosunalive/Cheeses/issues/226)) ([81f289c](https://github.com/Xtosunalive/Cheeses/commit/81f289cd583a61cc3180d54c9f4e9de5e08880b65a13775c4181769adb83ad6b))
* **v3.10:** W3 1A 按需即时 AI 与哈希缓存及终验（[#227](https://github.com/Xtosunalive/Cheeses/issues/227)） ([#228](https://github.com/Xtosunalive/Cheeses/issues/228)) ([09e8581](https://github.com/Xtosunalive/Cheeses/commit/09e85811385b62d57a42df5de3a3e246612c19be822065a169802d1bf3c62b73))
* **v3.10:** 闭环 W0-W2 外部复核发现（策略写入口、旧覆写保护、真实旧库备份测试与计数格式）（[#224](https://github.com/Xtosunalive/Cheeses/issues/224)） ([#229](https://github.com/Xtosunalive/Cheeses/issues/229)) ([cbba8b2](https://github.com/Xtosunalive/Cheeses/commit/cbba8b24e3e7b3adf6a555dfc15ba966168646c4b34dbf548188010a2aa80417))


### Bug Fixes

* **v3.10:** 闭环 W0-W2 外部复核发现（策略写入口、旧覆写保护、真实旧库备份测试与计数格式）（[#224](https://github.com/Xtosunalive/Cheeses/issues/224)） ([cbba8b2](https://github.com/Xtosunalive/Cheeses/commit/cbba8b24e3e7b3adf6a555dfc15ba966168646c4b34dbf548188010a2aa80417))
* **v3.10:** 闭环 W3 合入后复核 4 项必改（[#227](https://github.com/Xtosunalive/Cheeses/issues/227)） ([#231](https://github.com/Xtosunalive/Cheeses/issues/231)) ([02fb225](https://github.com/Xtosunalive/Cheeses/commit/02fb2253211f9b98cd199cb5c625e26f2c43008bc33d2f2a675462a4406e4f58))
* **v3.10:** 闭环 W3 合入后复核 4 项必改（写缓存前重验、搜索重核验、删文清孤儿与手写保留重算）（[#227](https://github.com/Xtosunalive/Cheeses/issues/227)） ([02fb225](https://github.com/Xtosunalive/Cheeses/commit/02fb2253211f9b98cd199cb5c625e26f2c43008bc33d2f2a675462a4406e4f58))

## [3.9.0](https://github.com/Xtosunalive/Cheeses/compare/v3.8.0...v3.9.0) (2026-12-25)


### Features

* **v3.9:** W1 清噪去冗——AST 双链去噪与整链退役 WakeupPanel ([#209](https://github.com/Xtosunalive/Cheeses/issues/209)) ([#210](https://github.com/Xtosunalive/Cheeses/issues/210)) ([94360c1](https://github.com/Xtosunalive/Cheeses/commit/94360c1912b31cb015e68d21cf5d6158252d976e035a850a3588f657b6d5733d))
* **v3.9:** W2 文档只读富渲染——unified + remark-parse + remark-gfm（[#145](https://github.com/Xtosunalive/Cheeses/issues/145) / [#212](https://github.com/Xtosunalive/Cheeses/issues/212)） ([#213](https://github.com/Xtosunalive/Cheeses/issues/213)) ([f2adbfd](https://github.com/Xtosunalive/Cheeses/commit/f2adbfddb130e5be510d3f5fb16d01d4c2e4005cd684c4ce8a497c7123f7f012))
* **v3.9:** W3 L0 简介预填与终验收官（ADR-129 / AC-R2-13 / [#215](https://github.com/Xtosunalive/Cheeses/issues/215)） ([#216](https://github.com/Xtosunalive/Cheeses/issues/216)) ([c32df7d](https://github.com/Xtosunalive/Cheeses/commit/c32df7d6c59f5e5be5117222ac240e0649a0b483a8ddd1b019a7e5717f2f5f45))


### Bug Fixes

* **v3.9:** W1 复核必改清零——按读者可见性过滤双链与路径形态语法去噪 ([#209](https://github.com/Xtosunalive/Cheeses/issues/209)) ([#214](https://github.com/Xtosunalive/Cheeses/issues/214)) ([74099b8](https://github.com/Xtosunalive/Cheeses/commit/74099b802ed26d09a9054761a2261cad4fd1ab73599eb72e0ae4f744dc4b94c7))
* **v3.9:** 消除待确认概念确认后卸载前重拉 404 竞态（[#215](https://github.com/Xtosunalive/Cheeses/issues/215)） ([#217](https://github.com/Xtosunalive/Cheeses/issues/217)) ([a620dd0](https://github.com/Xtosunalive/Cheeses/commit/a620dd0c7f5c81fff954f2dff3e6dcdd611ff533085f089a67bbea8f826cf15f))
* **v3.9:** 非 .md 文件后缀双链去噪、摘要错误码中文化与分层摘要暂停保留缓存（[#218](https://github.com/Xtosunalive/Cheeses/issues/218)） ([#219](https://github.com/Xtosunalive/Cheeses/issues/219)) ([18c04d9](https://github.com/Xtosunalive/Cheeses/commit/18c04d9a83862c858495c867401a00943517fdb297c464f01959ed7c345bb33f))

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
