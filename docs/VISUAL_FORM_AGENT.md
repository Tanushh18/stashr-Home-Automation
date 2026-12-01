# Stashr Visual Form Agent (test branch)

This branch adds a visual screen-understanding loop to Stashr Hub and an owned demo application used to verify it end to end.

## What is included

- Hub captures a screenshot and a compact Accessibility element tree from its own demo activity.
- The server sends both to a configured vision-capable model and requests exactly one next action.
- The server validates the action against a strict allow-list and fixed synthetic demo answers before returning it to Hub.
- Hub fills a field, presses a known demo button, selects a known demo option, or scrolls, then captures the next screen.
- Completion is accepted only after the visible success text "Demo application submitted successfully" appears.
- The website page at /job-agent-test shows Hub status, vision-provider availability, run status, model, screen summary and the event timeline.

The demo activity and final Submit test application button are owned by Stashr. No external website is opened and no real job application is sent.

## Requirements

- A paired Stashr Hub device connected to the same Stashr account.
- Android 11 (API 30) or newer for the Accessibility screenshot API.
- Stashr Hub's Accessibility service enabled.
- At least one supported vision provider configured on the Stashr server.

## Vision provider configuration

Choose a vision-capable model from a provider already supported by Stashr. Configure its key and an explicit model override:

| Provider | API key | Model override |
| --- | --- | --- |
| OpenAI | OPENAI_API_KEY | FORM_AGENT_OPENAI_MODEL |
| Anthropic | ANTHROPIC_API_KEY | FORM_AGENT_ANTHROPIC_MODEL |
| Gemini | GEMINI_API_KEY | FORM_AGENT_GEMINI_MODEL |
| Groq (opt-in) | Stashr Groq key pool | FORM_AGENT_GROQ_MODEL |
| Ollama (opt-in) | OLLAMA_URL | FORM_AGENT_OLLAMA_MODEL |

An explicit FORM_AGENT_*_MODEL override is required for every provider. Stashr will not reuse a generic text-model default: select a model documented by its provider as supporting image input. Groq must also be enabled for the linkedin service in Stashr's Groq key pool. Ollama must point to a locally hosted vision model.

Screenshots are resized/compressed to fit the server request limit, sent to the configured vision provider to make a decision, and are not stored in the visual test database. The server stores run status, provider/model names, a short Accessibility text summary and event notes.

## Run the test

1. Deploy the server and website code from this branch to a test environment that uses the Stashr database and the configured vision key.
2. Build/install the debug APK from the workflow artifact named stashr-hub-visual-form-test-debug.
3. Open Stashr Hub and confirm its Accessibility service is connected.
4. Open the Stashr website and visit Visual form lab at /job-agent-test.
5. Confirm that the Hub is Online and a vision provider is Ready.
6. Press Run demo application. Watch the status and event timeline until it completes or reports a safe failure.

The screen flow includes personal demo fields, checkboxes, radio buttons, a review page and a local success page. The answer values are synthetic: Demo Candidate, demo.candidate@example.test, 9999900000, 2 years and Gurugram.

## Build locally

From the hub-app directory run:

    ./gradlew testDebugUnitTest assembleDebug --no-daemon

The branch workflow runs server tests, web lint/tests/build, Hub unit tests and builds the debug APK. It uploads the APK as a 14-day workflow artifact.

## Safety and limitations

This validates the screenshot → Accessibility → vision plan → action → next-screen verification loop on the Stashr-owned demo activity. It does not claim that every arbitrary third-party form can be filled successfully. Real job sites vary, may have CAPTCHA/login steps, and can prohibit automation. The visual runner is intentionally restricted to its own demo package and server-validated action allow-list. Use permitted, user-approved integrations for real external applications.
