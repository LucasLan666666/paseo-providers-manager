# Providers Manager

从 Paseo 侧边栏打开 Providers Manager：选择 Agent，添加或复用网关连接，勾选要放入新建会话选择器的模型。每个连接上的模型上下文窗口、最大输出和能力（推理、图片输入、工具调用）由连接上的所有 Agent 共用；模型选择和默认模型属于各个 Agent。共享连接上的地址或密钥变更会用于引用它的所有配置。

需要 Paseo 0.17.4 或更新的兼容版本，并在 daemon 所在主机安装相应 CLI。管理页会显示每个 Agent 的接入方式：

- **Claude Code**：Anthropic Messages 网关。只有 Claude Code 不认识的模型，或手动填写的值，才会写入上限。
- **Codex**：OpenAI Responses 网关。精确匹配 Codex 内置表的模型保留其上限和推理强度档位；按连接配置的别名映射、允许档位和手动值写入生成的模型目录。
- **GitHub Copilot**：Chat Completions、Responses 或 Anthropic Messages 网关，通过 Copilot CLI 的 providers 配置。
- **OpenCode**：Chat Completions、Responses 或 Anthropic Messages 网关，逐模型上限、能力与密钥写入私有文件，并在打开会话时按连接注入以隔离多个网关。推理模型提供 OpenCode 自己为该模型推导的思考档位。
- **Pi / Oh My Pi**：Chat Completions、Responses 或 Anthropic Messages 网关，逐模型写入上下文窗口、最大输出和能力。推理模型提供思考档位：Pi 使用其标准档位，Oh My Pi 使用它为每个模型报告的档位。
- **Antigravity**：Gemini 兼容网关 + 原生 agy ACP 会话。agy ACP 的模型选择器只接受它内置的模型名（例如 `gemini-4-argon`、`gemini-3.1-pro`，可带 `-low/-medium/-high/-xhigh`）；插件会把网关模型映射到这些名称。在 Paseo 会话中可选择当前模型支持的思考深度。
- **fx**：Chat Completions、Responses 或 Anthropic Messages 网关，写入 fx 的 `settings.json`。
- **Muse Code / Hoplite**：没有可验证的自定义推理网关接口，只能检查并使用各自账号的模型目录。

OpenAI 兼容网关的地址按填写的原样使用，插件不会自动补 `/v1`。Anthropic 和 Gemini 网关可以填主机根地址，也可以带版本路径，它们的 API 路径（`/v1/messages`、`/v1beta/models`）按各自客户端的约定补全。

## 上下文窗口与最大输出

保存或刷新连接时，插件读取网关的模型目录，再按模型名在 [models.dev](https://models.dev) 中匹配，优先采用厂商自己的条目：

- 精确匹配的值直接使用，并标明来源。
- 按同系列推测的值、网上没有公布的输出上限、只在第三方目录中找到的值标为「待确认」，可逐个或一键采用。
- OpenAI 模型默认使用 272K 的计费档位，可对单个模型改用完整窗口。
- 嵌入、重排、图像等不能对话的模型会灰显，不能选择。
- 都查不到的模型使用连接的兜底值（默认 128K / 16K）。

手动值优先；网上的值之后变化时，可以比较两个值再选择。自动得到的最大输出不会达到上下文窗口。

## Provider ID

每个启用的 Agent + 连接组合在 Paseo 中对应一个 provider，ID 为 `pm-<Agent>-<连接名>`，例如 `pm-claude-tokenapi-claude`。连接名会转成小写 ASCII，中文转为拼音（`TokenAPI-国模` → `tokenapi-guomo`），所以连接名不能和其他连接重复。ID 显示在连接卡片上，可以复制。

- 连接改名或用卡片上的「切换连接」换网关时，ID 随新名称改变。引用旧 ID 的 Agent Profile 会在同一次配置写入中自动改用新 ID。
- 取消全部模型时 provider 只是停用，ID 保留，重新选择模型即可恢复。
- 「从此 Agent 移除」或删除连接会删除 provider。
- 插件只改写 Agent Profile，不会改写会话记录、定时任务，以及你写在脚本或提示词里的 ID。ID 变化后，旧会话恢复时会提示 provider 不可用。

从旧版本升级时，原来以连接 UUID 结尾或以 `ppm-` 开头的 ID 全部换成新 ID，Agent Profile 同样自动改写。

## 测试

「测试全部模型」重新读取模型目录并检查实际会生成的参数，不发送推理请求，不消耗 token。模型面板中的「发送测试请求」会给已选的对话模型各发一条极短请求，结果标在每个模型上。

## 语言

在 设置 → 插件 → Providers Manager 中可以选择「跟随 Paseo」、「简体中文」或「English」。该设置保存在当前设备上。

## 数据与安全

连接密钥以明文保存于 daemon 主机的受限数据目录 `$PASEO_HOME/plugin-data/paseo-providers-manager/`，相应 CLI 的启动配置也可能在 Paseo 配置或生成的本地文件中包含密钥。已保存的密钥不会返回管理页。网关收到目录请求、测试请求和所选 Agent 发出的模型请求；复制连接时只有同一域名和端口才会沿用原密钥。models.dev 请求使用独立的无凭据连接。为了得知模型支持哪些思考档位，生成 OpenCode 或 Oh My Pi 的 provider 时，插件会运行一次本机已安装的 `opencode` 或 `omp` 来列出模型；运行时使用占位密钥而非网关密钥，并关闭技能、标题生成和 MCP eval 命名空间，列出模型不会向网关发送请求。CLI 无法应答时，这些模型暂不显示思考档位，插件会在下一次修改时再次读取。启用的组合会在 Paseo 中生成独立的 provider，名称包含 Agent 和连接名称；生成目录在配置变化后保留一段时间，避免正在运行的会话立即失去配置，之后由插件清理。
