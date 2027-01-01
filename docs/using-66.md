# Using 66

Sign in to the web app with the owner API key. For Calendar, Gmail, or GitHub, follow the [connection setup](linux-mint-service.md#connect-briefing-sources).

## Chat and briefings

Use **New chat** in the header to start a conversation. Open the **Chat** menu to switch conversations or run the briefing. While reading earlier messages, use **Jump to latest** to return to the end of the transcript. Replies continue streaming while you read. Choose **Load earlier messages** at the top to go further back. **Stop reply** ends the current reply across devices and keeps any text already received. Closing a tab or leaving the app lets the server continue working. Search messages to open a result with its neighbors. Use message actions to quote, edit in a new branch, branch from a selected turn, or regenerate a reply while keeping the original conversation.

On the web, choose **Hide chat** in **Conversation options** to take a chat out of chat lists and past-chat recall without deleting it. To restore it, open **Chat → Hidden chats** and choose **Bring back**. Conversation and enabled routine chats can’t be hidden. Saved memories and files are separate and are not removed.

On supported models, 66 selects Quick, Standard or Deep for each message. Simple rewrites usually use Quick. Complex planning and debugging can use Deep. While waiting, you can see the selected level and which source is being checked. Choose **Think harder** to request Deep yourself. It applies to the next message. While a reply is running, send a correction or queue a follow-up. Both clients show when the server applies a correction. A late correction stays in the queue. Use **Resume queue** after stopping a reply or restarting the host. Use **Continue reply** if the model reached its output limit.

Attach files from the composer, paste screenshots, or choose photos on iPhone. 66 supports PNG and JPEG on models with image input and can extract text from selected PDF pages, DOCX, plain text, Markdown, and CSV. Review each preview before sending. The preview shows the selected image or the exact text excerpt the model receives. File actions let you download or delete the stored original.

Ask for an editable draft or comparison, then open it under **Editable outputs**. Edits save as revisions outside the conversation. If another device saved first, review its revision and choose which text to save. Restore an earlier revision from history. Drafts stay on the host.

Ask ordinary chat to compare a saved briefing with live calendar events, find an email or check GitHub review requests. These tools read connected sources. They can send matching headers, selected message excerpts and other results to the configured gateway. For a quick public lookup, include the public search terms in your latest message. With Brave configured, 66 can send those terms to Brave and read matching pages. Keep private details out of search terms.

From an ordinary chat, choose **Run briefing** to open the Morning briefing conversation. The saved result shows the briefing date, a greeting, a short AI summary when available, and the status of each source. Calendar, Gmail, and GitHub start collapsed. Open a row to see its details and source links. An empty result means the source was checked successfully. Partial and unavailable results show coverage gaps or connection problems.

Ask a follow-up in the same chat. The composer shows which saved briefing the question will use. To ask about an older result, open **Earlier briefings** and choose **Ask about this briefing** on that run.

Gmail results show matching message headers and links. **Generate reply suggestion** sends the subject and an excerpt from the selected email to the configured gateway. It can include general writing preferences such as a brief, friendly tone. It omits the profile itself and saved memories. You can edit and copy the suggestion to Gmail.

## Schedule a briefing

Open **Routines** to configure the Morning briefing or create another briefing with **New routine**. On the routine page, set the weekdays and local time, save and enable the schedule, or choose **Run once**. **Activity** lists runs and links to their results.

To include public pages or feeds, ask 66 in chat to draft a recurring briefing. Review its schedule, sources, and reporting instructions, then choose **Create and enable** or **Save paused**. Automatic discovery of public sources requires the Brave Search key.

## Chat skills

Ask for in-depth research after discussing the options. Review or edit the public brief, exact search terms and direct URLs before choosing **Start**. The run can also read exact URLs returned by an approved search. To widen the search, request and approve a fresh offer. The research runs separately. Read the report and ask follow-ups in the original conversation, where 66 can apply your private constraints to the findings. **Open report** takes you to the research chat.

Ask 66 in chat to make, change, turn off, turn back on, or remove a skill. Review the draft and choose **Save** before it takes effect. You can change Deep research the same way. The card shows the code-enforced limits for each run. If a draft is out of date, reload it and ask for a fresh draft.

66 sends skill names and descriptions to the gateway model in ordinary chats so it can offer a match. It also sends settings when the model reads a skill you are managing, and instructions when you start a run. Keep secrets out of skill settings.

Web search uses `BRAVE_SEARCH_API_KEY` from the [service environment](../.env.example). After you start a run with that ability, 66 sends only the approved search terms to Brave. It sends your question, public page text for extraction, and the resulting structured findings to the configured gateway model. Skills do not use Calendar, Gmail, GitHub or other private sources. Avoid putting sensitive information in a web skill request.

## Remembering decisions

On the web, hover over a message, tap it or use Tab to reveal **Save to memories**. On iPhone, press and hold a message. Edit the note before saving it. Manage saved notes in Settings. The service supplies these notes to the model in ordinary conversations. Forgetting a note stops that use on subsequent requests. It leaves existing messages, exports and backups intact.

Ask 66 to recall an earlier discussion using a distinctive name or phrase. It can search a limited window of recent chat text and send matching passages and nearby corrections to the model. Save important decisions explicitly for longer-term use.

## Conversation data

The browser saves a verified owner API key in local storage as `66:api-key`. It sends the key as a bearer credential for authenticated requests, including live streams and exports. Use **Sign out** in the **Chat** menu to remove it from this browser. The client also removes a rejected key.

Use **Settings → About you** to tell 66 how you communicate, what you are working toward, and how you want it to help. 66 uses the profile for ordinary chat and briefing follow-ups. When 66 recognizes a drafting request, it withholds the profile and saved notes and may use broad writing preferences. It checks these chat drafts for copied saved text before displaying them. Detection is best effort. Past messages, images and source results may still contain personal details. Keep credentials out of 66 and review text before sharing. Edits apply on the next request. The gateway also receives the profile for briefing summaries when it fits within the model’s context window. Summaries use it only to order supplied findings and shape the wording. Routine reporting instructions still apply, and summaries must identify partial or unavailable sources. 66 checks the summary for copied profile text and, on a match, generates it once more without the profile. Raw archives can include historical profile text, even after edits or removal.

Chat transcripts, uploaded images, tool results and compaction summaries may include personal data. Treat the state directory, chat exports, and backups as private. Use **Export chat** under **Conversation options** to save the visible transcript as JSON. **Download raw archive** includes internal records and tool payloads. File deletion removes the stored original and its preview from future model input. Past replies and existing backups can retain information from the file. To capture the full service state, follow the [backup procedure](linux-mint-service.md#back-up-and-restore-service-state).
