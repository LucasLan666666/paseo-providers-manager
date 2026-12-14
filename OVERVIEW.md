# Providers Manager

Open Providers Manager from the Paseo sidebar: pick an agent, add or reuse a gateway connection, and choose which models appear in the new-session picker. Each model's context window, max output and capabilities (reasoning, image input, tool calls) are stored on the connection and shared by every agent that uses it; the model selection and default model belong to each agent. Changing a shared connection's URL or key updates every configuration that uses it.

Requires Paseo 0.17.4 or a later compatible version, with each agent's CLI installed on the daemon host. The manager shows how each agent connects:

- **Claude Code**: Anthropic Messages gateway. Limits are written only for models Claude Code doesn't know, or for manual values.
- **Codex**: OpenAI Responses gateway. Models in Codex's built-in table keep its limits and reasoning effort options; per-connection alias mapping, effort allowlists, and manual overrides go into a generated model catalog.
- **GitHub Copilot**: Chat Completions, Responses or Anthropic Messages gateway, through the Copilot CLI's providers file.
- **OpenCode**: Chat Completions, Responses or Anthropic Messages gateway, with per-model context window, max output and capabilities stored in private files and injected when opening a session so multiple gateways stay isolated. Reasoning models offer the thinking variants OpenCode itself derives for them.
- **Pi / Oh My Pi**: Chat Completions, Responses or Anthropic Messages gateway, with per-model context window, max output and capabilities. Reasoning models offer thinking levels: Pi's standard levels, and for Oh My Pi the efforts it reports for each model.
- **Antigravity**: Gemini-compatible gateway plus native agy ACP sessions. agy's ACP model picker only accepts its built-in names (for example `gemini-4-argon` or `gemini-3.1-pro`, optionally with `-low/-medium/-high/-xhigh`); gateway models are mapped onto them. Choose the thinking level in Paseo for the selected model.
- **fx**: Chat Completions, Responses or Anthropic Messages gateway, written to fx's `settings.json`.
- **Muse Code / Hoplite**: no verifiable custom inference gateway; only their own account model lists can be checked and used.

OpenAI-compatible gateway URLs are used exactly as entered; the plugin never adds `/v1` to them. Anthropic and Gemini gateways accept either the host root or a versioned base, and their own API path (`/v1/messages`, `/v1beta/models`) is added as their clients expect.

## Context window and max output

When a connection is saved or refreshed, the plugin reads the gateway's model list and matches each model by name on [models.dev](https://models.dev), preferring the vendor's own entry:

- Exact matches are used directly, with their source shown.
- Guesses from related models, unpublished output limits and values found only in third-party catalogs are marked “to confirm”; adopt them one by one or all at once.
- OpenAI models default to the 272K price tier; the full window can be chosen per model.
- Embedding, reranking, image and other non-chat models are greyed out and cannot be selected.
- Models no source knows use the connection's fallback (128K / 16K by default).

Manual values win; when an online value changes later, you can compare both and choose. An automatic max output never reaches the context window.

## Provider IDs

Each enabled agent + connection pair is one Paseo provider with the ID `pm-<agent>-<connection name>`, for example `pm-claude-tokenapi-claude`. The name is turned into lowercase ASCII, with Chinese written as pinyin (`TokenAPI-国模` → `tokenapi-guomo`), so connection names must differ from each other. The ID is shown on the connection card and can be copied.

- Renaming a connection, or moving an agent to another gateway with "Switch connection" on the card, changes the ID to match the new name. Agent profiles that use the old ID move to the new one in the same config write.
- Clearing all models only switches the provider off; it keeps its ID and comes back when you select models again.
- "Remove from this agent" or deleting the connection deletes the provider.
- Only agent profiles are rewritten. Session records, schedules, and IDs written in your own scripts or prompts are not; after an ID changes, resuming an older session reports the provider as unavailable.

Upgrading from an earlier version replaces the old IDs, which end in the connection UUID or start with `ppm-`, the same way, and moves agent profiles with them.

## Testing

“Test all models” re-reads the model list and checks the values the generated configuration will use. It sends no inference requests and uses no tokens. “Send test requests” in the model sheet sends one tiny request to each selected chat model and shows the result on each model.

## Language

Under Settings → Plugins → Providers Manager, choose “Follow Paseo”, “简体中文” or “English”. The choice is stored on the current device.

## Data and security

Connection keys are stored in plain text in the restricted data directory `$PASEO_HOME/plugin-data/paseo-providers-manager/` on the daemon host, and each CLI's launch configuration may also contain the key in Paseo's config or in generated local files. Saved keys are never returned to the manager page. A gateway receives model-list requests, test requests and the model requests of the agents you enable; a copied connection reuses the original key only for the same host and port. models.dev requests go out without credentials. To learn which thinking levels a model accepts, generating an OpenCode or Oh My Pi provider runs the locally installed `opencode` or `omp` CLI once to list models, with a placeholder key instead of the gateway key and with skills, titles and MCP eval namespaces turned off; listing models sends no requests to the gateway. If a CLI cannot answer, those models are shown without thinking levels and the plugin asks again on the next change. Each enabled combination becomes its own Paseo provider, named after the agent and connection; generated directories are kept for a while after a change so running sessions keep their configuration, then the plugin cleans them up.
