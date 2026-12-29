# Commit ID map: history rewrites of 10 and 29 December 2026

This repository's history was rewritten on 10 December 2026 and again on 29 December 2026, before the move to HMCTS GitHub. Every commit ID changed each time. The first table maps the IDs cited before 10 December to the current IDs. The second maps the IDs used from 10 to 29 December to the current IDs.

## Before 10 December 2026

| Date | Old ID | New ID | Subject |
|---|---|---|---|
| 2026-10-28 | `6741371b4f` | `acbbcf4a58` | TypeScript port of the hearing results document subscription service |
| 2026-10-28 | `6aab0cacf9` | `b1917d03df` | Fix differences from the Java service found in review |
| 2026-10-31 | `25377dbc29` | `d4bd5d2765` | Match the Java service on the second review's findings |
| 2026-10-31 | `da2a19d46b` | `e908d61731` | Update the documents and the Java fix patch after the second review |
| 2026-10-31 | `e785324f03` | `8620a9b0a0` | Measure code size, tests and coverage again after the second review |
| 2026-11-18 | `c452801bca` | `f2f397c46e` | Make the stack scripts work on Linux |
| 2026-11-18 | `e64f27680c` | `27321b2142` | Answer a concurrent duplicate create with 409 and write its secret once |
| 2026-11-18 | `883e07e838` | `f319ce2151` | Test and document a committed write answered 403 by the audit filter |
| 2026-11-18 | `01cc9fcbb5` | `a169675d5e` | Ignore a DELETE's body and content type, as Spring does |
| 2026-11-18 | `c8a8c1cc76` | `413d34684e` | Stream the document download, with an optional size limit |
| 2026-11-18 | `8063bdc165` | `708c3027a2` | Clear the high advisories from the runtime dependencies and the image |
| 2026-11-18 | `09cf03a039` | `6095fa06f6` | Run the audit, Artemis and Service Bus tests in CI; check and scan the image |
| 2026-11-18 | `9c8fbd64b3` | `636d76aef4` | Say what the parity check compares, and in which auth mode |
| 2026-11-18 | `c3e42f693d` | `7de711b419` | Say the benchmark figures are for an earlier build; add the wrk image |
| 2026-11-18 | `6e5f6c50e8` | `f0857b0eda` | Align the Java test counts and label the original service's |
| 2026-11-19 | `dea6e38b5b` | `1e712db242` | Split the tests into unit and integration projects |
| 2026-11-19 | `f2fa2a2962` | `e877e4506c` | Move the table types into src/db/schema.ts |
| 2026-11-19 | `971693a84e` | `22906cdd11` | Split app.ts into hooks, error mapping and route registration |
| 2026-11-19 | `0549512854` | `ea91972a05` | Split server.ts into bootstrap() and a signal-handling module |
| 2026-11-19 | `58f77b9650` | `7ca814f2e4` | Log failed shutdown cleanups and exit non-zero; test start-up and shutdown |
| 2026-11-19 | `93646e8b10` | `d391884169` | Close a keep-alive connection once its in-flight request ends on shutdown |
| 2026-11-19 | `c0c3c7e75e` | `4cc265aa38` | Test the real bootstrap() from an empty database to SIGTERM |
| 2026-11-19 | `b263a9b916` | `1eaeb93698` | Add optional() for the DTOs' optional fields |
| 2026-11-19 | `9badbc2d53` | `38faefbb6b` | Gather the configuration defaults into one typed DEFAULTS object |
| 2026-11-19 | `ca6063649f` | `785b38da23` | Name the timeouts, limits and sizes, each with its Java origin |
| 2026-11-19 | `4249f92f23` | `572db98b11` | Keep request text in log messages to one line |
| 2026-11-19 | `d43ea10d97` | `318a7cb511` | Delete the secret when a create's transaction fails after writing it |
| 2026-11-19 | `4f9ae3e19a` | `40dcf33929` | Count failed JWKS fetches, and say where a background failure is logged |
| 2026-11-19 | `7f44062ebc` | `74e694922b` | Keep a failed migration's error when its ROLLBACK or unlock fails too |
| 2026-11-19 | `a631d99317` | `55d66afd8b` | Keep URLs and connection strings out of configuration errors |
| 2026-11-19 | `f932847666` | `742e15114b` | Document that the audit broker's host name is not verified |
| 2026-11-19 | `bf542002a6` | `72088568bf` | Log processInboundEvent and getMaterialMetadata as the Java service does |
| 2026-11-19 | `3955b352eb` | `7d118721df` | Test that every KQL log fragment is still emitted |
| 2026-11-19 | `03be1b7d64` | `442ffbc062` | Record the third review: counts, what was done, and what parity costs |
| 2026-11-19 | `981da152f3` | `b60532f4bd` | Remove the type assertions in src/ that can go, and justify the rest |
| 2026-11-19 | `1e091e15f4` | `c8a375b523` | Pin, repeat and load-check the benchmarks; add the document-memory test |
| 2026-11-19 | `2bdf021bf2` | `3d107204f2` | Benchmark b60532f against the fixed Java service on Linux |
| 2026-11-20 | `1e106c2520` | `66af093dc5` | Restructure into modules and apply the parity-breaking review items |
| 2026-11-20 | `1605925a28` | `3770e68e0b` | Test the new behaviour instead of Java's, and check responses against the spec |
| 2026-11-20 | `c2c5013f00` | `73c2ddc47c` | Run the parity, queue-flow and smoke checks against the idiomatic image |
| 2026-11-20 | `068af4751b` | `9924a0c260` | Add the idiomatic benchmark driver and the coverage run |
| 2026-11-20 | `9e0e9ad1d8` | `50bcead19c` | Write up the idiomatic variant: changes, differences from Java, dashboards, retries |
| 2026-11-20 | `8a312df9d1` | `77ce68d6e6` | Count short-lived outside processes in the load check |
| 2026-11-20 | `e970c5cc16` | `7e8f5a33c2` | Benchmark the idiomatic variant and the parity port at 1 CPU |
| 2026-11-20 | `5de6312006` | `59c4d2ce69` | Benchmark both TS images at 2 CPUs; add the repeat, Java and doc-memory phases |
| 2026-11-20 | `f615fcf141` | `9160302c67` | Repeat the 1-CPU create scenario, whose first run spread by 51% |
| 2026-11-20 | `bef4120579` | `35f44d7dd3` | Benchmark Java again in the same session, with the 180 s warm-up |
| 2026-11-20 | `2c194c511b` | `b1a1b85695` | Add the test results, measurements, code size and recommendations to IDIOMATIC.md |
| 2026-11-20 | `943399ba38` | `46a4ebaa87` | Measure document-download memory for the streamed chunked path; finish the write-up |
| 2026-11-24 | `b4858ee0c5` | `70ffd537b1` | Keep the outside-activity samples recorded after the 20 Nov idiomatic run |
| 2026-11-30 | `08b6ab8d6c` | `7aab7f75c9` | Verify the audit broker's host name against its certificate |
| 2026-11-30 | `244054a878` | `d7db116b4c` | Audit a blocking write before it commits, so 403 never answers a committed write |
| 2026-11-30 | `326fae5ae3` | `cc9ccc935c` | Return generic error messages and keep the details in the logs |
| 2026-11-30 | `b99d46c843` | `87aae4d301` | Accept canonical UUIDs only, and treat an empty X-Correlation-Id as absent |
| 2026-11-30 | `5b775fe8e5` | `ed6113411e` | Accept ISO-8601 event timestamps only, not epoch seconds |
| 2026-11-30 | `3ed69b1d2c` | `cd63ff9611` | Make inbound retries idempotent and dead-letter unfixable events at once |
| 2026-11-30 | `4b2aa23903` | `5710a58ade` | Run the Service Bus tests on every pull request and push |
| 2026-11-30 | `b105fa1d36` | `68856e154e` | Record the Java/TS parity and queue-flow runs for main and ms05-review |
| 2026-11-30 | `2d57795282` | `3391ef139a` | Add MS05-REVIEW.md, and state the branch, parity results and sizing in the docs |
| 2026-11-30 | `dd3773ac21` | `0e439e8b70` | Remove the stack containers' anonymous volumes with them |
| 2026-11-30 | `b7b8d30a36` | `aafb87938b` | Leave the raw parity results out of the formatting check |
| 2026-11-30 | `8f65ec44dd` | `c16cb3253b` | Record the final CI run on ms05-review |
| 2026-12-01 | `4019e08d11` | `8aff5b23b0` | Count short-lived outside processes in the load check |
| 2026-12-01 | `0e9d88dc85` | `a2df8566a1` | Raw results of the MS05 benchmark session (30 Nov - 1 Dec 2026) |
| 2026-12-01 | `3a799ef62b` | `0af9a0a4c9` | Summarise the MS05 benchmark session; add the Java event-types repeat |
| 2026-12-01 | `63ea15597c` | `b6d1f38361` | Audit a blocking write before it commits, so 403 never answers a committed write |
| 2026-12-01 | `c4f4bcdf7a` | `c74e6758ab` | Verify the audit broker's host name against its certificate |
| 2026-12-01 | `fc43bc5777` | `52a3c4a958` | Make inbound retries idempotent with a name-based document id |
| 2026-12-01 | `059b3d8d43` | `836573a6e7` | Run the Service Bus tests on every pull request and push |
| 2026-12-01 | `3bcfdf91dc` | `c4a06c9bb2` | Remove the stack containers' anonymous volumes with them |
| 2026-12-01 | `4b5d609001` | `7d2fdd6862` | Leave the raw parity results out of the formatting check |
| 2026-12-01 | `be20766f02` | `2f4028b7f8` | Merge ms05-review: the MS05 review's evidence and documents |
| 2026-12-01 | `1e2007309c` | `dcefd250cd` | Rewrite the 26 KQL queries for the structured log events |
| 2026-12-01 | `db5d0b1fbf` | `c7c75aee55` | Record the Java parity, accept-probe and queue-flow runs for code-review |
| 2026-12-01 | `1888b5f08f` | `075b7f2724` | Describe the code-review branch in the README and BENCHMARKS |
| 2026-12-01 | `52b2db7763` | `a2cd5bc2af` | Run CI on pushes to code-review |
| 2026-12-01 | `5a37f77c47` | `4d59d9144c` | Add CODE-REVIEW-COMBINED.md: what "with the code review" contains |
| 2026-12-01 | `0df6cb98df` | `3f35747b19` | Update the development tools the full npm audit flags |
| 2026-12-01 | `1884e57add` | `3a6727118d` | Record the hosted CI runs on code-review |
| 2026-12-01 | `98113ab250` | `7f9ce307d9` | Describe the new branch layout: main has the code review applied, parity is like-for-like |
| 2026-12-02 | `21fc46b61b` | `5bc37743ef` | Read at most 2 KiB of an upstream error body and cancel the rest |
| 2026-12-02 | `926a80a393` | `422437e643` | Make secret rotation recoverable with versioned secrets |
| 2026-12-02 | `43bb801701` | `dfde118a8e` | Expect 17 migrations in the bootstrap test |
| 2026-12-02 | `f68b875354` | `387573bcb6` | Run CI on pushes to review-dec02 |
| 2026-12-02 | `791589a52c` | `07d5d9df5d` | Upgrade Alpine packages in the image; document the 1 December review |
| 2026-12-02 | `5b421f4d95` | `a1123023ca` | Record the hosted CI runs of review-dec02 |
| 2026-12-03 | `0fe010bf52` | `6206e2f317` | Bound the in-memory secret store used when Key Vault is off |
| 2026-12-03 | `3df9ea8c6e` | `c669a9705b` | Record the stub secret-store fix found by the final benchmarks |
| 2026-12-03 | `222db5659f` | `8cf1e806d0` | Add the final benchmark session of 2-3 December, with the create soak and the stub secret-store fix |

