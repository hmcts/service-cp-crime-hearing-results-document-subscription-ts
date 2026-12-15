# Commit ID map: history rewrite of 10 December 2026

This repository's history was rewritten on 10 December 2026. Every commit ID changed as a result. Reports and notes written before that date cite the old IDs. This table maps each old ID to its new one, so those references can still be followed.

| Date | Old ID | New ID | Subject |
|---|---|---|---|
| 2026-10-28 | `6741371b4f` | `098236ee60` | TypeScript port of the hearing results document subscription service |
| 2026-10-28 | `6aab0cacf9` | `674046d3d9` | Fix differences from the Java service found in review |
| 2026-10-31 | `25377dbc29` | `2e48385927` | Match the Java service on the second review's findings |
| 2026-10-31 | `da2a19d46b` | `7835b9b861` | Update the documents and the Java fix patch after the second review |
| 2026-10-31 | `e785324f03` | `48d5188b7c` | Measure code size, tests and coverage again after the second review |
| 2026-11-18 | `c452801bca` | `49a6b8c582` | Make the stack scripts work on Linux |
| 2026-11-18 | `e64f27680c` | `f3bd4f801f` | Answer a concurrent duplicate create with 409 and write its secret once |
| 2026-11-18 | `883e07e838` | `075036b7d1` | Test and document a committed write answered 403 by the audit filter |
| 2026-11-18 | `01cc9fcbb5` | `f10a6b0d9d` | Ignore a DELETE's body and content type, as Spring does |
| 2026-11-18 | `c8a8c1cc76` | `50c4d81231` | Stream the document download, with an optional size limit |
| 2026-11-18 | `8063bdc165` | `5b9fe9baaa` | Clear the high advisories from the runtime dependencies and the image |
| 2026-11-18 | `09cf03a039` | `1ba939d3b1` | Run the audit, Artemis and Service Bus tests in CI; check and scan the image |
| 2026-11-18 | `9c8fbd64b3` | `d2c9c6989e` | Say what the parity check compares, and in which auth mode |
| 2026-11-18 | `c3e42f693d` | `d3faca7fe3` | Say the benchmark figures are for an earlier build; add the wrk image |
| 2026-11-18 | `6e5f6c50e8` | `ec9047d34c` | Align the Java test counts and label the original service's |
| 2026-11-19 | `dea6e38b5b` | `1975234c1a` | Split the tests into unit and integration projects |
| 2026-11-19 | `f2fa2a2962` | `0bdb906a25` | Move the table types into src/db/schema.ts |
| 2026-11-19 | `971693a84e` | `c1886070e7` | Split app.ts into hooks, error mapping and route registration |
| 2026-11-19 | `0549512854` | `a16f15e93e` | Split server.ts into bootstrap() and a signal-handling module |
| 2026-11-19 | `58f77b9650` | `8acadbc093` | Log failed shutdown cleanups and exit non-zero; test start-up and shutdown |
| 2026-11-19 | `93646e8b10` | `037a7b142a` | Close a keep-alive connection once its in-flight request ends on shutdown |
| 2026-11-19 | `c0c3c7e75e` | `b87e6f6fb6` | Test the real bootstrap() from an empty database to SIGTERM |
| 2026-11-19 | `b263a9b916` | `916c17b2d3` | Add optional() for the DTOs' optional fields |
| 2026-11-19 | `9badbc2d53` | `5de63ba92d` | Gather the configuration defaults into one typed DEFAULTS object |
| 2026-11-19 | `ca6063649f` | `c3eb58fddd` | Name the timeouts, limits and sizes, each with its Java origin |
| 2026-11-19 | `4249f92f23` | `2fc79e6615` | Keep request text in log messages to one line |
| 2026-11-19 | `d43ea10d97` | `e84afb324c` | Delete the secret when a create's transaction fails after writing it |
| 2026-11-19 | `4f9ae3e19a` | `ac239f55ce` | Count failed JWKS fetches, and say where a background failure is logged |
| 2026-11-19 | `7f44062ebc` | `b749a40140` | Keep a failed migration's error when its ROLLBACK or unlock fails too |
| 2026-11-19 | `a631d99317` | `34dd4236a5` | Keep URLs and connection strings out of configuration errors |
| 2026-11-19 | `f932847666` | `eac7d8e1ce` | Document that the audit broker's host name is not verified |
| 2026-11-19 | `bf542002a6` | `d2ea263e18` | Log processInboundEvent and getMaterialMetadata as the Java service does |
| 2026-11-19 | `3955b352eb` | `943c5c1a3a` | Test that every KQL log fragment is still emitted |
| 2026-11-19 | `03be1b7d64` | `5d9dc0078f` | Record the third review: counts, what was done, and what parity costs |
| 2026-11-19 | `981da152f3` | `c694f0788e` | Remove the type assertions in src/ that can go, and justify the rest |
| 2026-11-19 | `1e091e15f4` | `fa0aac3748` | Pin, repeat and load-check the benchmarks; add the document-memory test |
| 2026-11-19 | `2bdf021bf2` | `9cbeb4dd7d` | Benchmark c694f07 against the fixed Java service on Linux |
| 2026-11-20 | `1e106c2520` | `642a47dc81` | Restructure into modules and apply the parity-breaking review items |
| 2026-11-20 | `1605925a28` | `e48b6d2fd7` | Test the new behaviour instead of Java's, and check responses against the spec |
| 2026-11-20 | `c2c5013f00` | `8949f36917` | Run the parity, queue-flow and smoke checks against the idiomatic image |
| 2026-11-20 | `068af4751b` | `2abc1aea62` | Add the idiomatic benchmark driver and the coverage run |
| 2026-11-20 | `9e0e9ad1d8` | `8c67a181ed` | Write up the idiomatic variant: changes, differences from Java, dashboards, retries |
| 2026-11-20 | `8a312df9d1` | `169d340422` | Count short-lived outside processes in the load check |
| 2026-11-20 | `e970c5cc16` | `f9665907e9` | Benchmark the idiomatic variant and the parity port at 1 CPU |
| 2026-11-20 | `5de6312006` | `59c3f6187c` | Benchmark both TS images at 2 CPUs; add the repeat, Java and doc-memory phases |
| 2026-11-20 | `f615fcf141` | `051489745a` | Repeat the 1-CPU create scenario, whose first run spread by 51% |
| 2026-11-20 | `bef4120579` | `bb49cb85f6` | Benchmark Java again in the same session, with the 180 s warm-up |
| 2026-11-20 | `2c194c511b` | `b129029e3f` | Add the test results, measurements, code size and recommendations to IDIOMATIC.md |
| 2026-11-20 | `943399ba38` | `37a4ac4bbe` | Measure document-download memory for the streamed chunked path; finish the write-up |
| 2026-11-24 | `b4858ee0c5` | `70ffd537b1` | Keep the outside-activity samples recorded after the 20 Nov idiomatic run |
| 2026-11-30 | `08b6ab8d6c` | `b758e1eaba` | Verify the audit broker's host name against its certificate |
| 2026-11-30 | `244054a878` | `0f21744b67` | Audit a blocking write before it commits, so 403 never answers a committed write |
| 2026-11-30 | `326fae5ae3` | `625a3c09cd` | Return generic error messages and keep the details in the logs |
| 2026-11-30 | `b99d46c843` | `7670dc6788` | Accept canonical UUIDs only, and treat an empty X-Correlation-Id as absent |
| 2026-11-30 | `5b775fe8e5` | `0e7ac8a6ff` | Accept ISO-8601 event timestamps only, not epoch seconds |
| 2026-11-30 | `3ed69b1d2c` | `739c8c27c7` | Make inbound retries idempotent and dead-letter unfixable events at once |
| 2026-11-30 | `4b2aa23903` | `065fb75754` | Run the Service Bus tests on every pull request and push |
| 2026-11-30 | `b105fa1d36` | `e4a636aa25` | Record the Java/TS parity and queue-flow runs for main and ms05-review |
| 2026-11-30 | `2d57795282` | `09e311c240` | Add MS05-REVIEW.md, and state the branch, parity results and sizing in the docs |
| 2026-11-30 | `dd3773ac21` | `03d83d3596` | Remove the stack containers' anonymous volumes with them |
| 2026-11-30 | `b7b8d30a36` | `a79750d29f` | Leave the raw parity results out of the formatting check |
| 2026-11-30 | `8f65ec44dd` | `09eab63ddf` | Record the final CI run on ms05-review |
| 2026-12-01 | `4019e08d11` | `dab35890a9` | Count short-lived outside processes in the load check |
| 2026-12-01 | `0e9d88dc85` | `d0c79f0090` | Raw results of the MS05 benchmark session (30 Nov - 1 Dec 2026) |
| 2026-12-01 | `3a799ef62b` | `20ae6b834a` | Summarise the MS05 benchmark session; add the Java event-types repeat |
| 2026-12-01 | `63ea15597c` | `6e30dcf12e` | Audit a blocking write before it commits, so 403 never answers a committed write |
| 2026-12-01 | `c4f4bcdf7a` | `ce916fe743` | Verify the audit broker's host name against its certificate |
| 2026-12-01 | `fc43bc5777` | `035e210b44` | Make inbound retries idempotent with a name-based document id |
| 2026-12-01 | `059b3d8d43` | `07f7f31187` | Run the Service Bus tests on every pull request and push |
| 2026-12-01 | `3bcfdf91dc` | `89ee6652e7` | Remove the stack containers' anonymous volumes with them |
| 2026-12-01 | `4b5d609001` | `494193e42c` | Leave the raw parity results out of the formatting check |
| 2026-12-01 | `be20766f02` | `23dbcfa2ef` | Merge ms05-review: the MS05 review's evidence and documents |
| 2026-12-01 | `1e2007309c` | `977365b37f` | Rewrite the 26 KQL queries for the structured log events |
| 2026-12-01 | `db5d0b1fbf` | `8a73d78130` | Record the Java parity, accept-probe and queue-flow runs for code-review |
| 2026-12-01 | `1888b5f08f` | `c70cd4508a` | Describe the code-review branch in the README and BENCHMARKS |
| 2026-12-01 | `52b2db7763` | `0a521e67db` | Run CI on pushes to code-review |
| 2026-12-01 | `5a37f77c47` | `b48d25c55e` | Add CODE-REVIEW-COMBINED.md: what "with the code review" contains |
| 2026-12-01 | `0df6cb98df` | `51adf350f1` | Update the development tools the full npm audit flags |
| 2026-12-01 | `1884e57add` | `c96461fb75` | Record the hosted CI runs on code-review |
| 2026-12-01 | `98113ab250` | `a448b6c7b2` | Describe the new branch layout: main has the code review applied, parity is like-for-like |
| 2026-12-02 | `21fc46b61b` | `7836fdcdad` | Read at most 2 KiB of an upstream error body and cancel the rest |
| 2026-12-02 | `926a80a393` | `f92e3c0b07` | Make secret rotation recoverable with versioned secrets |
| 2026-12-02 | `43bb801701` | `4a46bbe36a` | Expect 17 migrations in the bootstrap test |
| 2026-12-02 | `f68b875354` | `fc8e97f626` | Run CI on pushes to review-dec02 |
| 2026-12-02 | `791589a52c` | `6433ff2284` | Upgrade Alpine packages in the image; document the 1 December review |
| 2026-12-02 | `5b421f4d95` | `df0f257ced` | Record the hosted CI runs of review-dec02 |
| 2026-12-03 | `0fe010bf52` | `b1c6f2f800` | Bound the in-memory secret store used when Key Vault is off |
| 2026-12-03 | `3df9ea8c6e` | `33a7ded873` | Record the stub secret-store fix found by the final benchmarks |
| 2026-12-03 | `222db5659f` | `8335dcbc78` | Add the final benchmark session of 2-3 December, with the create soak and the stub secret-store fix |

