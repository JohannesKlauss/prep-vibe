# How can Codex and Pi drive the AI companion?

Label: wayfinder:research
Type: research
Status: resolved

## Question

Which documented integration interfaces let Codex or the Pi coding agent drive an embedded or companion GM assistant from a process running on the GM’s machine? Compare structured requests and outputs, streaming, provider and authentication dependencies, cancellation, session isolation, tool restrictions, and how the host can expose only the campaign context the GM has authorized. Distinguish the local process from the location of inference and identify any behavior that needs a proof of concept. Keep the driver and provider choices open.

## Answer

Both drivers provide local integration surfaces. Codex App Server offers per-turn schemas and streaming. Pi offers RPC and SDK streaming with custom tools. The selected model endpoint determines where inference runs. Campaign access and evidence validation need host enforcement. Local protocol smoke checks passed, and inference, cancellation during active work, and access boundaries still need a proof of concept. [Research findings](../research/agent-drivers.md).
