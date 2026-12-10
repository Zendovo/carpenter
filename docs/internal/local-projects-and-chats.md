# Local projects and conversations

## Identity and storage

A project has a stable ID in the local profile at `$CARPENTER_HOME/projects/<id>/`.
The profile defaults to `~/.carpenter` and also holds the app's model connection
settings. The project ID identifies the library entry independently of the deck's
title, its folder name, and the slide IDs inside the deck.

- A folder-backed project has a `location.json` containing its canonical absolute
  deck folder, last known title and slide count, and most recent open time.
  `deck.json`, relative image assets, and attached PDFs live with the presentation.
  Creating, importing, copying, or explicitly opening a folder registers it.
  A folder selected only for browsing is available for that server session.
  The library doesn't scan the workspace for presentations.
- An app-managed project stores its deck in the profile entry itself. This includes
  projects created through earlier versions and projects created through the API
  without a destination. The library lists these under **Stored by Carpenter**.
- **Locate folder** updates the location for a missing deck while preserving its
  project ID. **Save a copy** gives the new deck its own ID and starts it with an
  empty conversation. Copying a deck folder by hand transfers its deck files.
  The profile owns the conversations and is needed to transfer them.

The editor URL holds the open project ID for reloads. The root URL opens the
library unless there is an explicit CLI launch project. Within a project,
`chats.json` holds the ordered chat IDs and last selected chat. Opening a project
restores that selection. An existing file named `session.json` is always the
default chat under the same project ID. For a project with no chat index,
Carpenter supplies this default, including its provider transcript and valid
Codex continuation ID. It reads older transcripts in place and adds versioned
display history when the chat is next written. Additional conversations are
stored in `chats/<chatId>.json`. Older profile directories and run records retain
their original paths. Legacy run records belong to the default chat.

## Messages and runs

A chat owns its user-facing history, provider transcript, and Codex continuation
ID and message count. The two transcripts serve different purposes. The visible
history retains prompts, annotations, sketch markup, assistant responses,
reasoning summaries, tool results, and notices. Provider messages retain the
context and tool-call pairs required for follow-ups. Agent inspection screenshots
are stored in the private entry and remain available in chat. One-turn model input
images are omitted from the saved provider transcript. API run journals may keep
their own input and output artifacts.

Each API run remains in `runs/<runId>/` under its project and records its owning
chat and submitted turn. The run checkpoint and trace keep the durable execution
state. Codex stores its continuation in the owning chat. The deck and its undo
stack are shared by all chats. The selected model remains a project setting.

Only one invocation can edit a given project at a time in the local server.
Users can switch chats or projects while a run executes. Selecting a chat does
not change where a running invocation writes. A paused or interrupted API run
blocks new messages in its owning chat until resolved. Resume and cancel use the
run's recorded chat and turn, regardless of what the editor currently shows.
The existing replay checks guard against applying stale tool results after deck
edits. A completed turn is recorded in the chat before its run record becomes
terminal. If Carpenter stops before the final run record write, the saved turn
prevents duplicate resume. Codex clears the old continuation before advancing it
so an interrupted turn can be followed up using the local transcript.

The chat index and conversation files use the deck store's atomic temporary-file
replacement. The submitted message is saved before a model call. Visible streamed
progress is checkpointed in batches, then saved at the end of the turn. After a
process stop, the most recent uncheckpointed partial text may be missing. The
submitted message and committed deck edits remain. Partial tool-call batches stay
in the run checkpoint and never become input to an unrelated turn. This model
assumes one local server per profile.

Chat views and writes are under `/api/projects/:projectId/chats`. Use
`POST /:chatId/select` to select a chat, `POST /:chatId/messages` to send,
and `POST /:chatId/measure` for a browser measurement continuation. The older
project-level chat and measurement routes use the selected chat. Project-level
run endpoints continue to use stable run IDs and expose their chat association.

## Library previews and deletion

The library reads saved first-slide PNGs immediately and schedules background
validation. It checks while the library is open and debounces refreshes after
deck edits for projects the library has seen. One queued capture per project
runs through the existing Chrome renderer. The cache key uses the first slide's
rendered markup and referenced image bytes, including inherited backgrounds.
Unrelated slide changes can reuse the cached image. The worker rechecks inputs
before publishing, discards the preview for an empty deck, and keeps the last
successful preview if rendering fails. A blank preview uses a library placeholder.

**Delete project** confirms the project path and storage type. For a folder-backed
project it removes the profile entry, including conversations, traces, and its
thumbnail. The registered deck folder stays on disk. For an app-managed project
the deck files in the verified entry are also deleted. Carpenter refuses to
delete an entry containing unrecognized files, symlinks, or another registered
project folder. Deletion renames the verified entry out of the library before
removing it and is unavailable during an active invocation.
