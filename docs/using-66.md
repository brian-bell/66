# Using 66

Sign in to the web app with the owner API key. For Calendar, Gmail, or GitHub, follow the [connection setup](linux-mint-service.md#connect-briefing-sources).

## Chat and briefings

Use **New chat** in the header to start a conversation. Open the **Chat** menu to switch conversations or run the briefing. While reading earlier messages, use **Jump to latest** to return to the end of the transcript. Replies continue streaming while you read.

From an ordinary chat, choose **Run briefing** to open the Morning briefing conversation. The saved result shows the briefing date, a greeting, a short AI summary when available, and the status of each source. Calendar, Gmail, and GitHub start collapsed. Open a row to see its details and source links. An empty result means the source was checked successfully. Partial and unavailable results show coverage gaps or connection problems.

Ask a follow-up in the same chat. The composer shows which saved briefing the question will use. To ask about an older result, open **Earlier briefings** and choose **Ask about this briefing** on that run.

Gmail results show matching message headers and links. **Generate reply suggestion** sends an excerpt from the selected email and your saved profile, if any, to the configured gateway. You can edit and copy the suggestion to Gmail.

## Schedule a briefing

Open **Routines** to configure the Morning briefing or create another briefing with **New routine**. On the routine page, set the weekdays and local time, save and enable the schedule, or choose **Run once**. **Activity** lists runs and links to their results.

To include public pages or feeds, ask 66 in chat to draft a recurring briefing. Review its schedule, sources, and reporting instructions, then choose **Create and enable** or **Save paused**. Automatic discovery of public sources requires the Brave Search key.

## Chat skills

Ask for in-depth research in chat, then choose **Start** on the Deep research offer. The run works in a separate chat. Choose **Open report** to see the findings and sources. Ask follow-up questions in the research chat.

Ask 66 in chat to make, change, turn off, turn back on, or remove a skill. Review the draft and choose **Save** before it takes effect. You can change Deep research the same way. The card shows the code-enforced limits for each run. If a draft is out of date, reload it and ask for a fresh draft.

66 sends skill names and descriptions to the gateway model in ordinary chats so it can offer a match. It also sends settings when the model reads a skill you are managing, and instructions when you start a run. Keep secrets out of skill settings.

Web search uses `BRAVE_SEARCH_API_KEY` from the [service environment](../.env.example). After you start a run with that ability, 66 sends search queries derived from your request to Brave. It sends your question, public page text for extraction, and the resulting structured findings to the configured gateway model. Skills do not use Calendar, Gmail, GitHub or other private sources. Avoid putting sensitive information in a web skill request.

## Conversation data

The browser saves a verified owner API key in local storage as `66:api-key`. It sends the key as a bearer credential for authenticated requests, including live streams and exports. Use **Sign out** in the **Chat** menu to remove it from this browser. The client also removes a rejected key.

Use **Settings → About you** to tell 66 how you communicate, what you are working toward, and how you want it to help. 66 sends the saved profile to the configured gateway with every chat request, including follow-ups about saved briefings. Edits apply on the next request. The gateway also receives the profile for briefing summaries when it fits within the model’s context window. Summaries use it only to order supplied findings and shape the wording. Routine reporting instructions still apply, and summaries must identify partial or unavailable sources. 66 checks the summary for copied profile text and, on a match, generates it once more without the profile. Chat exports include profile text used in those chats, even if you later edit or clear the profile.

Chat transcripts and compaction summaries may include personal data. Treat the state directory, chat exports, and backups as private. Use **Export chat** under **Conversation options** to save a conversation as JSON. To capture the full service state, follow the [backup procedure](linux-mint-service.md#back-up-and-restore-service-state).
