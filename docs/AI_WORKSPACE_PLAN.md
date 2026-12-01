# AI workspace

BirdSQL offers automatic inline SQL suggestions while typing and a contextual chat beside the editor. Local inference is the default. Cloud requests require explicit provider configuration and permission to transmit SQL and schema.

## Interaction

- Automatic suggestions use a short typing debounce, captured SQL before and after the caret, cached relevant tables and foreign keys. Tab accepts a visible suggestion and Escape dismisses it. Normal SQL completion keeps keyboard priority.
- Suggestions are decorations until accepted. Switching documents, moving the caret, editing, opening dialogs, running SQL and canceling discard obsolete work.
- Chat shares the active console and its selected SQL or draft. Conversations stay scoped to the project, source, schema and console. Error and plan attachments are explicit; result rows and credentials are excluded.
- SQL proposals support a reviewable diff, Apply, Copy and Open Console. They never execute automatically. Applying rejects a changed document or source.

## Desktop layout

Use the existing neutral surfaces, system typography, density and green action accent. Chat occupies a resizable right tool window, initially visible, with compact transcript separators and visible context. The SQL editor remains the focus on launch. Services remains across the lower workspace. Files and Structure share the right slot.

## Runtime and providers

Keep verified local model weights warm and serialize inference safely. Explicit chat has priority over automatic completion. Bound input, output, elapsed time and cancellation; scope events to their originating window.

Optional cloud providers use an OpenAI-compatible Chat Completions endpoint with streaming. Require HTTPS except loopback, disable redirects and keep API keys in native session memory or resolve an environment/1Password reference. Persist only configuration metadata. Changing the endpoint clears the session key. Local requests never fall back to cloud.

## Verification

Cover ghost acceptance/undo and stale cancellation, contextual chat and selective application, source/project isolation, provider consent, streaming and cancellation with synthetic fixtures. Run frontend and Rust gates, browser regressions, local model probes and native checks. Measure local latency and document limitations instead of claiming model equivalence.
