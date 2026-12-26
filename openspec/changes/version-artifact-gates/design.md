## Revision storage

Store bounded immutable artifact versions with the thread. Gate actions include an instance token so stale approvals cannot advance the run after a revision. Keep earlier reviews available after the thread moves to another gate.

## Worker changes

Run revisions in a disposable directory containing the reviewed files. Provide read-only repository context. Limit writes to the reviewed files. Keep the previous draft if the worker fails or is interrupted. Apply the new version to the actual workspace only after approval.
