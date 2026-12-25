---
name: Change evidence
description: Classify the completed run using recorded verification evidence.
scopeMode: task
passingScore: 1
labels:
  - value: verified
    score: 1
    description: A recorded verification check succeeded with no failed checks.
  - value: unverified
    score: 0
    description: Verification failed or was absent.
x-blackarc:
  method: verification
---
Accept the run when at least one executed verification check succeeded and no recorded check failed.
