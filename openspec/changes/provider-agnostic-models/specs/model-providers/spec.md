## ADDED Requirements

### Requirement: Route work to configured model providers

The runtime SHALL support multiple named provider profiles and resolve each worker and workflow judge to its assigned or default provider and model.

#### Scenario: Use local and hosted models in one workflow

- **GIVEN** Plumb is assigned to a local OpenAI-compatible profile and Rivet is assigned to a hosted profile
- **WHEN** a workflow runs both roles
- **THEN** each model request goes to the assigned profile with that role's configured model ID

#### Scenario: Run a custom worker

- **GIVEN** a factory assigns a provider and model to a custom worker
- **WHEN** one of its blueprint stages invokes the worker
- **THEN** the runtime uses the worker's assigned provider and model

### Requirement: Pin model routing for an existing thread

New threads SHALL retain the provider, model and endpoint identity resolved for each assigned worker.

#### Scenario: Edit routing while approval is pending

- **GIVEN** a thread has pinned its provider and model and is waiting for approval
- **WHEN** an operator changes the default provider before approving the thread
- **THEN** the pending thread continues with its original provider and model if the endpoint still matches
- **AND** new threads receive the updated configuration

#### Scenario: A pinned endpoint is no longer available

- **WHEN** a thread resumes and its pinned provider is missing or uses a different endpoint
- **THEN** the thread reports the pin conflict instead of sending work to another endpoint

### Requirement: Maintain provider-neutral tool execution

The model harness SHALL normalize provider responses so supported tool calls and their results can flow through the existing worker loop.

#### Scenario: A native provider requests a repository tool

- **WHEN** a model on a supported native provider returns a supported tool call
- **THEN** the harness executes it through the worker's existing permissions
- **AND** the adapter returns the tool result to the model in the provider's expected format

### Requirement: Discover models without exposing credentials

The control plane SHALL expose configured provider profiles and their available model IDs to the authorized workspace without returning provider credentials.

#### Scenario: Browse a configured provider

- **WHEN** an operator requests available models for a configured provider
- **THEN** the workspace can display that provider's model IDs or its discovery error
- **AND** any provider authentication happens on the control plane

#### Scenario: Assign a discovered model to a worker

- **GIVEN** an operator has an editable factory and a configured provider
- **WHEN** the operator assigns a model from that provider to a worker in the workspace
- **THEN** the workspace saves the worker binding as a new factory revision

### Requirement: Preserve single-endpoint and demo setups

The runtime SHALL preserve compatibility with the existing single OpenAI-compatible endpoint configuration and retain demo mode when no model provider is configured.

#### Scenario: Start an existing configured installation

- **GIVEN** a deployment uses the existing model base URL and role model environment variables
- **WHEN** the service starts without a named profile map
- **THEN** the existing endpoint and role model IDs remain effective
