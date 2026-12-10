# Resources release plan

PR #406 proposed 156 resource pages at once: 120 guides and 36 tools. This plan publishes 73: the 21 pages already live, 42 new guides and 10 new tools, in five reviewed batches. Ten more guides survive as the text of their matching tool page. The other 73 proposals were cut or merged into a stronger page. Reasons are listed below.

Why: Google's scaled-content and helpfulness signals apply site-wide. Dozens of templated pages that answer the same question in different words can lower trust in the whole crrt.ai domain. Fewer, distinct pages that each answer one task are safer and more useful.

## Batches

| Batch | Contents | Planned merge |
| --- | --- | --- |
| 1. Tools and resource platform | 10 tools, each carrying the text of the guide that answers the same search, plus platform changes | 2026-12-15 |
| 2. Feedback and review guides | 9 guides | 2027-01-05 |
| 3. Design-to-code fidelity and design-system guides | 12 guides | 2027-01-19 |
| 4. Coding-agent and AI-prototype guides | 11 guides | 2027-02-02 |
| 5. Storybook, verification and comparison guides | 10 guides | 2027-02-16 |

Before merging a batch: a named reviewer completes its rows in `resources-editorial-review.csv`. They fact-check claims and sources, replace generic examples with tested ones where possible, and expand any guide that does not fully answer its question. Most new guides are about a two-minute read today. After each batch is live, check Search Console indexing and impressions before merging the next.

## Guides (120 brief topics)

