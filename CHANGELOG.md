# Changelog

## [2.14.1](https://github.com/antongulin/robin/compare/v2.14.0...v2.14.1) (2026-12-25)


### Bug Fixes

* **deps:** update undici and form-data ([#177](https://github.com/antongulin/robin/issues/177)) ([38223f5](https://github.com/antongulin/robin/commit/38223f5d6384cd8eb72793ae489a85c05725735a)), closes [#161](https://github.com/antongulin/robin/issues/161)
* **install:** recognize a quoted Robin line and fit the closing text to a kept workflow ([#178](https://github.com/antongulin/robin/issues/178)) ([2f2f5ce](https://github.com/antongulin/robin/commit/2f2f5cef5947968ed3f714e13a76786cf2829033)), closes [#160](https://github.com/antongulin/robin/issues/160)
* **llm:** keep the agent review when the model calls a tool in the final answer ([#180](https://github.com/antongulin/robin/issues/180)) ([25dc482](https://github.com/antongulin/robin/commit/25dc482a0fd0e07a91df1dac311371aa08cdb543)), closes [#175](https://github.com/antongulin/robin/issues/175)
* **llm:** stop early at Anthropic's monthly spend cap ([#179](https://github.com/antongulin/robin/issues/179)) ([2162f15](https://github.com/antongulin/robin/commit/2162f15531a72d8a666b740f0f4badd70e013da2)), closes [#169](https://github.com/antongulin/robin/issues/169)


### Documentation

* **advanced:** name Anthropic's spend cap among the permanent 429s ([c56dd75](https://github.com/antongulin/robin/commit/c56dd75546e53edbabec9e7477e24f773e560992)), closes [#169](https://github.com/antongulin/robin/issues/169)
* say what Claude and GPT-6 do with limits, timeouts and addresses ([beac9d7](https://github.com/antongulin/robin/commit/beac9d72bde3f4ba40b58a4c95196115fbf4d9cf)), closes [#169](https://github.com/antongulin/robin/issues/169)
* say what happens when the model calls a tool in the final answer ([7be5038](https://github.com/antongulin/robin/commit/7be5038bed145369cc748be28f6f52cd71bb6e22)), closes [#175](https://github.com/antongulin/robin/issues/175)

## [2.14.0](https://github.com/antongulin/robin/compare/v2.13.7...v2.14.0) (2026-12-24)


### Features

* **action:** let an account queue pick the LLM account for a review ([#167](https://github.com/antongulin/robin/issues/167)) ([d0fa009](https://github.com/antongulin/robin/commit/d0fa00915ef063e72dddc34379e998b64448858c)), closes [#163](https://github.com/antongulin/robin/issues/163)
* **llm:** review with GPT-6 through OpenAI's Responses API ([#172](https://github.com/antongulin/robin/issues/172)) ([83b7359](https://github.com/antongulin/robin/commit/83b73594ce948eef6563cc0cd96ed76f0c720a2d)), closes [#165](https://github.com/antongulin/robin/issues/165)
* **llm:** talk to Claude through Anthropic's Messages API ([#166](https://github.com/antongulin/robin/issues/166)) ([02bdb75](https://github.com/antongulin/robin/commit/02bdb756590580d940fe55e575ac5b35275995e9)), closes [#164](https://github.com/antongulin/robin/issues/164)


### Bug Fixes

* **llm:** keep the agent review when the provider rejects tool_choice "none" ([#174](https://github.com/antongulin/robin/issues/174)) ([9867d1d](https://github.com/antongulin/robin/commit/9867d1dfbf7e13522dd337bed249433418d00719)), closes [#173](https://github.com/antongulin/robin/issues/173)
* **llm:** send OpenCode's pay-as-you-go address its native effort field ([#170](https://github.com/antongulin/robin/issues/170)) ([06b54b7](https://github.com/antongulin/robin/commit/06b54b768b6c31e99e2b4fa40c9f3226c3bb5ef0))


### Documentation

* **advanced:** list OpenCode's pay-as-you-go address ([6d4b4d5](https://github.com/antongulin/robin/commit/6d4b4d50d8f85cfb51100ddbfd8267aa37bbb763))

## [2.13.7](https://github.com/antongulin/robin/compare/v2.13.6...v2.13.7) (2026-12-22)


### Documentation

* **installer:** describe the edge cases of a second run ([#157](https://github.com/antongulin/robin/issues/157)) ([84b427c](https://github.com/antongulin/robin/commit/84b427c96d53ea607d0d1b0af9eee18ad33855ef))
* **readme:** cover existing setups in the setup prompt ([#162](https://github.com/antongulin/robin/issues/162)) ([758b406](https://github.com/antongulin/robin/commit/758b4061380d91c62816fd844b82e9ab9d83c3af))
* **readme:** give newcomers one path to a first review ([#155](https://github.com/antongulin/robin/issues/155)) ([e48a024](https://github.com/antongulin/robin/commit/e48a024eb0a6339625fcb9da751b94120b4ac860)), closes [#147](https://github.com/antongulin/robin/issues/147)
* **readme:** make the setup prompt lead to a first review ([#159](https://github.com/antongulin/robin/issues/159)) ([8746950](https://github.com/antongulin/robin/commit/8746950e98226cf2391abbb958aceb252615f68b)), closes [#148](https://github.com/antongulin/robin/issues/148)

## [2.13.6](https://github.com/antongulin/robin/compare/v2.13.5...v2.13.6) (2026-12-22)


### Bug Fixes

* **installer:** keep a customized workflow on a second run ([#156](https://github.com/antongulin/robin/issues/156)) ([698e0c7](https://github.com/antongulin/robin/commit/698e0c7928db809581ab7bf10c960c83c03ede68)), closes [#152](https://github.com/antongulin/robin/issues/152)


### Documentation

* say what request-changes does in the standard workflow ([#154](https://github.com/antongulin/robin/issues/154)) ([7dc66e2](https://github.com/antongulin/robin/commit/7dc66e2531a689467d1c5805682e47a06d3bdf23))
* say where to set request-changes for PAT advisor mode ([432c804](https://github.com/antongulin/robin/commit/432c804f6993a1788a4a0ffd218f0938883e2b05))
* **security:** say that agent mode also sends the files it reads ([1a5a572](https://github.com/antongulin/robin/commit/1a5a572469af7f865d9623a4af2ac1c23889e8d3))
* **skill:** describe what Robin can read in both agent modes ([a32e5e6](https://github.com/antongulin/robin/commit/a32e5e6b77ff7547c6787eee2dc8fa22800a3c5c)), closes [#150](https://github.com/antongulin/robin/issues/150)

## [2.13.5](https://github.com/antongulin/robin/compare/v2.13.4...v2.13.5) (2026-11-23)


### Bug Fixes

* **agent:** skip excluded reads and repair an unparseable final answer ([#144](https://github.com/antongulin/robin/issues/144)) ([565c743](https://github.com/antongulin/robin/commit/565c74348df2d5b5e690b076b2f4cc811222ad1d)), closes [#143](https://github.com/antongulin/robin/issues/143)
* **llm:** log stalled provider attempts and name reasoning-exhausted output ([#146](https://github.com/antongulin/robin/issues/146)) ([297b52d](https://github.com/antongulin/robin/commit/297b52d26dddfa38d10425687e9c7de99224806d)), closes [#141](https://github.com/antongulin/robin/issues/141) [#142](https://github.com/antongulin/robin/issues/142)


### Documentation

* **agent:** note the bundle is CI-checked and refine the repair wording ([666f881](https://github.com/antongulin/robin/commit/666f881d165cf2c21c5ea3249a0d65a23ca0ee0f))
* describe what llm-timeout-ms bounds in the input and troubleshooting tables ([76f7e93](https://github.com/antongulin/robin/commit/76f7e9301d8e820f19942f037c74529fd7ad4f3b))

## [2.13.4](https://github.com/antongulin/robin/compare/v2.13.3...v2.13.4) (2026-11-22)


### Bug Fixes

* **llm:** keep the ordinary schedule for OpenRouter's free daily quota ([#136](https://github.com/antongulin/robin/issues/136)) ([e50d0b0](https://github.com/antongulin/robin/commit/e50d0b0951af1132cd36e0bb102ba7fc00baf293))
* **llm:** support Mistral reasoning effort and content-part replies ([#138](https://github.com/antongulin/robin/issues/138)) ([35d134c](https://github.com/antongulin/robin/commit/35d134c0d4ea38f714c78b73f3b23888047c1976))


### Documentation

* state the router stall threshold and retry waits ([3664a23](https://github.com/antongulin/robin/commit/3664a23ab8096dbf944f11e518f796bd692eeee2))

## [2.13.3](https://github.com/antongulin/robin/compare/v2.13.2...v2.13.3) (2026-11-07)


### Bug Fixes

* **llm:** back off longer on provider rate limits ([#131](https://github.com/antongulin/robin/issues/131)) ([5a6bd77](https://github.com/antongulin/robin/commit/5a6bd77e3aee79fca5b5bdbb935fd1386108e226)). A provider HTTP 429 is usually a short capacity burst, so Robin now makes up to six attempts in total (five retries, waiting 5/10/20/40/60 s) instead of the previous three attempts (about 6 s of waits) for a fixed model or five attempts (3/6/9/12 s waits) for OpenRouter router models; a `Retry-After` header can lengthen a wait (capped at 60 s) but never shorten it. Quota and billing 429s such as `insufficient_quota`, and every other failure, keep the previous retry behavior.

## [2.13.2](https://github.com/antongulin/robin/compare/v2.13.1...v2.13.2) (2026-11-01)

> [!IMPORTANT]
> The estimated request-budget guard now defaults to **`off`**, superseding the request-budget default in v2.13.0 and v2.13.1. When `max-output-tokens` is unset, the provider/model chooses the output cap.
>
> Set a positive `estimated-request-token-budget` to enable the guard and its safety headroom. With the guard enabled and `max-output-tokens` unset, Robin derives an output cap from that budget. Explicit output and diff caps, agent turn limits and deadlines still apply. See [request budgets](https://github.com/antongulin/robin/blob/main/docs/ADVANCED.md#estimated-request-budget).

### Bug Fixes

* make request budgets opt-in and bound agent recovery ([#129](https://github.com/antongulin/robin/issues/129)) ([a926f48](https://github.com/antongulin/robin/commit/a926f4871ed80d5e1d4ab26c61d7d4c8812025d0))


### Documentation

* clarify limits with request estimation disabled ([556b3b8](https://github.com/antongulin/robin/commit/556b3b825b15bcf2fc35fc43a16fb96d33618ae9))

## [2.13.1](https://github.com/antongulin/robin/compare/v2.13.0...v2.13.1) (2026-10-31)


### Bug Fixes

* keep usage outputs available when model names are secrets ([#127](https://github.com/antongulin/robin/issues/127)) ([9819fc1](https://github.com/antongulin/robin/commit/9819fc16de4aac494e3dbff8e28da941e1b21d08))


### Documentation

* record repository squash merge strategy ([0f0ec48](https://github.com/antongulin/robin/commit/0f0ec48c80eb158bfe2c322f41a9098a004a5e88))

## [2.13.0](https://github.com/antongulin/robin/compare/v2.12.4...v2.13.0) (2026-10-31)

> [!IMPORTANT]
> Unset `agent-mode` now defaults to `auto`. Reviews can use repository tools and consume more model requests, tokens and runner time. Set `agent-mode: off` for diff-only reviews.
>
> Each request defaults to an estimated **256,000-token working budget**, including a **32,000-token output cap** and **16,000** safety headroom. Both raw diff caps default to **500,000 characters**. Choose supported limits for your endpoint; these estimates do not guarantee model capacity. Total usage across turns and retries can exceed the per-request budget.
>
> For the previous single-shot/provider-default output shape, also set `estimated-request-token-budget: off` and leave `max-output-tokens` unset. Explicit output and character caps still apply. See the [migration guide](https://github.com/antongulin/robin/blob/main/docs/ADVANCED.md#default-change-and-migration).

### Features

* enable agent reviews with request budgets and usage reporting ([#125](https://github.com/antongulin/robin/issues/125)) ([e374a03](https://github.com/antongulin/robin/commit/e374a032b0d0ebf9880204ad3db07dc3af209d35))

## [2.12.4](https://github.com/antongulin/robin/compare/v2.12.3...v2.12.4) (2026-10-30)


### Bug Fixes

* fail before the model request when the filtered diff exceeds its cap ([#122](https://github.com/antongulin/robin/issues/122)) ([eb206e0](https://github.com/antongulin/robin/commit/eb206e0db160e72a9d81b69e296556af27d96ad4))


### Documentation

* remove completed 2.0 roadmap ([#121](https://github.com/antongulin/robin/issues/121)) ([9c664a8](https://github.com/antongulin/robin/commit/9c664a87248d1443ea2abf7484c85d72ca1a365e))

## [2.12.3](https://github.com/antongulin/robin/compare/v2.12.2...v2.12.3) (2026-10-21)


### Bug Fixes

* **agent:** preserve private reasoning metadata during replay ([#117](https://github.com/antongulin/robin/issues/117)) ([67cdcb5](https://github.com/antongulin/robin/commit/67cdcb5c932131f82c5a39d56c417257a84b7a4c))

## [2.12.2](https://github.com/antongulin/robin/compare/v2.12.1...v2.12.2) (2026-10-20)


### Bug Fixes

* **diff:** omit encoded binary payloads from native patches ([#115](https://github.com/antongulin/robin/issues/115)) ([b017344](https://github.com/antongulin/robin/commit/b0173443618c9aa350544a3220792d1678ffc9c0))

## [2.12.1](https://github.com/antongulin/robin/compare/v2.12.0...v2.12.1) (2026-10-19)


### Bug Fixes

* **llm:** enforce configured OpenCode Go effort [skip ci] ([5b34917](https://github.com/antongulin/robin/commit/5b3491731a3eca2236a79860d1ead4cc40333887))
* **llm:** reject truncated output and guide failure recovery ([#112](https://github.com/antongulin/robin/issues/112)) ([13ae851](https://github.com/antongulin/robin/commit/13ae85154a417b5294c21f31f73135cb5a032b59))

## [2.12.0](https://github.com/antongulin/robin/compare/v2.11.1...v2.12.0) (2026-10-16)


### Features

* add bot review controls and resumable releases ([#110](https://github.com/antongulin/robin/issues/110)) ([87d113f](https://github.com/antongulin/robin/commit/87d113fd0daf7d5cd96a9b152d2b2213cc97f03f))

## [2.11.1](https://github.com/antongulin/robin/compare/v2.11.0...v2.11.1) (2026-10-16)


### Bug Fixes

* unify Robin branding across GitHub output ([cf27bbb](https://github.com/antongulin/robin/commit/cf27bbb26594c006f7f0ade703baae3dba4dd827))

## [2.11.0](https://github.com/antongulin/robin/compare/v2.10.4...v2.11.0) (2026-10-16)


### Features

* add Robin artwork to reviews and documentation ([8abb2e2](https://github.com/antongulin/robin/commit/8abb2e2ddd1652dc12ff5993784bcdb1302db867))

## [2.10.4](https://github.com/antongulin/robin/compare/v2.10.3...v2.10.4) (2026-10-16)


### Documentation

* clarify floating release tag updates ([641f731](https://github.com/antongulin/robin/commit/641f7318b77a45a7155a108da38c03e9957b07d7))

## [2.10.3](https://github.com/antongulin/robin/compare/v2.10.2...v2.10.3) (2026-10-16)


### Bug Fixes

* acquire oversized pull request diffs with bounded native Git ([#102](https://github.com/antongulin/robin/issues/102)) ([25856e2](https://github.com/antongulin/robin/commit/25856e2cff491eb76f20c2a01953e892eb643d54))

## [2.10.2](https://github.com/antongulin/robin/compare/v2.10.1...v2.10.2) (2026-10-09)


### Bug Fixes

* recognize unavailable OpenCode response format ([#99](https://github.com/antongulin/robin/issues/99)) ([5d5abcb](https://github.com/antongulin/robin/commit/5d5abcb4ff5e1288511a17237e0474cdee5b553d))

## [2.10.1](https://github.com/antongulin/robin/compare/v2.10.0...v2.10.1) (2026-10-09)


### Bug Fixes

* send stable session headers to OpenCode Go ([f88e302](https://github.com/antongulin/robin/commit/f88e30278de1c28cd5b24ed38ff63e4b069da980))
* send stable session headers to OpenCode Go ([f88e302](https://github.com/antongulin/robin/commit/f88e30278de1c28cd5b24ed38ff63e4b069da980))

## [2.10.0](https://github.com/antongulin/robin/compare/v2.9.0...v2.10.0) (2026-10-08)


### Features

* add optional custom review identity without changing defaults ([a68fe4a](https://github.com/antongulin/robin/commit/a68fe4a80ef295fa870acd15a2ad81408afe529f))

## [2.9.0](https://github.com/antongulin/robin/compare/v2.8.0...v2.9.0) (2026-10-01)


### Features

* agentic multi-turn review, Claude/Anthropic support, and OpenAI reasoning-model fixes ([#90](https://github.com/antongulin/robin/issues/90)) ([b0b1496](https://github.com/antongulin/robin/commit/b0b149613d54be439e803e99b270caba9987ebaa))

## [2.8.0](https://github.com/antongulin/robin/compare/v2.7.2...v2.8.0) (2026-09-18)


### Features

* add optional reasoning effort controls ([#88](https://github.com/antongulin/robin/issues/88)) ([505ddd7](https://github.com/antongulin/robin/commit/505ddd7171f46d59d76d77d5a5e4e6d441b7efc5))

## [2.7.2](https://github.com/antongulin/robin/compare/v2.7.1...v2.7.2) (2026-08-14)


### Bug Fixes

* **install:** preserve with: overrides when regenerating the workflow ([#84](https://github.com/antongulin/robin/issues/84)) ([67d44fa](https://github.com/antongulin/robin/commit/67d44faa3ecc0d48dfe86f0d90810150a0bae026))

## [2.7.1](https://github.com/antongulin/robin/compare/v2.7.0...v2.7.1) (2026-08-14)


### Documentation

* refresh version pins from v1 to v2 ([707fc1a](https://github.com/antongulin/robin/commit/707fc1a1aa9adfa49346d49dedb38bf8ebc23f20))

## [2.7.0](https://github.com/antongulin/robin/compare/v2.6.0...v2.7.0) (2026-08-14)


### Features

* make LLM temperature configurable ([#80](https://github.com/antongulin/robin/issues/80)) ([849812b](https://github.com/antongulin/robin/commit/849812bb384c29946e91975cc8dcd391a6a8c31d))

## [2.6.0](https://github.com/antongulin/robin/compare/v2.5.1...v2.6.0) (2026-07-15)


### Features

* **install:** migrate historical workflows safely ([#78](https://github.com/antongulin/robin/issues/78)) ([fc97bba](https://github.com/antongulin/robin/commit/fc97bbaa58e7a0430d7cdb0c8e2c9098dc4d3d69))

## [2.5.1](https://github.com/antongulin/robin/compare/v2.5.0...v2.5.1) (2026-07-15)


### Documentation

* **install:** clarify repository-scoped setup ([#76](https://github.com/antongulin/robin/issues/76)) ([46e7b23](https://github.com/antongulin/robin/commit/46e7b23a9eb628f7b43b1c21c665c55097a47503))

## [2.5.0](https://github.com/antongulin/robin/compare/v2.4.3...v2.5.0) (2026-07-15)


### Features

* **skill:** automate Robin PR completion loop ([#74](https://github.com/antongulin/robin/issues/74)) ([9831fdb](https://github.com/antongulin/robin/commit/9831fdb6e5044b514df443cb6b2ae379a5f4b59c))

## [2.4.3](https://github.com/antongulin/robin/compare/v2.4.2...v2.4.3) (2026-07-09)


### Bug Fixes

* expose request-changes on reusable review workflow ([#72](https://github.com/antongulin/robin/issues/72)) ([d648b4b](https://github.com/antongulin/robin/commit/d648b4b5d6c577489426687b411ec1adae85247f))

## [2.4.2](https://github.com/antongulin/robin/compare/v2.4.1...v2.4.2) (2026-07-08)


### Bug Fixes

* grant actions:read for superseded-run detection ([#70](https://github.com/antongulin/robin/issues/70)) ([dc500e7](https://github.com/antongulin/robin/commit/dc500e7de51fc411932b2a8deecc8f93c0b014cc))

## [2.4.1](https://github.com/antongulin/robin/compare/v2.4.0...v2.4.1) (2026-07-08)


### Bug Fixes

* dispatch npm publish after auto-release ([#68](https://github.com/antongulin/robin/issues/68)) ([59ba4fa](https://github.com/antongulin/robin/commit/59ba4fa9dfd4b6246596d7b814c2988cb0da775a))

## [2.4.0](https://github.com/antongulin/robin/compare/v2.3.1...v2.4.0) (2026-07-08)


### Features

* publish robin-review to npm with npx installer ([#65](https://github.com/antongulin/robin/issues/65)) ([bef87dd](https://github.com/antongulin/robin/commit/bef87dd74a477f51bfd2db46879373c20ce27d84))

## [2.3.1](https://github.com/antongulin/robin/compare/v2.3.0...v2.3.1) (2026-07-08)


### Bug Fixes

* superseded-run cancel notice and dismiss stale Robin reviews ([#63](https://github.com/antongulin/robin/issues/63)) ([f8160a6](https://github.com/antongulin/robin/commit/f8160a6bc974483820affe0b43306c4299009c79))

## [2.3.0](https://github.com/antongulin/robin/compare/v2.2.1...v2.3.0) (2026-07-08)


### Features

* configurable review event (request_changes vs comment) ([#61](https://github.com/antongulin/robin/issues/61)) ([03ad80d](https://github.com/antongulin/robin/commit/03ad80d2c9e400bc7239f255ce7cee380da96ba8))

## [2.2.1](https://github.com/antongulin/robin/compare/v2.2.0...v2.2.1) (2026-07-08)


### Documentation

* correct GitHub Actions free-minutes claim ([ec0cc02](https://github.com/antongulin/robin/commit/ec0cc020b6cb068f7be5f6e3c1a17e1da64a86b4))

## [2.2.0](https://github.com/antongulin/robin/compare/v2.1.1...v2.2.0) (2026-07-03)


### Features

* **skill:** auto-enrich published release notes after a release is cut ([#57](https://github.com/antongulin/robin/issues/57)) ([58ab0c6](https://github.com/antongulin/robin/commit/58ab0c642e44bc91612510a95d5121ed54013c6f))

## [2.1.1](https://github.com/antongulin/robin/compare/v2.1.0...v2.1.1) (2026-07-03)


### Bug Fixes

* **skill:** prefer squash merges in auto-releasing repos to avoid duplicate changelog entries ([#54](https://github.com/antongulin/robin/issues/54)) ([4f3107d](https://github.com/antongulin/robin/commit/4f3107dc20591e403d25636a9c4c402cacb877e1))

## [2.1.0](https://github.com/antongulin/robin/compare/v2.0.7...v2.1.0) (2026-07-03)


### Features

* **skill:** harden Robin PR-review loop and add version self-check ([b00cdb8](https://github.com/antongulin/robin/commit/b00cdb8b563e5ae76cf90ba8862a57e3b6b996b9))
* **skill:** harden Robin PR-review loop and add version self-check ([96aee07](https://github.com/antongulin/robin/commit/96aee0706c9ffc533f221d668aefef2024b5c2c9))


### Bug Fixes

* **skill:** make update.sh error fallbacks match the real command and use if/else ([ba682d7](https://github.com/antongulin/robin/commit/ba682d7a3184c8f4be7e1d0b02399e1d2a215726))

## [2.0.7](https://github.com/antongulin/robin/compare/v2.0.6...v2.0.7) (2026-07-01)


### Bug Fixes

* **ci:** keep /robin working for [@v1](https://github.com/v1) and exact pre-1.4 pins ([97ef20b](https://github.com/antongulin/robin/commit/97ef20b91342f2e06a8cf23e6ab6943087396933))
* **ci:** keep /robin working for [@v1](https://github.com/v1) consumers ([7a1d062](https://github.com/antongulin/robin/commit/7a1d062c9f8679a6ff9fdc520fc4722f240409ff))
* **ci:** only resync v1 tag on v2+ releases ([32ff649](https://github.com/antongulin/robin/commit/32ff64955f12a6eb8ad161cdb6be6053f70b74e1))

## [2.0.6](https://github.com/antongulin/robin/compare/v2.0.5...v2.0.6) (2026-06-26)


### Documentation

* **changelog:** expand v2.0.4 and v2.0.5 release notes ([310836a](https://github.com/antongulin/robin/commit/310836a9238eee6a7cae28625b882e3771c6dac1))

## [2.0.5](https://github.com/antongulin/robin/compare/v2.0.4...v2.0.5) (2026-06-26)


### Bug Fixes

* **llm:** update PR status on stalls, retries, and job cancel ([#47](https://github.com/antongulin/robin/issues/47)) ([b1c00d1](https://github.com/antongulin/robin/commit/b1c00d117b60b91681550f553bf58d02e23eb45f))

### Release notes

**Recommended pin:** `@v2.0.5` or `@v2`.

The PR status comment now stays in sync during review instead of freezing on `:eyes: On it…` while OpenRouter hangs:

- Each LLM attempt updates the comment (`Still working…`, attempt N/M)
- OpenRouter routing logs `Routed to \`model\`…` as soon as the first SSE chunk arrives
- Retries show the failure reason and backoff countdown
- `SIGTERM` / job cancel posts `interrupted before it finished` (no more stuck status)
- Early exits (no diff, empty filter) post a failure reason

Progress updates are best-effort — a GitHub API error during a status edit will not fail the review.

Includes all **v2.0.4** OpenRouter stall detection below. Upgrade from v2.0.3 or older in one step.

## [2.0.4](https://github.com/antongulin/robin/compare/v2.0.3...v2.0.4) (2026-06-26)


### Bug Fixes

* **llm:** fail fast when OpenRouter auto-router stalls ([#45](https://github.com/antongulin/robin/issues/45)) ([e114593](https://github.com/antongulin/robin/commit/e114593101753d253495c8c08d82013513d1efce))

### Release notes

For `openrouter/free` and other OpenRouter router models — hung auto-router requests no longer burn the full **15 min** GitHub Actions job budget:

| Layer | Timeout | Behavior |
| --- | --- | --- |
| First SSE chunk | 45s | Stream request; log `LLM resolved model: …` when routed. No chunk → `OpenRouter stall` → retry. |
| Full stream | 2 min | Per-attempt cap when `llm-timeout-ms` is default (600000). |
| Attempts | 5× | Provider fallbacks + backoff. |
| SDK retries | 0 | Robin owns retries (no 10 min × SDK multiplier). |

Worst case when OpenRouter is fully dead: ~4 min + backoff with a failure comment on the PR.

Non-router models (`gpt-4o`, Ollama, etc.) unchanged. For live PR status updates during review, use **v2.0.5+**.

## [2.0.3](https://github.com/antongulin/robin/compare/v2.0.2...v2.0.3) (2026-06-18)


### Documentation

* mark 2.0 roadmap as shipped ([7522b58](https://github.com/antongulin/robin/commit/7522b587bae5f960a3ca619bc368faccf1977ca5))
* mark 2.0 roadmap as shipped ([70155cb](https://github.com/antongulin/robin/commit/70155cb6592e197bd2ae2f00bf7bdf38149b96e6))

## [2.0.2](https://github.com/antongulin/robin/compare/v2.0.1...v2.0.2) (2026-06-18)


### Documentation

* show clean-pass screenshot in README ([6af8cf9](https://github.com/antongulin/robin/commit/6af8cf954264e523a433c4d077f5470911324d3b))
* show clean-pass screenshot in README ([8c36b27](https://github.com/antongulin/robin/commit/8c36b2732087acaf1b39c25108576156fa0b772e))

## [2.0.1](https://github.com/antongulin/robin/compare/v2.0.0...v2.0.1) (2026-06-18)


### Documentation

* **readme:** add a real Robin review screenshot above the fold ([04c124a](https://github.com/antongulin/robin/commit/04c124a01df4d0490ac803cfb0b586a7d0bb9dc9))
* **readme:** add Robin review screenshot above the fold ([e213f2d](https://github.com/antongulin/robin/commit/e213f2d0e430a16256c85ebb535f67e5c53ba246))

## [2.0.0](https://github.com/antongulin/robin/compare/v1.6.1...v2.0.0) (2026-06-18)


### ⚠ BREAKING CHANGES

* the api-key, base-url, and fail-on-critical action inputs are removed. If you call antongulin/robin directly via 'uses:' with any of these, rename them: api-key -> llm-api-key, base-url -> llm-base-url, fail-on-critical -> fail-on-high. Consumers of the reusable workflow (.github/workflows/review.yml) are unaffected — it already used the canonical names.

### Features

* drop deprecated input aliases ([6f8c3ba](https://github.com/antongulin/robin/commit/6f8c3ba75fa60536a7f83406d17788b7c3d3c880))

## [1.6.1](https://github.com/antongulin/robin/compare/v1.6.0...v1.6.1) (2026-06-18)


### Documentation

* document model-robustness design and prompt-testing ([a71e7c6](https://github.com/antongulin/robin/commit/a71e7c6952a9d0b0904a41e0857bd11891982a69))
* model-robustness design + prompt-testing guide ([851103a](https://github.com/antongulin/robin/commit/851103a6fca737704d49a8b2425a0400ed30bd20))

## [1.6.0](https://github.com/antongulin/robin/compare/v1.5.1...v1.6.0) (2026-06-18)


### Features

* **config:** unify max-comments default to 15 ([de10bae](https://github.com/antongulin/robin/commit/de10baefabcd896abc9092944b4ac69a1f8c0f6d))
* **config:** unify max-comments default to 15 ([466f427](https://github.com/antongulin/robin/commit/466f427ca63b7f4856d2ea0ca866f0fe2e1cfd23))

## [1.5.1](https://github.com/antongulin/robin/compare/v1.5.0...v1.5.1) (2026-06-18)


### Documentation

* **config:** fix example to reference .github/robin.yml ([5f85a20](https://github.com/antongulin/robin/commit/5f85a20ff8badeb0962f0c785b843d6c0ddc51f5))
* **config:** fix example to reference .github/robin.yml ([51f8f93](https://github.com/antongulin/robin/commit/51f8f93b26e59455b841c0d82848cf0ddd2639ff))

## [1.5.0](https://github.com/antongulin/robin/compare/v1.4.0...v1.5.0) (2026-06-18)


### Features

* **install:** install companion skill for all agents via skills CLI ([6098654](https://github.com/antongulin/robin/commit/6098654891dd3734e640f8676e2d7f2ff763f395))
* **repo:** community surface, llms.txt, and bundled chat skill ([7e09dd6](https://github.com/antongulin/robin/commit/7e09dd666298c94ec1384ed037161bb71f13aa8f))


### Documentation

* add repo-publishing scorecard, metadata, and plan ([db34269](https://github.com/antongulin/robin/commit/db342696c9190397e2177f1a0f66962fb6844b5d))

## [1.4.0](https://github.com/antongulin/robin/compare/v1.3.0...v1.4.0) (2026-06-18)


### Features

* **engine:** line-numbered diffs, confidence scoring, and Robin voice ([3c9afd5](https://github.com/antongulin/robin/commit/3c9afd501e9a64c87e430af8245881e634fef3ef))
* **scripts:** add one-line installer ([1719b7c](https://github.com/antongulin/robin/commit/1719b7c34e521f9e6efcd5a6635c3531f78362a1))
* **skill:** add robin PR review-loop skill ([e7e41ed](https://github.com/antongulin/robin/commit/e7e41ed128c8a12827188700690a4105b9877272))


### Bug Fixes

* **ci:** trigger reviews on /robin comments ([5a21dfa](https://github.com/antongulin/robin/commit/5a21dfa93b8e07a90a314fff2f8e3b3d00f7c1b3))
* **install:** avoid leaving a .bak file from the ref substitution ([21d40b4](https://github.com/antongulin/robin/commit/21d40b4267894a75e1ffabdd3cbc58629dc5034c))


### Documentation

* correct versioning — road to 2.0, not 1.0 ([71a0835](https://github.com/antongulin/robin/commit/71a083501e597e6079371a83336ca6832954a481))
* quick-install, 1.0 roadmap, and brand consistency ([71ca183](https://github.com/antongulin/robin/commit/71ca183c0b3f1345b324744c6ab6cc5defb1c663))

## [1.3.0](https://github.com/antongulin/robin/compare/v1.2.3...v1.3.0) (2026-06-17)


### Features

* rebrand to Robin ([46b61ed](https://github.com/antongulin/robin/commit/46b61eda225dba2eff60b8de6da4f07d452ed8db))
* rebrand to Robin with one-command install UX ([1247e43](https://github.com/antongulin/robin/commit/1247e433632dc5f69cf143b07dfeefb9990f7f05))

## [1.2.3](https://github.com/antongulin/robin/compare/v1.2.2...v1.2.3) (2026-05-19)


### Bug Fixes

* explain release pr label failures ([3fbafca](https://github.com/antongulin/robin/commit/3fbafcadc2a342fbed33cf4db9b979f03e203d4b))
* harden release pr label errors ([49415b0](https://github.com/antongulin/robin/commit/49415b00b60932c51d5b3887f458afe07889d379))
* make release pr labeling idempotent ([85f5759](https://github.com/antongulin/robin/commit/85f5759ba4d1ea25dbdd7b5c31fff373e9c43a06))
* mark auto release prs tagged ([41e22ba](https://github.com/antongulin/robin/commit/41e22ba626e91364f580a972a1140359dadf4428))
* mark auto release PRs tagged ([d0da052](https://github.com/antongulin/robin/commit/d0da052a8b6a955421c665f648d81d7434962a8d))
* simplify release pr number validation ([5c825ee](https://github.com/antongulin/robin/commit/5c825ee73626586f20be96fee874879e9cadc649))
* validate release pr label target ([c5c4b2f](https://github.com/antongulin/robin/commit/c5c4b2fc2e36375072be45f0315a4f1ce1c39f99))
* verify release pr before labeling ([d6184e1](https://github.com/antongulin/robin/commit/d6184e1089709f5b7b4f45f41a7a76bccedf0baf))

## [1.2.2](https://github.com/antongulin/robin/compare/v1.2.1...v1.2.2) (2026-05-19)


### Bug Fixes

* document pr-only release please mode ([b976506](https://github.com/antongulin/robin/commit/b9765068b9577c06fc3e165bc70118485f82fdbd))
* keep Release Please in PR-only mode ([46084b7](https://github.com/antongulin/robin/commit/46084b78a7e097c8b8a93bca0d90eed38d1239a6))
* keep release-please in pr-only mode ([67c2846](https://github.com/antongulin/robin/commit/67c2846db208b991d4ae894ca210ed1457cff8b8))
* remove stale release-please publish outputs ([d7bc626](https://github.com/antongulin/robin/commit/d7bc6268cffd0a8255041ea2d2ab3bba7fe0f000))
* repair auto-release notes extraction ([7a7b26a](https://github.com/antongulin/robin/commit/7a7b26a94f0416eb1009018ff4d171c8cf5bbaf9))
* repair auto-release notes extraction ([4c490cf](https://github.com/antongulin/robin/commit/4c490cf4f90b125ed41c952be93c10a9cc577dfc))


### Documentation

* clarify release publishing ownership ([3759b2f](https://github.com/antongulin/robin/commit/3759b2fb7dbcb9669e9851c8cae158232f99cf3b))

## [1.2.1](https://github.com/antongulin/robin/compare/v1.2.0...v1.2.1) (2026-05-19)


### Bug Fixes

* address auto release review feedback ([d9876b4](https://github.com/antongulin/robin/commit/d9876b4c090aaf38ddad6a975390086a770f840a))
* harden auto release workflow ([9558a17](https://github.com/antongulin/robin/commit/9558a1755784b91883e5382de3b6d3a701600934))

## [1.2.0](https://github.com/antongulin/robin/compare/v1.1.2...v1.2.0) (2026-05-19)


### Features

* support configurable review runner ([5f8cbdc](https://github.com/antongulin/robin/commit/5f8cbdc9bde040d924efb6fd9269d64760472a68))


### Documentation

* explain self-hosted runner usage ([0c5776e](https://github.com/antongulin/robin/commit/0c5776ed7b5d6593fb2656400767d2ab2256816f))

## [1.1.2](https://github.com/antongulin/robin/compare/v1.1.1...v1.1.2) (2026-05-19)


### Bug Fixes

* support openrouter/free rotation without updating secrets ([f31aa2d](https://github.com/antongulin/robin/commit/f31aa2d548f31f034bdba152c1258a700a1eacaf))
* support openrouter/free rotation without updating secrets ([4ec28ec](https://github.com/antongulin/robin/commit/4ec28ecb18510d649fcfebf287d54a332e6ef5af))

## [1.1.1](https://github.com/antongulin/robin/compare/v1.1.0...v1.1.1) (2026-05-19)


### Bug Fixes

* auto-retry LLM completions on empty or transient errors ([c22bb05](https://github.com/antongulin/robin/commit/c22bb05bb5da004c7f30ea65665ab169d8618d36))

## [1.1.0](https://github.com/antongulin/robin/compare/v1.0.0...v1.1.0) (2026-05-19)


### Features

* configurable LLM timeout with 10-minute default ([7b48945](https://github.com/antongulin/robin/commit/7b48945a01b43574d54d35d73ef142c85d83a55c))
* configurable LLM timeout with 10-minute default ([4f50e51](https://github.com/antongulin/robin/commit/4f50e5114ed7abdeb23861e74bb687674d7b8c5b))
* harden core reviewer and add tests ([c3e7380](https://github.com/antongulin/robin/commit/c3e7380ef9a19b5cd52bd9a7c0dea7fe7ea09637))
* improve review rerun flow ([9ae3e67](https://github.com/antongulin/robin/commit/9ae3e677a2c4a32ac3a359f8d82f3efd8f8ef743))
* stronger review output, failure UX, and eyes reaction ([f60b881](https://github.com/antongulin/robin/commit/f60b881891bf56f6b92960121c2b1bd5b19e358e))
* v1 config, diff filter, JSON mode, simpler docs ([#7](https://github.com/antongulin/robin/issues/7)) ([64f97f4](https://github.com/antongulin/robin/commit/64f97f4089a7bf28aab8189811191abc421a01d4))


### Bug Fixes

* address reviewer flow feedback ([c568a35](https://github.com/antongulin/robin/commit/c568a35d92510ffea712fdba1431340713ac05d9))
* avoid unnecessary PR API call and gracefully handle missing permissions ([#1](https://github.com/antongulin/robin/issues/1)) ([feff466](https://github.com/antongulin/robin/commit/feff4664561e6ac6ab889b90a140f5809c1efa60))
* Bundle action as single dist/index.js for GitHub Actions ([bfb2287](https://github.com/antongulin/robin/commit/bfb228710c5fbe79a4a5e1df4ac43e20e771c4c9))
* handle empty LLM responses and soften self-test flakes ([e8502dc](https://github.com/antongulin/robin/commit/e8502dc931ee15319969edc7cad1f8648d0d1c88))
* minimize workflow permissions and tighten trigger conditions ([bdb75cd](https://github.com/antongulin/robin/commit/bdb75cdca23f3cd47500f909640d856cdb6a1ccd))
* use [@main](https://github.com/main) instead of [@v0](https://github.com/v0) for the action reference ([a45770d](https://github.com/antongulin/robin/commit/a45770d08c284af10d0239dafd8d101a2acea759))


### Documentation

* Add plain-English architecture explanation for non-technical users ([d238d89](https://github.com/antongulin/robin/commit/d238d89311bad614d95b80c47572e623cce880f8))
* Add v0.1.0 changelog and v0.2.0 roadmap ([ba4c70c](https://github.com/antongulin/robin/commit/ba4c70c14f5e42f0e5efaf0bccd4127258dc9be2))
* clarify setup and review limits ([287230b](https://github.com/antongulin/robin/commit/287230be775d6f17ef0e830f74c4a8eae0193d1b))
* explain reviewer workflow and slash commands ([098fb90](https://github.com/antongulin/robin/commit/098fb9019a1a2142507f016b6468c3afbd83b479))
* minimize workflow permissions and tighten trigger conditions ([6af07c6](https://github.com/antongulin/robin/commit/6af07c6f3e667270307806464258e063e7162c11))
* note Actions PR permission for Release Please ([e922459](https://github.com/antongulin/robin/commit/e922459854f117dd2d7a8feb3e04be27db439ae5))
* tighten reviewer workflow guidance ([683219a](https://github.com/antongulin/robin/commit/683219a1c1b21364924aa0d82cfe948143911d9b))

## [Unreleased]

## [1.0.0](https://github.com/antongulin/robin/releases/tag/v1.0.0) - 2026-05-18

### Features

- Added `.github/universal-code-reviewer.yml` repo config (skip paths, defaults for diff size, comments, JSON mode).
- Added diff pre-filter for lockfiles (npm, yarn, pnpm, Cargo, Gemfile, poetry), `dist/`, `node_modules/`, and minified assets.
- Added JSON response mode, resolved-model logging, and smart parse retry when structured output is missing.
- Added workflow concurrency to cancel duplicate reviews on the same PR.
- Simplified README for beginners; moved advanced docs to `docs/ADVANCED.md`.
- Added `AGENTS.md` and agent skills for correct `@main` workflow setup.

## 0.2.0

- Added strict JSON review parsing with markdown fallback.
- Added maintainer-only slash command authorization.
- Added repository-specific reviewer instructions via `.github/code-reviewer.md` or `review-instructions`.
- Added pagination for pull request file lists.
- Preserved findings that cannot be posted inline in the review body.
- Switched inline review comments from deprecated diff `position` coordinates to `line`/`side` comments and added a summary-only fallback when GitHub rejects inline coordinates.
- Added clear review flow status comments that are updated with `I found N issues` or `I did not find any issues`.
- Added `review-on-synchronize`, defaulting to `false`, so pushes to existing PRs do not trigger repeated LLM reviews unless explicitly enabled.
- Added a reusable workflow wrapper at `.github/workflows/review.yml` so consuming repositories can use a much smaller setup file.
- Exposed common cost and behavior controls through the reusable workflow.
- Added low-cost setup guidance, non-technical secret setup steps, and an AI-agent prompt for generating the workflow file.
- Added stronger Universal Code Reviewer branding in status, summary, review, and inline comment bodies.
- Tuned the default review prompt to stay balanced, project-context aware, and avoid noisy findings on generated or formatting-only changes.
- Documented default review behavior, low-cost diff-size tradeoffs, timeout coordination, and SHA-pinning tradeoffs for the reusable workflow.
- Updated README workflow guidance to run automatically on PR open/reopen/ready-for-review, use `/review` for follow-up passes, gate comment-triggered jobs by trusted author association, and set `timeout-minutes`.
- Clarified that the action fetches PR diffs via GitHub API, so `actions/checkout` does not need the PR ref unless other workflow steps use local files.
- Added parser, command, and diff line-mapping tests.
- Added CI enforcement for lint, tests, build, and committed bundle drift.
- Added security, contributing, and license documentation.