Full IDs (old, then new):

```
6741371b4fd98496b9c0ee31f0a243462b9aee13 acbbcf4a58506b983be85c0f5c3ef6c21b469f90
6aab0cacf92031c781e2817334b0f5dba442d971 b1917d03dfb64f00935d8916856c6d440ea3337c
25377dbc29c1e58f3f7aa0b97c94536b14f5e9b1 d4bd5d27651be06b0655d7a0e2cf64d27654a83b
da2a19d46b1861186e56d012df9995cd1b07987d e908d61731339c6be3bb283487eed45983bbd0ac
e785324f038d2f395300faba8df32a8ed3bd71e5 8620a9b0a058e9d25abedf553588a2cad72ecc53
c452801bca1a2a968c816552b54267c2b5f7badf f2f397c46ea23ddafd5270c9ecd3908e34bb60af
e64f27680ccbd3e51affa1848914ef6fa37927a9 27321b2142ef9b5ca5ce0f04d9af2b6a7aded15b
883e07e8382267d0d02dd0789854a30a63611d1f f319ce215111e4d10896404a98f295764a17d39b
01cc9fcbb50cf0795875717bc8729463380a93af a169675d5e7b6f327ece733b3b44403d8476e9e8
c8a8c1cc7639c6a8d494cf14791f011382e5456e 413d34684e2f013373e09643bdf860b3dc310d55
8063bdc165a6191b686ae0934fd5ffffb144b5ab 708c3027a2d9ddf6c861eb865c13a14e5b59af0f
09cf03a0397840451c43fb5183a23947c569f033 6095fa06f69f6d963ea7a717b26f7c9206128bde
9c8fbd64b3a25f3cc092a07fd96357400d125a26 636d76aef4efcd26beaa709499c71a5c00bd8332
c3e42f693de5a458af828b9d07918bc09a39648f 7de711b419a5a77a2016648ff244319ded8d6c4f
6e5f6c50e80c5daf1e95d0a29c2e0bfe9dad0385 f0857b0eda591427e45febb7933c1ea82e8cf01a
dea6e38b5b5c91eece6d2c1cb0357a5c1ef59e50 1e712db242bb3c394dadf39c6481de3094912c07
f2fa2a2962f31963f3651ef2e69eb00c47bda8fc e877e4506c5f3d4b3d3019292d0c44e875f4726c
971693a84e2295e2389a5637f3092361bcea585c 22906cdd112c9beb3a346334a0184e7b18fecf39
0549512854d98efad7fab2f003c6d0be9b35a958 ea91972a05a662dece2613ebbf40cbb6a27444a2
58f77b965092605d2b0c6e694ea7e5479e138201 7ca814f2e42e1e6b324f73d8c9e5e180e71fb1a3
93646e8b104a3758d48873a379b5366d050c6772 d3918841699d67f5ca2f7c95fbaf68a132d3e607
c0c3c7e75e94d0054f33d7a5d6b1eff5eed9acad 4cc265aa3866b17eee08732fb9c87dd5f9ef6799
b263a9b916c7419842bab9281a1ea17fb74c1fb3 1eaeb93698000c250e920c6a6c4cbd3b3e4a5d7e
9badbc2d5300adfefe8ebba0c055989755360ee9 38faefbb6bb05fbaf233c9b6afcbd449cc4c7f05
ca6063649fbb852489aee27683ae7159cb1f7942 785b38da23150a5431a5157cb4636f71c6ac1626
4249f92f23a12d755ee327860191e62596db33bd 572db98b115d7e78d3b554b825d9869b9b380376
d43ea10d972295f5205af483a727100aed362105 318a7cb51101578b22904d109c1b7457a7c308d3
4f9ae3e19ad9f5d90afb48ded2c4c97e24756949 40dcf33929690c429dbdb9dc5148b80573a61aaf
7f44062ebc25ac11c37e7f93a6e56b2feae753f2 74e694922b9ccc29f8587af8c3c87ea1c8036243
a631d993178edd973712dad07adb829f6426631d 55d66afd8bd2005ffb5c71c1e0f0d78b6758ac09
f932847666fdd5a5cbb307583b4d49ca1c8323d4 742e15114b92a1a8e78f354747a00a85b754a1c1
bf542002a68cd35e0fb22142e4d6d00df12da3f8 72088568bff8c3d49f9d647da2a334e7e8315d0a
3955b352eb50bade20a7a2d271507b5b931994de 7d118721dfca2786e9f59cb6c7c482dc227ec2a6
03be1b7d6440cf3f28d69c3d430db273b4d1910f 442ffbc062cccb55ce2e5633ce526d76cb975aaf
981da152f39b79f658245561e72403dc983cb403 b60532f4bdeb0e2a8f7a0896a57da286a801e3c4
1e091e15f4f884be10ca050156f91844fdff27da 8f5571c8953fb76c057b5b7602fde3874143b260
2bdf021bf27ce83a9f15c270f486a5530fd05ab9 5eb0952f7c2e732073b2164dc37411317b67c0db
1e106c25200f94889325ff7c3b1e6d28b8a0724e 583a45ecacf176d63696b2e7c9bec78637d7b94e
1605925a2856fe78bd4ae1022e2d5632d7365cb3 a75f448b42e06c186e9e84d57cac3e4a67658183
c2c5013f0062c2e1207840c50fd07e98042aa486 e1dc6dda549e25aa1654e2ac8a2a39c1f350f686
068af4751bf3b5703cc46c50e92e469daf2506d1 5d0733d2b6fa8bd196f99f0d550836b98a27efe6
9e0e9ad1d83bf1e7cfb0c9c182526d88044bdca2 2f6906f8bff203ce213fea20dde70e4f0163b9cf
8a312df9d17797eb225d9ccb486e86ac8d80ee90 86ec57293f390bb475d8c7b75de9a8eec23550df
e970c5cc16f82f488e04be719a99acfe48799e21 86a5a756fb09714ecf6b9a4ef4131f7cfa4cf7a5
5de6312006f5623349760e13d91a9f08fdd0fd3b c0c6d66e852d557ce803af95a6ec3d101f644965
f615fcf141210fba4601ce43ae823fa980825527 fd8567b9de5b17a31958f4f2733e054d95825468
bef4120579808da76d39e267ff29ec193e26a8d6 d5db5726cdca407fa12583ae378b5b05f5b131ab
2c194c511b3077d3f87d05b65cd006d199edb6b1 6ec37ba60e5de8826c10ec41be253c4833dc1995
943399ba385d70b296485456e64d5deb769db454 2664a91f7420039d2c2542057fb54d164edb8753
b4858ee0c57a888cd4f9b12c458dd3927615c2d6 70ffd537b1bb46508a0ca368e999c508108d7e25
08b6ab8d6cd2b63ace21b12e879b01734c8c367e 2a1d62cb6f255bc56f2c7ca4ed1968bdbd8b2e4f
244054a878d0867c77d8d4aed32046805534f1ee 71c8ddf273542c5eb493f18ab0f7a31dac56edff
326fae5ae3e22f906ec9eafe7086137bed760e97 033eb0edfdc0e6ee1ca17abdc946096de6773fe4
b99d46c843725568422aca0fe62c3180f28e46c2 0565cacdbe5e1226c0caa63796bb11f664573bf7
5b775fe8e545e2468ed8b6b9c2990e54d4724462 e27a91829fb8198a80656cb7a7c7647a58f253ba
3ed69b1d2c20e4a6fb39728ba914d3283e48b00b 05e8574cdfb3c01c766620b03896c7508fa05f18
4b2aa239036de7dee0152b7c813371ed6181e081 3d2ec824ef2379a0010ba682ad0ff320ecbe499b
b105fa1d36fd222fcacaad1d7a81762d889bd49e 0a872b0c12e4af00ee2834e3657a0797e130da0f
2d57795282e9ce56cc68bbb73d62180818bd9284 02ade80f4b61d8b78633623be2072fcfc7ced17f
dd3773ac21923ff08f84a28aff05d188cfaf71eb 59993ac4bf04c16e1a44a0d4c8d0c7295ff7619a
b7b8d30a369faaf735d9fca6f23ff2566add3f52 8f4769b30e8347c6210292d081d2357b046126b1
8f65ec44dd65f277e8211f14cf379fb696db9abb c0722c94b120d9414b0f79fb4ff5d3b58e574627
4019e08d1113d329500077b4755486653fbddb2d 697e3840b5a3320ab03dcc0b8ef7c80a7cb8562d
0e9d88dc857ebd87760acb8c2378285f6e256a1c fcdad93ec47f74070a11a1e29f647e4220aa0808
3a799ef62bc830665c08beec9280095394c04fff 3c4ad6f706d88b710e4f080e184e5906ef4188aa
63ea15597c235a1fa5345bd80acbd4306b8211d7 d1430cb009e286d51105760779ec917333e4d1c8
c4f4bcdf7a88fcb7f22ce3c931f897dfcb4d28b6 e9ec1fc3bb6b1800950e0594623b77a1c409eaef
fc43bc577708fbd9b6b14be0d904a1a6f6a28f35 a6862620c672ea23e764fae4e7a71bf713e6887c
059b3d8d433d026836f224e3c624858130538c17 a72ccc46b76b1096437fa524718368a36c65473b
3bcfdf91dc2b88aad0190a79e0ea44605572d64b 9d95fe5173453971ede9e1cafd06e1d939c97a6d
4b5d60900175ab844a47a7ef354dea40b5526746 b7eb291a6d3cb3f302645e76a67c8f9ade84c6f5
be20766f02a3acf5675b4a5234289d06b4fa0281 57017a73a0663afb1c11da74334f877c079878fb
1e2007309c8b7de0177cd4f2d290ce1df280372e 0ea79409fc4fd89be2aa260e0f7c440958287235
db5d0b1fbf55bb4a10e8e5d3e02088b5f60e84e9 b13fa37983d4ba88635752f019f235a657b70d92
1888b5f08f0c68fa6ad85dd0932d9f6b94cb67af 5e0e0d7ff74622d76fdbfad74ee6e52dd9c96fef
52b2db776385ce2a90fb906f61658393d5d2f957 f3ed403219fcbc6b88725fc49b6af634cd64a99e
5a37f77c473ac8ea760f2ac616c79a246a36c57f 736efbdcf8d53886dcca6040c686e71f99dd31a7
0df6cb98df6652d5f83e015f3f85a0e27b767992 695fd89f99096c8d51e82bac8098466d1d7252fb
1884e57addc613b6b0501558c6845f19aa1b6df2 9e37af19bc7a4f777ad8ea26e569a2846f84a2fd
98113ab2502f126c71f76d33effb32d4b60051cf 031451774b6397089cb6f8980158be64a0c538b8
21fc46b61b0403eca65d9565250ee17a11e3e827 428515396c71d8f212049fe99ff630c30eb39c8d
926a80a393f2f1aea4b305709c7390af642e209e bdbd0414ab5bee1fbebc6f05d9a740d7347a560a
43bb801701b065bfbd419b36fed47428ca0ea6b5 31dc41880cfc8f148bb502de9bb46bd354481988
f68b875354fc19f8ed7c07decaa0c6f480bb4ff0 a65902400b1af38fda7574a41a52a6febad7af14
791589a52c03d059f5e891e2dc972f145f87432f d05cabb05a9c1688b689bbd1af31d7cc84e72bb0
5b421f4d95e009cce889f5310d93b70dbdb030be 5124c840ccfe6331b87fb44c1e89c54615e44733
0fe010bf526e668e955cd197f2fd2f5dd58036c7 7bce9ae60e24c27526309a31514975c7d97a267d
3df9ea8c6e38a3d3f5f33cd85adfe734d6aeb079 347fedd3ef6884db727e714fcc19b5940763bddf
222db5659fffedd16b4e891e70eed818739dcf5b 6dae8cf74109169d73228097f38dc0b3aadef322
```