| # | Topic | Decision |
| --- | --- | --- |
| 1 | How to turn “this looks off” into actionable UI feedback | Already live |
| 2 | What context belongs in a visual bug report? | Merged into live visual-feedback-for-coding-agents: repeats its target, build, state and verification advice |
| 3 | How to point to the right element on a crowded screen | Text used on the screenshot-annotator tool page (batch 1) |
| 4 | How to separate design preference from a usability problem | Batch 2 (2027-01-05) |
| 5 | How to write acceptance criteria for a visual change | Merged into live visual-feedback-for-coding-agents: largely the same workflow |
| 6 | When should feedback include video instead of screenshots? | Batch 2 (2027-01-05) |
| 7 | How to report a bug that appears only after interaction | Batch 2 (2027-01-05) |
| 8 | How to report responsive issues precisely | Already live |
| 9 | How to turn conflicting stakeholder comments into a decision | Batch 2 (2027-01-05) |
| 10 | How to request missing context without restarting a review | Merged into 67: requesting missing context is the ambiguous-feedback question |
| 11 | How to run a focused 15-minute prototype review | Already live |
| 12 | How to triage a large feedback batch | Batch 2 (2027-01-05) |
| 13 | How to merge duplicate feedback without losing evidence | Merged into 12: deduplication is a step of triage |
| 14 | How to choose review-batch size for agent fixes | Merged into 64: batch size is the same decision as splitting a large change |
| 15 | How to keep feedback attached to the right prototype version | Batch 2 (2027-01-05) |
| 16 | How to write a review request people can act on immediately | Merged into live client-prototype-review |
| 17 | How to collect asynchronous review without a long meeting | Batch 2 (2027-01-05) |
| 18 | How to tell reviewers what changed since their last visit | Merged into 15: what changed since the last visit is version tracking |
| 19 | How to close a feedback loop with evidence | Merged into live verify-a-ui-fix |
| 20 | How to measure feedback cycle time honestly | Cut: niche internal metric with no search demand |
| 21 | Why does my prototype look different from my design? | Text used on the screenshot-overlay tool page (batch 1) |
| 22 | How to compare a design frame with a browser screenshot | Already live |
| 23 | How to find typography mismatches in a prototype | Batch 3 (2027-01-19) |
| 24 | How to fix spacing drift without random pixel tweaks | Batch 3 (2027-01-19) |
| 25 | How to translate Auto Layout intent into browser constraints | Batch 3 (2027-01-19) |
| 26 | How to preserve image crop and aspect ratio from design | Text used on the image-crop-playground tool page (batch 1) |
| 27 | How to preserve icon alignment and visual weight | Cut: icon alignment is a minor detail of guide 28 |
| 28 | Why do shadows, borders, and radii feel wrong in code? | Batch 3 (2027-01-19) |
| 29 | How to match desktop intent without breaking mobile | Merged into live report-responsive-ui-issues |
| 30 | How to define “matches the design” before implementation | Merged into live visual-feedback-for-coding-agents: defining 'matches the design' is acceptance criteria |
| 31 | HEX vs RGB: convert colors without changing appearance | Text used on the hex-rgb-converter tool page (batch 1) |
| 32 | How to check text contrast before sending design feedback | Merged into the live text contrast checker page |
| 33 | How to review color pairs across light and dark themes | Already live |
| 34 | How to move raw colors into semantic design tokens | Batch 3 (2027-01-19) |
| 35 | How to find near-duplicate colors in a token set | Text used on the similar-color-finder tool page (batch 1) |
| 36 | How to convert px to rem with the right root size | Merged into the live px-to-rem converter page |
| 37 | How to preview a type scale on real UI content | Text used on the type-scale-playground tool page (batch 1) |
| 38 | How to choose line height for dense product interfaces | Batch 3 (2027-01-19) |
| 39 | How to map inconsistent spacing onto a shared scale | Text used on the spacing-scale-mapper tool page (batch 1) |
| 40 | How to review design-token changes before release | Text used on the token-file-diff tool page (batch 1) |
| 41 | What belongs in a minimum viable design system? | Already live |
| 42 | How to decide whether two buttons need one component | Batch 3 (2027-01-19) |
| 43 | How to audit component drift across product screens | Batch 3 (2027-01-19) |
| 44 | How to document component behavior beyond appearance | Merged into live document-components-for-coding-agents |
| 45 | How to design empty, loading, error, and success states together | Text used on the component-state-matrix tool page (batch 1) |
| 46 | How to keep design and code token names aligned | Batch 3 (2027-01-19) |
| 47 | How to handle design-system exceptions without permanent drift | Cut: niche, little search demand |
| 48 | How to review a shared-component change across consumers | Batch 3 (2027-01-19) |
| 49 | How to retire duplicate components safely | Batch 3 (2027-01-19) |
| 50 | How to turn repeated UI feedback into system improvements | Batch 3 (2027-01-19) |
| 51 | What makes a design system usable by coding agents? | Merged into live document-components-for-coding-agents: broad overview of the same advice |
| 52 | How to write a design-system brief an agent can follow | Merged into live document-components-for-coding-agents |
| 53 | How to give an agent component usage rules | Already live |
| 54 | How to make an agent reuse components instead of inventing them | Batch 4 (2027-02-02) |
| 55 | How to expose design tokens to an agent clearly | Already live |
| 56 | How to document interaction contracts for agents | Merged into live document-components-for-coding-agents |
| 57 | How to keep agent design context current as components change | Merged into live design-decisions-for-coding-agents |
| 58 | Which design rules belong in linters versus human review? | Batch 4 (2027-02-02) |
| 59 | How to evaluate whether design-system context improves agent output | Batch 4 (2027-02-02) |
| 60 | How to record design decisions so agents preserve intent | Already live |
| 61 | How to turn approved visual feedback into an agent brief | Merged into live visual-feedback-for-coding-agents: repackages its outcome, context and verification |
| 62 | What should an agent know before changing a UI component? | Merged into live document-components-for-coding-agents |
| 63 | How to scope one visual fix without changing unrelated UI | Already live |
| 64 | How to break a large design change into reviewable tasks | Batch 4 (2027-02-02) |
| 65 | How to preserve constraints while rewriting vague feedback | Merged into live visual-feedback-for-coding-agents |
| 66 | How to pass screenshots and element context to an agent | Batch 4 (2027-02-02) |
| 67 | How to handle ambiguous feedback before an agent starts | Batch 4 (2027-02-02) |
| 68 | How to report an unsuccessful agent fix | Batch 4 (2027-02-02) |
| 69 | How to include verification steps in every agent task | Merged into live verify-a-ui-fix |
| 70 | How to choose copied prompts versus connected feedback retrieval | Merged into 114: the same prompts-versus-MCP comparison |
| 71 | What to review before sharing an AI-generated prototype | Already live |
| 72 | How to distinguish a convincing mockup from a working flow | Batch 4 (2027-02-02) |
| 73 | How to review a Lovable prototype before stakeholder feedback | Already live |
| 74 | How to review a v0 prototype against an existing design system | Already live |
| 75 | How to find missing states in AI-generated forms | Already live |
| 76 | How to review generated tables with realistic data | Batch 4 (2027-02-02) |
| 77 | How to check navigation and back-button behavior in a prototype | Batch 4 (2027-02-02) |
| 78 | How to spot placeholder content that distorts a design review | Merged into 76: placeholder content is the realistic-data problem |
| 79 | How to test responsive behavior between standard breakpoints | Merged into live report-responsive-ui-issues |
| 80 | How to prioritize prototype problems before a demo | Merged into 12: prioritising before a demo is triage |
| 81 | How to organize a Storybook design review | Already live |
| 82 | Which component variants deserve their own review examples? | Merged into live storybook-design-review |
| 83 | How to review light and dark component themes together | Merged into live review-light-and-dark-themes |
| 84 | How to catch text overflow before components reach production | Text used on the text-stress-test-generator tool page (batch 1) |
| 85 | How to document feedback on a specific component state | Merged into live visual-feedback-for-coding-agents |
| 86 | How to review component interactions as well as visuals | Batch 5 (2027-02-16) |
| 87 | How to review components with realistic data fixtures | Merged into 76: realistic fixtures is the same realistic-data intent |
| 88 | How to connect component feedback to affected product screens | Merged into 48: shared-component change across consumers |
| 89 | How to keep a component review from becoming a redesign | Merged into live scope-a-visual-fix |
| 90 | How to assemble component context for a coding agent | Merged into live document-components-for-coding-agents |
| 91 | How to verify a UI fix before marking feedback resolved | Already live |
| 92 | What can screenshot comparison prove—and what can it miss? | Batch 5 (2027-02-16) |
| 93 | How to distinguish intentional visual changes from regressions | Batch 5 (2027-02-16) |
| 94 | How to stabilize screenshots for reliable comparisons | Batch 5 (2027-02-16) |
| 95 | How to review keyboard access after an agent UI change | Batch 5 (2027-02-16) |
| 96 | How to review focus indicators across themes | Merged into 95: focus indicators are part of the keyboard review |
| 97 | How to verify error messages help users recover | Batch 5 (2027-02-16) |
| 98 | How to check layout after text zoom and content expansion | Batch 5 (2027-02-16) |
| 99 | How to inspect a shared-token change for visual regressions | Merged into the token-file diff tool page (guide 40) |
| 100 | How to reopen a resolved issue with useful evidence | Merged into 68: reopening a fix is reporting an unsuccessful fix |
| 101 | How to onboard a client to their first prototype review | Already live |
| 102 | How to ask stakeholders the right questions at each stage | Merged into live client-prototype-review |
| 103 | How to assign feedback ownership across design and engineering | Cut: generic project-management advice, no CRRT angle |
| 104 | How to define review rounds without endless revisions | Batch 2 (2027-01-05) |
| 105 | How to preserve decisions made in Slack during a UI review | Merged into live design-decisions-for-coding-agents |
| 106 | How to hand feedback between time zones | Cut: generic remote-work advice, no CRRT angle |
| 107 | How to distinguish product feedback from new project scope | Batch 2 (2027-01-05) |
| 108 | How to collect final design approval with traceable evidence | Merged into live client-prototype-review: approval belongs in the end-to-end client workflow |
| 109 | How to review several client projects without mixing context | Cut: generic agency advice, no CRRT angle |
| 110 | How to share review examples without exposing client data | Cut: niche, little search demand |
| 111 | Screenshot comments versus element-pinned feedback | Batch 5 (2027-02-16) |
| 112 | Video feedback versus written feedback for interaction bugs | Merged into 6: the same video-versus-screenshot decision |
| 113 | Slack-only review versus feedback attached to a prototype | Batch 5 (2027-02-16) |
| 114 | Manual prompts versus MCP feedback handoff | Batch 4 (2027-02-02) |
| 115 | Design-first versus screenshot-only agent instructions | Merged into 66: screenshots and element context for agents |
| 116 | Existing design system versus ad hoc styles in agent-built UI | Merged into 54: reuse components instead of inventing them |
| 117 | One large agent request versus small reviewed changes | Merged into 64: one large change versus small reviewed changes |
| 118 | A worked light/dark design-system review from issue to fix | Merged into live review-light-and-dark-themes |
| 119 | Inflight and CRRT: which prototype review workflow fits? | Batch 5 (2027-02-16) |
| 120 | Choosing between visual feedback and visual regression tools | Already live |

