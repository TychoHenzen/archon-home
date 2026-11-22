# Verify the investigators' answers

Read `$PACK_DIR/archon-goal-sdlc/stage-rules.md` and follow it. Then read
"### Verify" in `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/skills/review-pr/SKILL.md` and the cheap-output
verification rule in `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/standards/model-routing.md`.

The workflow has already merged the answers with `answers` and found the
checkout clean. Check every answer in the batch answers files in the `answers`
directory of `$INPUTS.dir` under that rule, with `$INPUTS.head` as the accepted
head. Read each batch file in its `batches` directory for the questions. Open
the path and line each answered entry cites and confirm its fact is there, and
confirm each unanswered entry names a real search. Write no file.

Declare `failed` as one entry per failing batch, with the batch name from its
file and the exact gap, or as an empty array when every batch passes. The
workflow sends each failed batch back on the next tier.
