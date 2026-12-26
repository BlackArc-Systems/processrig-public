# Workflow lifecycle hooks

## Why

Factories need to hand off work while a run is in progress. A stage should be able to start a reviewer, a run can open a related workflow, and a tool event can start a separate follow-up.

## What Changes

- Add ProcessRig lifecycle triggers to Open Factory Spec automation files and the Automations interface.
- Launch linked child runs in the same factory or a different factory.
- Support required child runs at safe workflow checkpoints, with durable dispatch and a visible wait state.

## Impact

The run store gains a lifecycle outbox. Factory definitions and older runs continue to load without lifecycle hooks.
