## ADDED Requirements

### Requirement: Attach material to a work request

The system SHALL accept bounded plain-text attachments in supported formats and provide their contents to the worker as request evidence.

#### Scenario: Attach a pricing table

- **WHEN** an operator submits a supported CSV file with a request
- **THEN** the worker receives the CSV contents as evidence
- **AND** the runtime keeps the attachment outside the source workspace unless a worker explicitly creates a file

#### Scenario: Enforce intake limits

- **WHEN** attachments exceed the file count or combined size limit, or use an unsupported format
- **THEN** the system rejects the request and identifies the violated limit

### Requirement: Retrieve individual deliverables

The workspace SHALL expose completed work products written under `deliverables/` as individually downloadable files.

#### Scenario: Download a prepared quote

- **GIVEN** a completed thread produced `deliverables/quote.md`
- **WHEN** the operator opens that thread's artifacts
- **THEN** the workspace offers the quote file for download as well as any Git patch
