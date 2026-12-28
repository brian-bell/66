# Using 66

Sign in to the web app with the owner API key. For Calendar, Gmail, or GitHub, follow the [connection setup](linux-mint-service.md#connect-briefing-sources).

## Chat and briefings

Use **New chat** in the header to start a conversation. Open the **Chat** menu to switch conversations or run the briefing. While reading earlier messages, use **Jump to latest** to return to the end of the transcript. Replies continue streaming while you read. Choose **Load earlier messages** at the top to go further back. **Stop reply** ends the current reply across devices and keeps any text already received. Closing a tab or leaving the app lets the server continue working.

On supported models, 66 selects Quick, Standard or Deep for each message. Simple rewrites usually use Quick. Complex planning and debugging can use Deep. While waiting, you can see the selected level and which source is being checked. Choose **Think harder** to request Deep yourself. It applies to the next message. To ask about an image, paste, drop or select a PNG or JPEG on the web, or choose a photo on iPhone. The service saves it with the conversation and sends it to the configured model.

Ask ordinary chat to compare a saved briefing with live calendar events, find an email or check GitHub review requests. These tools read connected sources. They can send matching headers, selected message excerpts and other results to the configured gateway. For a quick public lookup, include the public search terms in your latest message. With Brave configured, 66 can send those terms to Brave and read matching pages. Keep private details out of search terms.

From an ordinary chat, choose **Run briefing** to open the Morning briefing conversation. The saved result shows the briefing date, a greeting, a short AI summary when available, and the status of each source. Calendar, Gmail, and GitHub start collapsed. Open a row to see its details and source links. An empty result means the source was checked successfully. Partial and unavailable results show coverage gaps or connection problems.

Ask a follow-up in the same chat. The composer shows which saved briefing the question will use. To ask about an older result, open **Earlier briefings** and choose **Ask about this briefing** on that run.

Gmail results show matching message headers and links. **Generate reply suggestion** sends the subject and an excerpt from the selected email to the configured gateway. It can include general writing preferences such as a brief, friendly tone. It omits the profile itself and saved memories. You can edit and copy the suggestion to Gmail.

## Schedule a briefing

Open **Routines** to configure the Morning briefing or create another briefing with **New routine**. On the routine page, set the weekdays and local time, save and enable the schedule, or choose **Run once**. **Activity** lists runs and links to their results.

To include public pages or feeds, ask 66 in chat to draft a recurring briefing. Review its schedule, sources, and reporting instructions, then choose **Create and enable** or **Save paused**. Automatic discovery of public sources requires the Brave Search key.

## Chat skills

Ask for in-depth research after discussing the options. Check the proposed brief for the correct subjects and any private details before choosing **Start**. Ask for a revised brief if needed. The research runs separately. Read the report and ask follow-ups in the original conversation, where 66 can apply your private constraints to the findings. **Open report** takes you to the research chat.

Ask 66 in chat to make, change, turn off, turn back on, or remove a skill. Review the draft and choose **Save** before it takes effect. You can change Deep research the same way. The card shows the code-enforced limits for each run. If a draft is out of date, reload it and ask for a fresh draft.

66 sends skill names and descriptions to the gateway model in ordinary chats so it can offer a match. It also sends settings when the model reads a skill you are managing, and instructions when you start a run. Keep secrets out of skill settings.

Web search uses `BRAVE_SEARCH_API_KEY` from the [service environment](../.env.example). After you start a run with that ability, 66 sends search queries derived from your request to Brave. It sends your question, public page text for extraction, and the resulting structured findings to the configured gateway model. Skills do not use Calendar, Gmail, GitHub or other private sources. Avoid putting sensitive information in a web skill request.

## Remembering decisions

On the web, hover over a message, tap it or use Tab to reveal **Save to memories**. On iPhone, press and hold a message. Edit the note before saving it. Manage saved notes in Settings. The service supplies these notes to the model in ordinary conversations. Forgetting a note stops that use on subsequent requests. It leaves existing messages, exports and backups intact.

Ask 66 to recall an earlier discussion using a distinctive name or phrase. It can search a limited window of recent chat text and send matching passages and nearby corrections to the model. Save important decisions explicitly for longer-term use.

## Conversation data

The browser saves a verified owner API key in local storage as `66:api-key`. It sends the key as a bearer credential for authenticated requests, including live streams and exports. Use **Sign out** in the **Chat** menu to remove it from this browser. The client also removes a rejected key.

Use **Settings → About you** to tell 66 how you communicate, what you are working toward, and how you want it to help. 66 uses the profile for ordinary chat and briefing follow-ups. When 66 recognizes a drafting request, it withholds the profile and saved notes and may use broad writing preferences. It checks these chat drafts for copied saved text before displaying them. Detection is best effort. Past messages, images and source results may still contain personal details. Keep credentials out of 66 and review text before sharing. Edits apply on the next request. The gateway also receives the profile for briefing summaries when it fits within the model’s context window. Summaries use it only to order supplied findings and shape the wording. Routine reporting instructions still apply, and summaries must identify partial or unavailable sources. 66 checks the summary for copied profile text and, on a match, generates it once more without the profile. Chat exports include profile text used in those chats, even if you later edit or clear the profile.

Chat transcripts, uploaded images, tool results and compaction summaries may include personal data. Treat the state directory, chat exports, and backups as private. Use **Export chat** under **Conversation options** to save a conversation as JSON. To capture the full service state, follow the [backup procedure](linux-mint-service.md#back-up-and-restore-service-state).
