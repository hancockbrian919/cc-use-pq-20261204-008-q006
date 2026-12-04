# 协作课堂身份与凭证台账

这是一个用于虚构成人教学工作坊的本地台账。它核对登记身份、公钥持有、现场见证与独立审核，再按课堂或展示用途发行签名凭证。台账保存作品摘要和本人声明，不接收作品正文。声明由提交人负责，审核决定和真实到场事实各自留有出处。

## 运行

使用锁定的 Node.js 22.23.4，依赖仅为 Node.js 自带的 SQLite 和密码组件。

    node src/main.mjs --help
    npm run acceptance
    npm run rotation
    npm test
    npm run build

输入文件使用 UTF-8 JSON，单个短横线从标准输入读取文档。操作时刻使用带毫秒的 UTC 时间。成功输出 JSON，材料被拒时输出结构化错误并返回退出码 1，审计发现不一致时返回退出码 2。

CLI 在受信本地工作站使用。工作站负责核对教务操作者与传入的角色代号，也负责限制数据库文件、批量结果和签发密钥的访问。学员现场动作必须另外提供与已登记凭据相符的签名。发行公钥可独立提供给核验人，数据库中的签发私钥不对核验人公开。

## 课堂办理

- 管理员通过 init 登记教务名册并取得发行公钥，再用 room 预约课堂、工位、会话时限与当地教务职责。登记员以 person、admit 登记教学身份与课堂成员资格。另一位担保人用 bind 登记个人公钥和期限。
- 现场人员用 challenge 为指定身份、工位和公钥发出短期挑战。本人用 prove 提交 Ed25519 签名，再由现场人员用 witness 见证并开启会话。一个身份或工作位同时只允许一项待完成挑战或活动会话。签名域和值格式见 demo/fixture.mjs。
- 现场会话内，declare 需要签明动作、请求号、会话、身份代次和动作序号。作品按主题及前一版追溯。独立人员使用 review，办理通过或退回。退回后提交人可以签署真正修订过的版本。较新的修订被独立接受时，较旧发行件留作历史核验。
- 现场人可用 end 收尾，本人可签署 exit。工位过期可用 sweep 清理。工位暂停可先由现场人提交 seat-check，再由管理员独立复核。原会话不会随工位恢复重新开启。

## 发行和查证

- 原审核人用 issue 签发课堂或展示凭证。它包含此用途和课堂内的稳定别名、摘要和期限。verify 验证发行事实并分开返回历史真实性与现行状态。核验人可用 receipt 按具体场次签收。展评审批及受限工位签到使用 exhibit、approve-exhibit 和 exhibit-checkin。已经到场的记录在后来凭证失效后依然可查，且继续计入当期场次参加人数。
- suspend 暂停身份，同时结束当前挑战和会话、撤回旧公钥。恢复以新的密钥持有证明及独立核准重新绑定。旧签发和办理历史保留，新身份不会恢复原凭证的当前效力。可用 certificate-chain 和 recovery-case 核对签署、见证、决策与历史凭据。
- status-edition 可签发某课堂和用途的短期状态册。离线核验时以独立取得的发行公钥复验两份文档，可提供独立保存的最小流水位置。结果只代表状态册签发时所支持的资格及材料本身的截止时间，离线端在收到新版之前看不到之后的暂停。实际展评签到通过台账的现行状态办理。
- 查询文档由 view 和 args 组成。room、review-inbox、revisions、exhibit、person、seat-history、seat-checks 及其他查询遵守名册权限。对长清单通过 after、limit 与 next 分页。audit 验证动作哈希链与当前关系，timeline 显示事件次序。要独立确认历史前缀，请保存 audit 返回的 through 与 hash，再作为随后审计的检查点使用。

## 发行密钥更替

发行密钥按代次登记在 `issuers`（init 取得的根钥为 issuer-1），凭证与状态册的签名正文带 `issuer` 代次，台账按签发时代次选钥复验，因此旧签发事实在换钥后仍可核对。

- `succession-start` 由 admin 发起：台账在受信工作站内生成新一代 Ed25519 资格，登记明确的生效窗口 `starts/ends`（最长 30 天）。`succession-approve` 必须由 `audit` 独立核准（且不得是发起人）；核准时用旧钥签名一份 `issuer-succession` 更替文书，内容含新旧公钥与指纹、世代、窗口、账本检查点（`seq/head`）、发起与核准出处，然后把 settings 与现行代次切换到新钥。待核准提案可用 `succession-cancel` 取消。新窗口的 `issue` 与 `status-edition` 一律使用新资格。
- 旧凭证不失效：在线 `verify` 分开返回材料状态与 `qualification` 资格闸门。更替窗口内旧代次为 `transition`，`receipt` 与 `exhibit-checkin` 仍可受理；到达窗口端为 `window-closed`，旧凭证只保留历史核验，新受理返回 `issuer_qualification`。`succession` 视图返回更替文书与核准记录，`issuer-status` 视图（admin/audit/verifier）列出全部代次、窗口、核准与停用。
- 若另行决定提前结束旧资格，admin 用 `retire-issuer` 针对非现行代次办理：旧钥自签 `issuer-retirement` 停用文书（含时点、原因、决定人与检查点），该代次立即标记 retired。此后所有展场的在线判断在同一事务语义下收敛为 `retired`，旧凭证的新签收/签到一律拒绝；已经写入的 `exhibit_arrivals`、`verifications` 与证书链、审计哈希链及当时所用发行信任依据全部保留可查，`exhibit` 视图逐条给出 `qualification` 现行标注。
- 离线核验 `desk offline-verify UTC JSON` 的材料除 `publicKey/certificate/edition/scope` 外，可带 `successions`（旧钥签名的更替链文书数组，按世代首尾相接）与 `retirements`（停用文书数组）；`scope` 可带 `minimumSeq` 或独立检查点 `checkpoint:{seq,head}`，以及 `report:true`。核验以柜台独立持有的旧公钥为根：先验更替链，只有链中旧钥签名的文书才能引入新发行公钥，再用链上密钥复验状态册与凭证，从而辨别收到的材料是否代表有权的新发行方。返回中 `trust` 给出链与指纹，`qualification` 给出窗口/停用闸门，`knownThrough` 给出材料最多能确认到的流水位置与时点，`decision.canAcceptNew/blockers/notice` 给出裁决。严格模式下状态册未生效/过期、早于检查点、窗口关闭或资格停用都返回结构化错误（`edition_stale`、`succession_window`、`issuer_retired`、`succession_chain`、`signature`）并退出 1；`report` 模式不抛政策错误，只如实报告边界。只持旧资料、未收到更替链或新材料的柜台，其报告基础为 `pinned-old-key-only`，必须以 `knownThrough` 为限表述；收到旧钥签名的停用文书后，即使没有新公钥也能把裁决收敛为 `issuer-retired`。
- `npm run rotation` 运行完整换代实操剧本（CLI 驱动）：旧钥签发与东西两翼真实签到、独立核准更替、新钥签发、过渡场次旧凭证受理、旧公钥离线链核验、检查点/窗口边界、提前停用与全站收敛、已存签到和证书链证明、旧资料柜台的已知状态报告；47 项断言全过后写出 `demo/rotation-report.json`。设置 `ROTATION_KEEP=目录` 可保留实际办理的 SQLite 台账供独立查询。
