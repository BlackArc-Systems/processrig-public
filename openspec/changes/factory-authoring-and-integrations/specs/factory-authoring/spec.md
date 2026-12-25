## ADDED Requirements

### Requirement: Import a complete factory through Studio

An operator SHALL be able to create an editable factory by supplying its manifest and referenced source files.

#### Scenario: Validate an uploaded factory before activation

- **WHEN** the operator imports a folder or selects individual source files and confirms their destination paths
- **THEN** the control plane validates the complete factory and activates it only when the definition is valid

### Requirement: Separate authoring from work and instance settings

The workspace SHALL provide independent destinations for editing factory sources, starting or continuing worker chats, and managing instance credentials.

#### Scenario: Open a factory to add a worker

- **WHEN** the operator opens Factory Studio
- **THEN** the blueprint and source files view exposes an Upload worker action
- **AND** worker chat and instance credentials are accessible through their own destinations

### Requirement: Import Markdown source

An operator SHALL be able to import Markdown as an editable worker or skill source file in a factory.

#### Scenario: Import an existing skill

- **WHEN** an operator imports a Markdown skill into an editable factory
- **THEN** the skill appears in the factory source and can be included in a validated revision

#### Scenario: Import a worker definition

- **WHEN** an operator imports Markdown with valid worker frontmatter and instructions
- **THEN** the imported worker can be referenced by the factory's blueprint

### Requirement: Edit the same blueprint visually and in YAML

The workspace SHALL allow defined visual blueprint changes to update the same factory source that operators can edit as YAML.

#### Scenario: Change a visual stage setting

- **WHEN** an operator changes a supported stage setting in the visual editor
- **THEN** the change appears in the editable factory YAML and can be saved as a validated revision

#### Scenario: Attempt to save an invalid graph

- **WHEN** the edited blueprint violates validation rules or the source revision is stale
- **THEN** the system reports the issue and preserves the active factory revision