## 10 to 29 December 2026

| Date | Old ID | New ID | Subject |
|---|---|---|---|
| 2026-10-28 | `098236ee60` | `acbbcf4a58` | TypeScript port of the hearing results document subscription service |
| 2026-10-28 | `674046d3d9` | `b1917d03df` | Fix differences from the Java service found in review |
| 2026-10-31 | `2e48385927` | `d4bd5d2765` | Match the Java service on the second review's findings |
| 2026-10-31 | `48d5188b7c` | `8620a9b0a0` | Measure code size, tests and coverage again after the second review |
| 2026-10-31 | `7835b9b861` | `e908d61731` | Update the documents and the Java fix patch after the second review |
| 2026-11-18 | `075036b7d1` | `f319ce2151` | Test and document a committed write answered 403 by the audit filter |
| 2026-11-18 | `1ba939d3b1` | `6095fa06f6` | Run the audit, Artemis and Service Bus tests in CI; check and scan the image |
| 2026-11-18 | `49a6b8c582` | `f2f397c46e` | Make the stack scripts work on Linux |
| 2026-11-18 | `50c4d81231` | `413d34684e` | Stream the document download, with an optional size limit |
| 2026-11-18 | `5b9fe9baaa` | `708c3027a2` | Clear the high advisories from the runtime dependencies and the image |
| 2026-11-18 | `d2c9c6989e` | `636d76aef4` | Say what the parity check compares, and in which auth mode |
| 2026-11-18 | `d3faca7fe3` | `7de711b419` | Say the benchmark figures are for an earlier build; add the wrk image |
| 2026-11-18 | `ec9047d34c` | `f0857b0eda` | Align the Java test counts and label the original service's |
| 2026-11-18 | `f10a6b0d9d` | `a169675d5e` | Ignore a DELETE's body and content type, as Spring does |
| 2026-11-18 | `f3bd4f801f` | `27321b2142` | Answer a concurrent duplicate create with 409 and write its secret once |
| 2026-11-19 | `037a7b142a` | `d391884169` | Close a keep-alive connection once its in-flight request ends on shutdown |
| 2026-11-19 | `0bdb906a25` | `e877e4506c` | Move the table types into src/db/schema.ts |
| 2026-11-19 | `1975234c1a` | `1e712db242` | Split the tests into unit and integration projects |
| 2026-11-19 | `2fc79e6615` | `572db98b11` | Keep request text in log messages to one line |
| 2026-11-19 | `34dd4236a5` | `55d66afd8b` | Keep URLs and connection strings out of configuration errors |
| 2026-11-19 | `5d9dc0078f` | `442ffbc062` | Record the third review: counts, what was done, and what parity costs |
| 2026-11-19 | `5de63ba92d` | `38faefbb6b` | Gather the configuration defaults into one typed DEFAULTS object |
| 2026-11-19 | `8acadbc093` | `7ca814f2e4` | Log failed shutdown cleanups and exit non-zero; test start-up and shutdown |
| 2026-11-19 | `916c17b2d3` | `1eaeb93698` | Add optional() for the DTOs' optional fields |
| 2026-11-19 | `943c5c1a3a` | `7d118721df` | Test that every KQL log fragment is still emitted |
| 2026-11-19 | `9cbeb4dd7d` | `3d107204f2` | Benchmark c694f07 against the fixed Java service on Linux |
| 2026-11-19 | `a16f15e93e` | `ea91972a05` | Split server.ts into bootstrap() and a signal-handling module |
| 2026-11-19 | `ac239f55ce` | `40dcf33929` | Count failed JWKS fetches, and say where a background failure is logged |
| 2026-11-19 | `b749a40140` | `74e694922b` | Keep a failed migration's error when its ROLLBACK or unlock fails too |
| 2026-11-19 | `b87e6f6fb6` | `4cc265aa38` | Test the real bootstrap() from an empty database to SIGTERM |
| 2026-11-19 | `c1886070e7` | `22906cdd11` | Split app.ts into hooks, error mapping and route registration |
| 2026-11-19 | `c3eb58fddd` | `785b38da23` | Name the timeouts, limits and sizes, each with its Java origin |
| 2026-11-19 | `c694f0788e` | `b60532f4bd` | Remove the type assertions in src/ that can go, and justify the rest |
| 2026-11-19 | `d2ea263e18` | `72088568bf` | Log processInboundEvent and getMaterialMetadata as the Java service does |
| 2026-11-19 | `e84afb324c` | `318a7cb511` | Delete the secret when a create's transaction fails after writing it |
| 2026-11-19 | `eac7d8e1ce` | `742e15114b` | Document that the audit broker's host name is not verified |
| 2026-11-19 | `fa0aac3748` | `c8a375b523` | Pin, repeat and load-check the benchmarks; add the document-memory test |
| 2026-11-20 | `051489745a` | `9160302c67` | Repeat the 1-CPU create scenario, whose first run spread by 51% |
| 2026-11-20 | `169d340422` | `77ce68d6e6` | Count short-lived outside processes in the load check |
| 2026-11-20 | `2abc1aea62` | `9924a0c260` | Add the idiomatic benchmark driver and the coverage run |
| 2026-11-20 | `37a4ac4bbe` | `46a4ebaa87` | Measure document-download memory for the streamed chunked path; finish the write-up |
| 2026-11-20 | `59c3f6187c` | `59c4d2ce69` | Benchmark both TS images at 2 CPUs; add the repeat, Java and doc-memory phases |
| 2026-11-20 | `642a47dc81` | `66af093dc5` | Restructure into modules and apply the parity-breaking review items |
| 2026-11-20 | `8949f36917` | `73c2ddc47c` | Run the parity, queue-flow and smoke checks against the idiomatic image |
| 2026-11-20 | `8c67a181ed` | `50bcead19c` | Write up the idiomatic variant: changes, differences from Java, dashboards, retries |
| 2026-11-20 | `b129029e3f` | `b1a1b85695` | Add the test results, measurements, code size and recommendations to IDIOMATIC.md |
| 2026-11-20 | `bb49cb85f6` | `35f44d7dd3` | Benchmark Java again in the same session, with the 180 s warm-up |
| 2026-11-20 | `e48b6d2fd7` | `3770e68e0b` | Test the new behaviour instead of Java's, and check responses against the spec |
| 2026-11-20 | `f9665907e9` | `7e8f5a33c2` | Benchmark the idiomatic variant and the parity port at 1 CPU |
| 2026-11-30 | `03d83d3596` | `0e439e8b70` | Remove the stack containers' anonymous volumes with them |
| 2026-11-30 | `065fb75754` | `5710a58ade` | Run the Service Bus tests on every pull request and push |
| 2026-11-30 | `09e311c240` | `3391ef139a` | Add MS05-REVIEW.md, and state the branch, parity results and sizing in the docs |
| 2026-11-30 | `09eab63ddf` | `c16cb3253b` | Record the final CI run on ms05-review |
| 2026-11-30 | `0e7ac8a6ff` | `ed6113411e` | Accept ISO-8601 event timestamps only, not epoch seconds |
| 2026-11-30 | `0f21744b67` | `d7db116b4c` | Audit a blocking write before it commits, so 403 never answers a committed write |
| 2026-11-30 | `625a3c09cd` | `cc9ccc935c` | Return generic error messages and keep the details in the logs |
| 2026-11-30 | `739c8c27c7` | `cd63ff9611` | Make inbound retries idempotent and dead-letter unfixable events at once |
| 2026-11-30 | `7670dc6788` | `87aae4d301` | Accept canonical UUIDs only, and treat an empty X-Correlation-Id as absent |
| 2026-11-30 | `a79750d29f` | `aafb87938b` | Leave the raw parity results out of the formatting check |
| 2026-11-30 | `b758e1eaba` | `7aab7f75c9` | Verify the audit broker's host name against its certificate |
| 2026-11-30 | `e4a636aa25` | `68856e154e` | Record the Java/TS parity and queue-flow runs for main and ms05-review |
| 2026-12-01 | `035e210b44` | `52a3c4a958` | Make inbound retries idempotent with a name-based document id |
| 2026-12-01 | `07f7f31187` | `836573a6e7` | Run the Service Bus tests on every pull request and push |
| 2026-12-01 | `0a521e67db` | `a2cd5bc2af` | Run CI on pushes to code-review |
| 2026-12-01 | `20ae6b834a` | `0af9a0a4c9` | Summarise the MS05 benchmark session; add the Java event-types repeat |
| 2026-12-01 | `23dbcfa2ef` | `2f4028b7f8` | Merge ms05-review: the MS05 review's evidence and documents |
| 2026-12-01 | `494193e42c` | `7d2fdd6862` | Leave the raw parity results out of the formatting check |
| 2026-12-01 | `51adf350f1` | `3f35747b19` | Update the development tools the full npm audit flags |
| 2026-12-01 | `6e30dcf12e` | `b6d1f38361` | Audit a blocking write before it commits, so 403 never answers a committed write |
| 2026-12-01 | `89ee6652e7` | `c4a06c9bb2` | Remove the stack containers' anonymous volumes with them |
| 2026-12-01 | `8a73d78130` | `c7c75aee55` | Record the Java parity, accept-probe and queue-flow runs for code-review |
| 2026-12-01 | `977365b37f` | `dcefd250cd` | Rewrite the 26 KQL queries for the structured log events |
| 2026-12-01 | `a448b6c7b2` | `7f9ce307d9` | Describe the new branch layout: main has the code review applied, parity is like-for-like |
| 2026-12-01 | `b48d25c55e` | `4d59d9144c` | Add CODE-REVIEW-COMBINED.md: what "with the code review" contains |
| 2026-12-01 | `c70cd4508a` | `075b7f2724` | Describe the code-review branch in the README and BENCHMARKS |
| 2026-12-01 | `c96461fb75` | `3a6727118d` | Record the hosted CI runs on code-review |
| 2026-12-01 | `ce916fe743` | `c74e6758ab` | Verify the audit broker's host name against its certificate |
| 2026-12-01 | `d0c79f0090` | `a2df8566a1` | Raw results of the MS05 benchmark session (30 Nov - 1 Dec 2026) |
| 2026-12-01 | `dab35890a9` | `8aff5b23b0` | Count short-lived outside processes in the load check |
| 2026-12-02 | `4a46bbe36a` | `dfde118a8e` | Expect 17 migrations in the bootstrap test |
| 2026-12-02 | `6433ff2284` | `07d5d9df5d` | Upgrade Alpine packages in the image; document the 1 December review |
| 2026-12-02 | `7836fdcdad` | `5bc37743ef` | Read at most 2 KiB of an upstream error body and cancel the rest |
| 2026-12-02 | `df0f257ced` | `a1123023ca` | Record the hosted CI runs of review-dec02 |
| 2026-12-02 | `f92e3c0b07` | `422437e643` | Make secret rotation recoverable with versioned secrets |
| 2026-12-02 | `fc8e97f626` | `387573bcb6` | Run CI on pushes to review-dec02 |
| 2026-12-03 | `33a7ded873` | `c669a9705b` | Record the stub secret-store fix found by the final benchmarks |
| 2026-12-03 | `8335dcbc78` | `8cf1e806d0` | Add the final benchmark session of 2-3 December, with the create soak and the stub secret-store fix |
| 2026-12-03 | `b1c6f2f800` | `6206e2f317` | Bound the in-memory secret store used when Key Vault is off |
| 2026-12-10 | `06a576c014` | `ae76e19415` | Docs: update commit references after the history rewrite of 10 December 2026 |
| 2026-12-15 | `1806d38a25` | `9486a1c969` | Add a map of commit IDs before and after the history rewrite of 10 December 2026 |
