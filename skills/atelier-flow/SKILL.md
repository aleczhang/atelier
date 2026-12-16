---
name: atelier-flow
description: 开发团队的 feature、bug、refactor、chore 流程、闸门命令和决策日志。Lead 在拆任务前加载。
whenToUse: 需要选择 playbook、排列任务依赖，或查阅闸门脚本子命令时。
---

# 流程

闸门脚本在插件资源目录的 `bin/atelier.mjs`。在会话工作区运行，不要设置 bash 的 `workdir`。

## feature

1. `init --playbook feature --verify "<验收命令>"`。
2. architect 只定类型、模块边界和状态归属，并用 `plan save` 保存计划。记下它打印的哈希。
3. 停下来等批准。两条路不要混用：
   - 用户在自己的终端执行 `plan approve`。代理执行不带 `--kage-issue` 的 `plan approve` 会被拒绝。
   - 跑在 Kage 上时，Lead 把计划正文和当前哈希发到该 issue，然后停。成员回复要是 `author_type` 为 `member` 的评论，紧挨着这个哈希表示批准，例如 `批准计划 <hash>` 或 `approve <hash>`。然后 Lead 执行 `plan approve --kage-issue <issue-id>`。不要用 Kage 的 `issue approve`，那是接受 issue，不是批准计划。`agent` 和 `system` 的评论不算。没有当前哈希的成员评论不算。计划一改，哈希就变，旧评论不能批准新计划。
4. 批准后创建任务：实现任务的 `write_scopes` 按目录分开；验证任务依赖实现任务；ship 任务依赖验证任务。
5. 至少启动 implementer 和 verifier。风险高或用户要求时，在验证通过后启动 adversary。最后启动 shipper。
6. verifier 跑 `evidence record --task <id> --kind verify`。shipper 跑 `--kind ci`。
7. `status` 出现 `DONE` 后向用户汇报。不要合并。

## bug

1. `init --playbook bug --verify "<回归或复现命令>"`。不需要计划批准。
2. 先让失败被真实命令打出来。修的时候补上这条回归。
3. implementer 修改，verifier 记录证据。需要时 adversary 用 `adversary record` 留下真正复现的缺陷。
4. shipper 记录 CI 证据。`status` 为 `DONE` 后再汇报。

## refactor

与 feature 相同，计划必须先被批准。用户终端用 `plan approve`；跑在 Kage 上用 `plan approve --kage-issue <issue-id>`，不要用 Kage 的 `issue approve`。验收命令应证明行为没有被改坏，通常是现有测试。architect 写清楚哪些边界不动。

## chore

给初始化、安装依赖、准备部署环境用。Lead 自己做，不启动 implementer，不叫 verifier。

1. `init --playbook chore --verify "<能证明环境可用的命令>"`。它写入 `chore.json`，不占用 `run.json`。可以在开发 run 之前或之后执行。
2. 直接改环境。不需要 `plan approve`。危险命令仍然被拒绝。
3. 做完后 Lead 自己运行 `chore check`。只有杂务时，`status` 出现 `CHECK_FRESH` 和 `DONE` 才算检查通过。
4. 生产部署、密钥和删除数据只准备命令，由用户确认并自己执行。
5. 构建或部署配置如果更接近功能开发，改走 feature，交给 implementer，验收命令里包含环境检查。已有未批准的 feature 或 refactor 时，chore 不会打开那个闸门。

再次 `init --playbook chore` 会替换上一条杂务记录。开发 playbook 的第二次 init 仍然失败。

## 闸门

| 命令 | 谁来跑 | 作用 |
| --- | --- | --- |
| `init --playbook <feature\|bug\|refactor> --verify "<cmd>"` | Lead | 写入 `run.json`。一个项目只有一次，再次 init 会失败。 |
| `init --playbook chore --verify "<环境检查>"` | Lead | 写入 `chore.json`。不占用开发 init。再次执行会替换杂务记录。 |
| `chore check` | Lead | 跑杂务的环境检查并记下指纹。不需要 verifier。 |
| `plan save --text "<markdown>"` | architect | 写入计划。不代表批准。 |
| `plan approve` | 用户的终端 | 记下当前计划哈希。计划一改就失效。代理不能跑。 |
| `plan approve --kage-issue <issue-id>` | Lead（仅 Kage） | 用 `kage issue comment list <issue-id>` 读评论（默认就是 JSON，不要加 `--json`）。至少一条 `author_type` 为 `member` 的评论紧挨当前哈希并表示批准（`批准`、`同意`、`approve` / `approved` / `approval`、`lgtm`；`不批准` 和 `do not approve` 不算），才记下哈希。失败则不批准。不要用 Kage 的 `issue approve`。 |
| `evidence record --task <id> --kind verify` | verifier | 跑 init 时的验证命令并记下指纹。 |
| `evidence record --task <id> --kind ci` | shipper | 跑 CI 命令。`status` 要看到新鲜的 `CI_FRESH`。 |
| `evidence record --task <id> --kind plan` | architect | 仅当计划已批准。 |
| `evidence check --task <id>` | 任何人 | 只读检查，不写证据。 |
| `adversary record --id <id> --task <id> --repro "<cmd>"` | adversary | 复现命令退出码为 0 才保留。 |
| `adversary recheck` | adversary | 复现命令不再成功才把缺陷标成已解决。 |
| `decision add --id <id> --status proposed\|accepted\|superseded --decision "<text>"` | Lead | 追加 `decisions.tsv`。 |
| `status` | Lead | 退出码 0 且输出 `DONE` 才算闸门通过。 |

指纹是 `git rev-parse HEAD`、相对 HEAD 的 diff，以及未跟踪文件内容。`.dsh/atelier` 不计入指纹，避免脚本写状态把自己标成过期。指纹变了，旧证据不能用来 `complete`。

`true`、`echo`、`exit 0` 这类命令不能当作验证或复现。

## 决策日志

文件是 `.dsh/atelier/decisions.tsv`，列是 `recorded_at`、`id`、`status`、`decision`、`context`。用脚本追加。不要手改。

## 不要做的事

不要启用 worktree，不要假设有远程队友、合并队列或文件锁。`write_scopes` 重叠只会警告。不要把临时 subagent 留在板上当常驻成员。不要把“以后注意”只写进提示词；能变成测试或检查的教训就写成测试或检查。
