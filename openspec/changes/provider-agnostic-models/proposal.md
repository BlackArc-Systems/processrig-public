## Why

BlackArc currently sends every role through one chat-completions endpoint. Operators need to run different roles on local models, hosted open-weight models, and proprietary services from the same factory.

## What Changes

- Register named model provider profiles for OpenAI-compatible Chat Completions, OpenAI Responses, Anthropic, and Gemini.
- Select a default provider and allow individual roles and custom workers to use different provider/model pairs.
- Discover models from configured providers and expose the results in Factory Studio.
- Preserve existing single-endpoint configuration and demo behavior.

## Capabilities

### New Capabilities

- `model-providers`: Configure, discover, and route worker and workflow decisions to compatible model providers.

## Impact

The change updates server configuration, model adapters, worker resolution, and Factory Studio. Provider credentials stay in the control-plane environment. Repository and tool access continue to use factory configuration.
