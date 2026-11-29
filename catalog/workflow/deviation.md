---
id: deviation
name: Deviation statement
version: '1.0'
effective: 2026-11-29
use_when: Writing the deviation statement of an approved final document whose content template is a required national template.
applies_to: [deviation]
---
Some countries require their national template for participant documents and ask the sponsor to document every deviation from it (for example the AKEK guideline on information and consent, Germany: deviations are justified to the ethics committee and marked in the text). The statement is made from the approved final document, only when the user asks or clicks Create statement.

1. `get_ctis_step` with `deviation` set to the document id: the final text and the national template (its fixed text and structure, and the rule).
2. Compare section by section. A deviation is a change to the template's structure (sections added, removed or moved) or to its fixed wording. Study-specific text the template asks you to fill in is not a deviation; neither is layout.
3. For each deviation give the section, the template text, the change and the reason (the protocol, the population, a national rule). Keep reasons short and factual.
4. Save with `save_ctis` action `save_deviation`. An empty list states that the document follows the template without deviations.