## Tools (36 brief utilities)

| # | Tool | Decision |
| --- | --- | --- |
| 1 | HEX / RGB converter | Batch 1 (2026-12-15) |
| 2 | Text contrast checker | Already live |
| 3 | Light / dark color preview | Cut: the live contrast checker and light/dark guide already cover paired themes |
| 4 | Color-to-token mapper | Cut: mostly reformats typed names as CSS; guide 34 covers semantic tokens |
| 5 | Similar-color finder | Batch 1 (2026-12-15) |
| 6 | px / rem converter | Already live |
| 7 | Type-scale playground | Batch 1 (2026-12-15) |
| 8 | Line-height playground | Merged into the type-scale playground as a line-height slider |
| 9 | Spacing-scale mapper | Batch 1 (2026-12-15) |
| 10 | Token-file diff | Batch 1 (2026-12-15) |
| 11 | Screenshot overlay | Batch 1 (2026-12-15) |
| 12 | Before / after slider | Merged into the screenshot overlay as a before/after divider mode |
| 13 | Image-crop playground | Batch 1 (2026-12-15) |
| 14 | Shadow / border / radius playground | Cut: three basic sliders, weak as a shadow generator; guide 28 covers the topic |
| 15 | Icon-alignment playground | Cut: thin playground with little search demand |
| 16 | Component-state matrix | Batch 1 (2026-12-15) |
| 17 | Text stress-test generator | Batch 1 (2026-12-15) |
| 18 | Feedback brief builder | Already live |
| 19 | Screenshot annotator | Batch 1 (2026-12-15) |
| 20 | Acceptance-criteria builder | Cut: a form that returns the typed text; the live feedback brief builder covers it |
| 21 | Video-or-screenshot selector | Cut: a three-option dropdown with canned answers; guide 6 answers it |
| 22 | Review-request builder | Cut: a form that returns the typed text; the live client-prototype-review guide covers it |
| 23 | Prototype review checklist | Cut: duplicates the live ui-review-checklist-ai-generated-apps guide |
| 24 | Feedback triage worksheet | Cut: a form-style worksheet; guide 12 covers triage |
| 25 | Conflicting-feedback worksheet | Cut: a form-style worksheet; guide 9 covers the decision |
| 26 | Review-version tracker | Cut: a manual table with no persistence or build lookup; it also had a status/export mismatch |
| 27 | Change-summary builder | Cut: a form that returns the typed text; the live verify-a-ui-fix guide covers it |
| 28 | Fix-resolution card | Cut: a form that returns the typed text; the live verify-a-ui-fix guide covers it |
| 29 | Feedback-cycle calculator | Cut: works, but measures a metric with no search demand |
| 30 | Agent handoff builder | Cut: a form that returns the typed text; the live feedback brief builder covers handoff |
| 31 | Design-system context builder | Cut: a form that returns the typed text; the live document-components guide covers it |
| 32 | Component contract builder | Cut: a form that returns the typed text; the live document-components guide covers it |
| 33 | Design-decision template | Cut: a form that returns the typed text; the live design-decisions guide covers it |
| 34 | Failed-fix report builder | Cut: a form that returns the typed text; guide 68 covers failed fixes |
| 35 | Component-impact map | Cut: a form-style worksheet; guide 48 covers shared-component changes |
| 36 | Guided before/after case | Cut: an illustration, not a tool; the live light/dark guide covers it |