Full IDs (old, then new):

```
6741371b4fd98496b9c0ee31f0a243462b9aee13 098236ee606cac31701ed3e86b8652b95cbe3754
6aab0cacf92031c781e2817334b0f5dba442d971 674046d3d95688d376ee77f484ac24287740bc45
25377dbc29c1e58f3f7aa0b97c94536b14f5e9b1 2e483859277b7e08e7312b96f1f01c6aa38d5e10
da2a19d46b1861186e56d012df9995cd1b07987d 7835b9b861af7f5031bdd66d6dc008ed9d2d375b
e785324f038d2f395300faba8df32a8ed3bd71e5 48d5188b7c8125ba139cb1f9a16b403737c77eab
c452801bca1a2a968c816552b54267c2b5f7badf 49a6b8c58233cf32ce2ffcc27bd77d41f307d7ab
e64f27680ccbd3e51affa1848914ef6fa37927a9 f3bd4f801fa0b8af40ce402c3ccd3cc3c29df3ad
883e07e8382267d0d02dd0789854a30a63611d1f 075036b7d133b75ef9a7a1085c6180e1d024a56c
01cc9fcbb50cf0795875717bc8729463380a93af f10a6b0d9d5b6044076141eafa63584b72cb944f
c8a8c1cc7639c6a8d494cf14791f011382e5456e 50c4d8123107be4a2f9f675ba442cb5196a130f3
8063bdc165a6191b686ae0934fd5ffffb144b5ab 5b9fe9baaa7e44c30884eb31b09f0273313da6fb
09cf03a0397840451c43fb5183a23947c569f033 1ba939d3b1cc2d4243e7a0e3d0dd4bcac073fd03
9c8fbd64b3a25f3cc092a07fd96357400d125a26 d2c9c6989e1628bfa8f3a48ef9b91a3310190965
c3e42f693de5a458af828b9d07918bc09a39648f d3faca7fe34ae57e3f2e85d9245fd9d160d8a07e
6e5f6c50e80c5daf1e95d0a29c2e0bfe9dad0385 ec9047d34c5e1ac4c4d84d6cdc73a0a160d80053
dea6e38b5b5c91eece6d2c1cb0357a5c1ef59e50 1975234c1a48c6f2fca81fed56cf19b306f5460a
f2fa2a2962f31963f3651ef2e69eb00c47bda8fc 0bdb906a2522c78c71ac20116a053c13c67a3001
971693a84e2295e2389a5637f3092361bcea585c c1886070e7ec82761bb4530bd80a78f4ca505f4c
0549512854d98efad7fab2f003c6d0be9b35a958 a16f15e93eaad833e72d56e0a9100504197d4a18
58f77b965092605d2b0c6e694ea7e5479e138201 8acadbc09316de70b780ee92f4ffbcb2a80cbbff
93646e8b104a3758d48873a379b5366d050c6772 037a7b142aaa41e6dac6642cd851227ca72dc1f5
c0c3c7e75e94d0054f33d7a5d6b1eff5eed9acad b87e6f6fb6d78708b892ba7780f7c0ba4aef4767
b263a9b916c7419842bab9281a1ea17fb74c1fb3 916c17b2d30c262f52e71b03c0872194f469463d
9badbc2d5300adfefe8ebba0c055989755360ee9 5de63ba92dd1a1b23b298e5c6a11eef7ba4ab501
ca6063649fbb852489aee27683ae7159cb1f7942 c3eb58fddd1cdc084ae31168590d952c08959906
4249f92f23a12d755ee327860191e62596db33bd 2fc79e66155b254815bd24f33e374d35f58724cd
d43ea10d972295f5205af483a727100aed362105 e84afb324c104faac6e868fa4c9d75294620dd1a
4f9ae3e19ad9f5d90afb48ded2c4c97e24756949 ac239f55cec98b7657b633d5004f4996d39298e9
7f44062ebc25ac11c37e7f93a6e56b2feae753f2 b749a4014000d6116a6052721b1c6e5f83642998
a631d993178edd973712dad07adb829f6426631d 34dd4236a558d8f79ef091860ee8d2895cb11ae9
f932847666fdd5a5cbb307583b4d49ca1c8323d4 eac7d8e1ce3e440ff65748dd96ce846b07ec64a6
bf542002a68cd35e0fb22142e4d6d00df12da3f8 d2ea263e1816e94d17a89c43bf302feda02f26ad
3955b352eb50bade20a7a2d271507b5b931994de 943c5c1a3a98e387fd9ae7d4df5766b3ddf991c8
03be1b7d6440cf3f28d69c3d430db273b4d1910f 5d9dc0078fad129942541ae6e32943a7d88ee9f0
981da152f39b79f658245561e72403dc983cb403 c694f0788ef5bd67aadc2b695e8c641682c6cf6f
1e091e15f4f884be10ca050156f91844fdff27da fa0aac37480a5fa38822b7eb2e5c516bd7e6f323
2bdf021bf27ce83a9f15c270f486a5530fd05ab9 9cbeb4dd7d978ae12089de4bd9d824de235bf6c2
1e106c25200f94889325ff7c3b1e6d28b8a0724e 642a47dc81ecdba3861eb0a376885dee08e2b0e5
1605925a2856fe78bd4ae1022e2d5632d7365cb3 e48b6d2fd709979d58d848e113665a5c4e299fac
c2c5013f0062c2e1207840c50fd07e98042aa486 8949f369175bece8a0ad0fcb12148384dd67b9a8
068af4751bf3b5703cc46c50e92e469daf2506d1 2abc1aea625aa6bcbec19a8b39b6db01cc924b47
9e0e9ad1d83bf1e7cfb0c9c182526d88044bdca2 8c67a181ed3fac4ec178cb8c4fc812428ec3a0f5
8a312df9d17797eb225d9ccb486e86ac8d80ee90 169d340422db14a8b40f4a986e631f7917b7dd14
e970c5cc16f82f488e04be719a99acfe48799e21 f9665907e9f28f134ca74354a262901205e4bc6f
5de6312006f5623349760e13d91a9f08fdd0fd3b 59c3f6187cd97f6fa614e2044700153bc36e7157
f615fcf141210fba4601ce43ae823fa980825527 051489745a1a90d164435484795960523ab70365
bef4120579808da76d39e267ff29ec193e26a8d6 bb49cb85f668ead1f409ca5a76396656b69f09ac
2c194c511b3077d3f87d05b65cd006d199edb6b1 b129029e3fb0b8dec39f733d36ab3a7078df7596
943399ba385d70b296485456e64d5deb769db454 37a4ac4bbecc3a07fbf2f5aa1e1c4038f68a4cf4
b4858ee0c57a888cd4f9b12c458dd3927615c2d6 70ffd537b1bb46508a0ca368e999c508108d7e25
08b6ab8d6cd2b63ace21b12e879b01734c8c367e b758e1eaba0d2b7bfdc772ef6f8efc24a61fba24
244054a878d0867c77d8d4aed32046805534f1ee 0f21744b67e67954bc3d9fa7cfb1eeb86c2ccc8b
326fae5ae3e22f906ec9eafe7086137bed760e97 625a3c09cd7fba2a937f0b53256df4882676c4fc
b99d46c843725568422aca0fe62c3180f28e46c2 7670dc6788e446c6b6e013f9d7e11cc6e19f2dcb
5b775fe8e545e2468ed8b6b9c2990e54d4724462 0e7ac8a6ff999978fc0ae5538fde884569ac9478
3ed69b1d2c20e4a6fb39728ba914d3283e48b00b 739c8c27c781a611bf4aade47eed3779691294e1
4b2aa239036de7dee0152b7c813371ed6181e081 065fb757544d95508599ef0f91ab8e214e2c9c82
b105fa1d36fd222fcacaad1d7a81762d889bd49e e4a636aa25a3699f753c69695a979d471b9682ee
2d57795282e9ce56cc68bbb73d62180818bd9284 09e311c24000d4c2d270e70fb45ab69bc3abbf70
dd3773ac21923ff08f84a28aff05d188cfaf71eb 03d83d359619e7e374ccf5b3cfc29b4d4340b8a0
b7b8d30a369faaf735d9fca6f23ff2566add3f52 a79750d29f51f591b8094e282da1626f88cfb891
8f65ec44dd65f277e8211f14cf379fb696db9abb 09eab63ddff6337af06f5bd392d033da95296667
4019e08d1113d329500077b4755486653fbddb2d dab35890a9c33daa80a14b944de707f900c14139
0e9d88dc857ebd87760acb8c2378285f6e256a1c d0c79f00907f59a5f3380d578e9c7e1f26f7f14f
3a799ef62bc830665c08beec9280095394c04fff 20ae6b834a111b25a3f7c27defea52dcd51fa1b9
63ea15597c235a1fa5345bd80acbd4306b8211d7 6e30dcf12eb41dfe0a2160b70623b3598eeb1fa0
c4f4bcdf7a88fcb7f22ce3c931f897dfcb4d28b6 ce916fe743799bac63e85fad8c69c6e8ea81d66e
fc43bc577708fbd9b6b14be0d904a1a6f6a28f35 035e210b44297cd83017a1be22cc6232e0f97bc3
059b3d8d433d026836f224e3c624858130538c17 07f7f3118755f1259cae5eb9ec6cd08b4960f3fe
3bcfdf91dc2b88aad0190a79e0ea44605572d64b 89ee6652e745e225032f40cca82fb3b1c63e4d7b
4b5d60900175ab844a47a7ef354dea40b5526746 494193e42ce14fe21be926f45cf087bdc3edb89f
be20766f02a3acf5675b4a5234289d06b4fa0281 23dbcfa2ef52bb8d981d73b5cd36faeabae498ee
1e2007309c8b7de0177cd4f2d290ce1df280372e 977365b37faea3bec6c08a41604e1f0b5a38b808
db5d0b1fbf55bb4a10e8e5d3e02088b5f60e84e9 8a73d78130c4abfdaea4001a466826fd2cfdc58c
1888b5f08f0c68fa6ad85dd0932d9f6b94cb67af c70cd4508a94648a9e2a1219f6d96d7c1ad89930
52b2db776385ce2a90fb906f61658393d5d2f957 0a521e67dbb818279c8a6a5b017af5a5fa4b455d
5a37f77c473ac8ea760f2ac616c79a246a36c57f b48d25c55eb74f99c95cd2726d1935899aaa8fe7
0df6cb98df6652d5f83e015f3f85a0e27b767992 51adf350f1b6632ce3fff0decf2a93fd4ca106d8
1884e57addc613b6b0501558c6845f19aa1b6df2 c96461fb751f0d63647efac0bfba20a1ae32de30
98113ab2502f126c71f76d33effb32d4b60051cf a448b6c7b22990070b836b711317e279b6c8ea02
21fc46b61b0403eca65d9565250ee17a11e3e827 7836fdcdada54e999503ed2de7ad45a5bdaed20d
926a80a393f2f1aea4b305709c7390af642e209e f92e3c0b07a4b4eef054eaff2e8ebc1df17f7b30
43bb801701b065bfbd419b36fed47428ca0ea6b5 4a46bbe36ab3b1ab8beab387eb53625803ec1f33
f68b875354fc19f8ed7c07decaa0c6f480bb4ff0 fc8e97f626f40597704f6815a39c47120fe84207
791589a52c03d059f5e891e2dc972f145f87432f 6433ff2284d223488481d00e76ee4abf23142b8d
5b421f4d95e009cce889f5310d93b70dbdb030be df0f257cedc21a6263f8ee8c34835fcc4f16d904
0fe010bf526e668e955cd197f2fd2f5dd58036c7 b1c6f2f80072a6f36b91d6811ae98c2b967c84e9
3df9ea8c6e38a3d3f5f33cd85adfe734d6aeb079 33a7ded873440321a18456551db8ca4fbc35eb67
222db5659fffedd16b4e891e70eed818739dcf5b 8335dcbc78914009ebcb8af6c0030fbb102c4e07
```
