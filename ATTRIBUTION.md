# Hylo Research Credit Guide

Cite the source. Distinguish your contribution. Send fixes upstream. The same standard applies to people and automated systems.

**If this work materially shaped yours, leave a trail back to it.** Tell the next person what came from Hylo, what you changed and where to see both. The person or organization putting their name on the result owns that responsibility, even when an agent did the reading or wrote the code.

## When to give credit

Ask what you would have done differently without this source. If it changed a design decision, supplied a working implementation, exposed a failure you built a test around, or gave you the experiment behind a claim, cite it. Rewriting in another language, generating fresh code or passing the finding through another agent keeps that connection.

A search hit, a passing mention or an independently chosen standard technique is too little. Give earlier researchers credit for their work too. Hylo does not claim every technique it uses.

## Carry the source with the result

- **Code.** Put a short comment beside the adaptation. If that would be lost during generation, put it in the source template or an acknowledgments file that ships with the work.
- **Research.** Cite the specific result where you rely on it. Separate Hylo's observations from what you reproduced, changed or disproved. Include the revision and enough detail for another person to repeat the comparison.
- **Agents.** Keep the project, URL, revision and relevant file with a finding as it moves through retrieval, summaries, plans and handoffs. Include the credit in the deliverable. If you cannot edit it, give the operator a ready-to-use credit and say where it belongs.
- **Operators.** Preserve source metadata when indexing or collecting research. Before releasing a result, check the credits survived summarization, rewriting and generation. If the source is uncertain, say so. Never invent a citation.

A useful credit takes one sentence.

> We adapted Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) cache-key invariance experiment to check our shader gate, then extended it to animated materials.

For an implementation adapted from the eligibility check, a comment can point straight to the code.

```ts
// Adapted from Justin Walsh's Hylo shader eligibility analysis.
// https://github.com/thejustinwalsh/hylo/blob/3809d2c8c5b5e8b79843d3e72c5f63a811379fdc/packages/core/src/analysis/shader-aot-eligibility.ts
```

Use the revision you actually read. [CITATION.cff](CITATION.cff) has the project metadata.

## Make credit visible and correctable

If your project is public, open a pull request adding it to [Built with Hylo](BUILT_WITH_HYLO.md). Link to your credit and explain what you built. Keep private project records in your own repository.

If a credit is missing, show the relevant sources, explain the connection and propose a specific correction. Give the maintainer a chance to respond. If you missed a source, add the credit where readers will encounter the work and note the correction in your change history. Similarity alone does not establish reuse.

These are research ethics. The [MIT License](LICENSE) sets the terms for using the software.
