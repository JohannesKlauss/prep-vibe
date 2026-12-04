# Logic Prototype

Use this branch for questions about business logic, state transitions, or data shape. Create a runnable interactive prototype in OpenDesign that lets a non-developer drive the model and see what happens.

1. State the question and model in a visible introduction.
2. Keep the model separate from the interface, using a reducer, state machine, pure functions, or another small module suited to the question. Use domain language in the interface.
3. Show the full relevant state in a readable panel and update it after each action. Provide free-play controls for exploring actions in any order.
4. Provide guided scenarios that reset to a known starting state and let the user perform each step. Include the happy path, a difficult edge case, and an invalid action where relevant.
5. Review the working OpenDesign version with the user. Iterate on actions and scenarios as needed, then record the verdict and the version that settled the question.

Use in-memory data unless persistence is the question. Keep presentation restrained so the model and its changes are easy to understand. When implementation is requested, carry the validated logic into the real module deliberately; the prototype interface remains throwaway.
