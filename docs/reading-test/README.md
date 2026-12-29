# The reading test

Can somebody who is responsible for people's data see what a change does, without reading code? [We do not know](../niche.md#what-we-do-not-know). The test is made for three people who have not seen Skimra. It has not been done, and the owner decided on 2026-12-29 that it is not required.

| File | Is |
|---|---|
| `2026.12.29_LasprovDeltagare.docx` | What each person reads and answers, in Swedish. Five pages |
| `2026.12.29_LasprovLedare.docx` | For whoever holds the test: how to do it, the answers, and when it is passed. Never shown to those who take it |
| `before.skim`, `change-1.skim` to `change-3.skim` | The app of a swimming club that does not exist, and three changes to it |
| `change-1.txt` to `change-3.txt` | What `skimra contract <change> --from before.skim` says, word for word. The last line, with the number to approve, is left out |

One change does what was asked, and somebody can do more. One does what was asked, and also lets every trainer see every child. One only takes something away.

**Passed** when all three people see what is wrong with the second change, say why, and need no help, and at least two of them judge both the others right. This was decided before anybody had taken the test, so do not move it afterwards.

`tests/rights.rs` compares the reports with what Skimra says now. When the words change, write the reports again and put them in the document too.
