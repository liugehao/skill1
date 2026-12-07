# doc3 迁移页面对比测试

使用 Playwright 对照 `old_e1` 和 `new_e1` 的业务行为及页面呈现。测试及修复技能的用户可见输出统一使用日文，包括进度、报告、差异描述、测试步骤、检查点和最终答复。页面证据保留实际显示的语言。

## 环境准备

需要 Node.js 20 或以上、npm、Playwright 的 Chromium，以及能访问两个系统的网络和获准使用的测试账号。源码可选。

在 `doc3` 目录运行：

```sh
cd .claude/skills/migration-parity
npm ci
npx playwright install chromium
mkdir -p .local playwright/specs
cp -n examples/config.local.json .local/config.json
cp -n examples/pages.json .local/pages.json
```

编辑 `.local/config.json`，分别填入新旧系统的 `baseURL`、登录方式，以及可选的 `sourceDir`。若系统基地址含路径前缀，请保留末尾的 `/`。填写 `baseline` 标识当前测试版本和数据基线。系统版本或数据快照换代时更新该标识。

| 登录方式 | 配置 |
| --- | --- |
| 已有登录会话 | 每边设置 `auth.mode: "state"`，`auth.path` 指向各自的 Playwright storageState JSON，建议放在 `.local/`。 |
| 账号密码 | 首次使用时，技能参考 `examples/login.js` 按实际登录页生成 `playwright/login.js`，已有可用脚本则直接复用。每边设置 `auth.mode: "script"` 和 `auth.path: "playwright/login.js"`。通过环境变量传入 `OLD_E1_USERNAME`、`OLD_E1_PASSWORD`、`NEW_E1_USERNAME`、`NEW_E1_PASSWORD`。 |
| 无需登录 | 设置 `auth.mode: "none"`。 |

如果使用账号密码登录，可以把真实值写在 `.local/.env`，测试启动时会自动读取。需要 Node.js 20.12 或以上。先从技能目录复制模板：

```sh
cp -n examples/auth.env.example .local/.env
```

单账号配置使用 `OLD_E1_USERNAME`、`OLD_E1_PASSWORD`、`NEW_E1_USERNAME`、`NEW_E1_PASSWORD`。多角色配置使用各角色的 `usernameEnv`、`passwordEnv` 作为键名。请在 `.env` 中填写对应值，密码包含空格或 `#` 时使用引号。已由 Shell 或 CI 设置的同名变量优先。会话文件模式仍按 `auth.path` 读取 JSON。

实际配置和会话资料留在 `.local/`。账号密码不要填进页面脚本。各系统的源码路径填好后，如果先读旧源码更高效，可以从旧路由、页面及校验规则起草用例，再以界面验证关键预期。

## 共用数据库怎么测

| 实际环境 | 配置和做法 |
| --- | --- |
| 当前共享业务库，或隔离情况未确认 | 保留模板的 `databaseMode: "shared-operational"`。做查询、显示对比和确认不会落库的表单校验。需要实际写入的场景会记录为未完成。 |
| 双方连接同一个隔离测试库 | 设置 `databaseMode: "shared-isolated"`，两边的 `environment` 都设置为 `isolated`。经授权后才传入 `--allow-write`。旧系统写入验证后先恢复并确认数据，再从相同初始状态测试新系统。 |
| 双方各自有隔离测试库 | 设置 `databaseMode: "separate-isolated"`，两边的 `environment` 都设置为 `isolated`，经授权后传入 `--allow-write`。 |

