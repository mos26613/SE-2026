# Prompt: chat

Used by chat.py, the study assistant (US 5.3.1, scope rules from task 159).

## v2 (Jan 1, 2027)

Rules for reminders and events (Bug AB#675). The assistant said it had prepared a reminder without calling the function,
so no Confirm button appeared, and it asked for the day when the student wrote "in 5 hours".

## v1 (Dec 6, 2026)

The prompt as it was in the code before prompts were versioned (US 5.1.4, AB#38), moved here unchanged. Today's date and time are added after it by `chat.system_prompt()`.
