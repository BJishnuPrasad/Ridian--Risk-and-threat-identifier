# How Ridian is built

```
Jira page (React)  ->  resolvers  ->  queue  ->  analysis (up to 15 minutes)  ->  Forge storage
                                                   |- Bitbucket: pull request, diff, files, CI results
                                                   |- Jira: the linked issue
                                                   |- fixed rules on the parsed code
                                                   '- Claude, hosted by Atlassian
```

| Folder | What is in it |
|---|---|
| `src/clients` | Bitbucket and Jira access |
| `src/analysis` | Diff and Python parsing, dependency graph, tests, general security, risk score |
| `src/financial` | Financial threat knowledge base, scenario analysis, engine and test generator |
| `src/ai` | Prompt, answer format, and the checks on every answer |
| `src/pipeline` | The order of the steps |
| `src/storage`, `src/resolvers` | Saved reports, settings, access checks and page requests |
| `static/ridian` | The user interface |

## Risk score

No AI output is ever used as a score. The score is arithmetic on facts, so the same facts give the same result.

| Factor | Weight |
|---|---|
| Code complexity | 12 |
| File criticality | 15 |
| Dependency impact | 15 |
| Requirement mismatches | 15 |
| Test adequacy | 12 |
| General security | 11 |
| Financial threat exposure | 20 |

Below 30 is low, 30 to 59 medium, 60 to 79 high, and 80 or more critical.

- **A factor that could not be assessed** is left out, and the others are scaled up. Missing information
  never looks like safety. The report names what was left out.
- **A change that is not financial** gets zero for the last factor.
- **One weakness counts once.** If a requirement or security finding is about the same control as a
  financial finding, only the financial factor scores it, and the other factor says so.
- **Floors.** A critical defect that the fixed rules can prove sets the score to at least 80, and a high one
  to at least 60. An AI finding cannot do this.

AI findings do affect the requirement, general security and financial factors, through a severity that has been checked.

## Financial Threat Intelligence

The engine runs only when a pull request touches a financial operation or a check that one relies on.
It has seven threats: duplicate payment and replay, recipient impersonation, limit and authorisation
bypass, fake collect request, QR manipulation, account takeover, and manipulated approval. Each one lists the controls that stop it.

For each control, the engine reads the operation, the code it calls and its callers, both before and after the change:

| Result | Meaning |
|---|---|
| In place | A check was found on every path that was read |
| Not enough evidence | The code only mentions it, or only some callers check it |
| No evidence found | Nothing was found. It may be enforced somewhere else |
| Removed or bypassed | This pull request takes the check away, or passes the approval as a fixed `True` |

Only the last one can be a confirmed defect, and only when every file could be read. "Confirmed" means the
check is gone from that function. It does not mean that fraud has happened or is possible in production.

The AI can add a finding if it quotes real code. It can also point at a check the rules missed. That turns
a confirmed defect into something to check, but cannot make it disappear.

Suggested tests are skeletons that call `pytest.skip`, so an empty test can never pass as evidence.
Ridian shows them for copying and never writes to the repository.

To add a threat or control, edit `src/financial/financialThreatKnowledgeBase.ts`.

## Security

- Code, comments, issue text and pull request text are treated as untrusted. They go to the model between
  markers with a random code, and text that tries to instruct an AI reviewer is reported.
- Every AI finding must quote code that exists in the file. Others are dropped and counted in the report.
- A claim that something is missing can be a concern, never a defect.
- The backend can only contact `api.bitbucket.org` outside Atlassian, and refuses redirects to other hosts.
- Reports keep short excerpts as evidence, never whole files. Lines with a possible secret are masked.
- Admin rights are checked on the server for settings and for deleting reports.
- The demo has made-up users and addresses, and makes no real payment.