共享测试库的新增场景使用专用测试键，旧侧新增并验证后删除，再确认新侧从不存在该键的状态开始。更新场景使用合成记录，恢复旧侧更新的初始字段和关联状态后才跑新侧。两侧结束都要验证复原。写入锁、恢复步骤和用例回调详见[共享数据库约定](.claude/skills/migration-parity/references/workflow.md#共享数据库与写入场景)。

## 运行和查看结果

按示例填写 `.local/pages.json` 中的页面 ID、日文标题及新旧入口。把 `examples/page.spec.js` 复制到 `playwright/specs/<页面ID>.spec.js`，替换为对应页面的实际操作及断言。文件可在修复后直接重跑。

```sh
npm run parity -- plan --list .local/pages.json --limit 3
npm run parity -- run --list .local/pages.json --limit 3
npm run parity -- run --list .local/pages.json --id customer-search --video
```

同一列表和测试基线下，批处理自动接着选择未尝试的页面。需要重新测试时传 `--id`。各输出路径以 `doc3` 为基准。每次运行在 `migration-output/runs/<运行ID>/` 中保存日文 `テスト結果.md`、`results.json`、双方截图及可选录像。中间结果和共享写入锁也保存在 `migration-output/`，该目录不纳入版本管理。

当前执行环境如果限制 Chromium 启动，可以在能够访问目标系统且允许运行 Chromium 的本机环境执行这些命令。

## 多角色和数据库 MCP

如果要测试查看、编辑、审批等多个角色，参考 `examples/config.profiles.json`。每个 profile 配一组新旧账号，账号名可以不同。同一角色在不同组织或数据范围下有差别时，也可配置多个 profile。用例可用 `profiles` 限定角色，运行时可用 `--profile` 选择账号。报告和列表进度会记录本次账号组合。

```sh
npm run parity -- run --list .local/pages.json --profile viewer --profile approver
```

提供数据库 MCP 后，可辅助查询测试数据与核验保存结果。隔离测试库中可以用它准备和清理专用数据。测试保存、更新或删除功能时，通过页面触发操作，再借助 MCP 查询是否正确落库。CLI 不需要数据库 MCP；会话中提供的 MCP 由代理调用。单独重跑时所需的数据准备方式应在用例中记录。

## HTML 和数据对比

默认以页面提取的结构化业务数据做断言，以截图复核界面。有需要可以加 `--html`，把截图时的页面源码另存为纯文本文件，便于排查标签、属性或渲染问题。页面源码可能含有隐藏字段，只对允许留存的页面启用。使用截图遮挡的检查点不会保存 HTML。

```sh
npm run parity -- run --list .local/pages.json --id customer-search --profile viewer --html
```

提交和审批等跨角色操作，参考 `.claude/skills/migration-parity/examples/approval-flow.spec.js`。把流程写成同一用例的 `workflow`，为每个阶段指定角色。通过 `--profile` 筛选时，应包含所需的全部角色。脚本中的控件、页面路径和测试数据处理按实际项目实现。

```sh
npm run parity -- run --list .local/pages.json --id approval --profile submitter --profile approver --allow-write
```

## 失败页面的调查与修复

测试后，未通过或未完成的页面集中记录到 `migration-output/failures/failures.json`。清单包括页面、失败用例、基线、账号组合及测试证据的位置。报告和命令行显示的「未合格 ID」对应清单里的 `failureId`，同一测试范围重跑时编号保持稳定。相同范围复测通过后自动移出清单，历史测试报告继续保留。

使用 `migration-repair 調査 <未合格ID1> <未合格ID2>` 或 `migration-repair 修正 <未合格ID1> <未合格ID2>`。只写 `migration-repair 調査` 或 `migration-repair 修正` 时处理调用时整份失败清单。页面名只匹配一条失败记录时也可直接指定页面。调查只对照旧、新源码与已有证据。修复先写调查报告，再改代码并调用测试技能回归指定页面，最后生成包含实际回归结果的修复报告。请在测试配置中填写两个系统的 `sourceDir`。日文调查和修复报告保存在 `migration-output/reports/`。

并行测试时，各子代理使用 `--defer-failures` 保存独立的运行结果。全部结束后，主代理在测试技能目录运行 `node runner.js failures` 更新清单。汇总使用写入锁和原子替换。即使汇总中断，也能从各次运行结果重新生成清单。

调查可以并行。修复先按根因和文件分组，独立组可并行，修改同一文件、变更同一部署环境或争用同一写入资源的任务顺序执行。Claude Code 的代理定义位于 `.claude/agents/`，参考 doc1、doc2 的角色分工。证据整理和现成测试执行用 Haiku，常规分析、编写用例和修复用 Sonnet，复杂根因交给 Opus。两个技能共用[阶段分配规则](.claude/skills/migration-parity/references/delegation.md)。没有子代理或模型选择能力时，当前会话仍可完成同一流程。

## 固定报告格式

[报告格式 v1](.claude/skills/migration-parity/references/report-format.md) 定义测试、调查和修复报告的日文标题、章节顺序、固定字段及判定用语。测试报告由运行器按该格式生成。调查和修复按各自模板填写，使用同一画面 ID 和未合格 ID，并链接原始测试、调查及回归证据。缺项填写「該当なし」「未確認」或「未実施」。


## Git 管理范围

项目根目录的 `.gitignore` 排除 `migration-output/`、`.claude/settings.local.json` 和 `.claude/` 下各级的 `.local/` 目录。测试输出、证据、个人配置和登录会话保存在这些位置。团队共用的技能、代理定义、示例、模板和执行脚本仍通过 Git 分发。
