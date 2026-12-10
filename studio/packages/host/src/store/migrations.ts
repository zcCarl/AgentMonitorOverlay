// Schema migrations, applied in order inside one transaction each. Never edit a shipped migration; add a new one.
// A migration that rebuilds tables other tables point at runs with foreign keys off (checked again afterwards).

export type Migration = string | { sql: string; foreignKeysOff: true };

export const MIGRATIONS: readonly Migration[] = [
  // 1: initial schema
  `
  CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('workspace', 'area')),
    workspace_id TEXT REFERENCES workspaces(id),
    column_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK ((scope_kind = 'workspace') = (workspace_id IS NOT NULL))
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    parent_id TEXT REFERENCES sessions(id),
    kind TEXT NOT NULL,
    runtime TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    writer TEXT NOT NULL,
    runtime_ref TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT
  );
  CREATE INDEX sessions_task ON sessions(task_id);
  CREATE UNIQUE INDEX sessions_runtime_ref ON sessions(runtime, runtime_ref) WHERE runtime_ref IS NOT NULL;

  -- Items are never deleted and seq is never reused; a row's body may be replaced (streaming finished, approval answered).
  CREATE TABLE items (
    session_id TEXT NOT NULL REFERENCES sessions(id),
    seq INTEGER NOT NULL,
    id TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    created_at TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (session_id, seq)
  );

  -- Global host event log for the WS stream (resume with ?since=seq).
  CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE annotations (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    item_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX annotations_session ON annotations(session_id);

  CREATE TABLE canvas_docs (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE todos (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  // 2: small key/value settings (scratchpad and other per-install values)
  `
  CREATE TABLE kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  // 3: collaboration (stage 5): task notes and handoffs, mail between sessions, decision requests
  `
  CREATE TABLE task_notes (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX task_notes_task ON task_notes(task_id, created_at);

  CREATE TABLE mail (
    id TEXT PRIMARY KEY,
    to_session TEXT,
    to_task TEXT,
    state TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX mail_to_session ON mail(to_session, created_at);
  CREATE INDEX mail_to_task ON mail(to_task, created_at);

  CREATE TABLE decisions (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    task_id TEXT NOT NULL REFERENCES tasks(id),
    state TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX decisions_state ON decisions(state, created_at);
  `,
  // 4: task checklists from extension pack templates (stage 6)
  `
  CREATE TABLE checklist_items (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    position INTEGER NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX checklist_task ON checklist_items(task_id, position);
  `,
  // 5: scheduler proposals (stage 7)
  `
  CREATE TABLE proposals (
    id TEXT PRIMARY KEY,
    todo_id TEXT NOT NULL,
    state TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX proposals_state ON proposals(state, created_at);
  `,
  // 6: per-session model, reasoning effort and permissions (stage 9), as JSON
  `
  ALTER TABLE sessions ADD COLUMN options TEXT NOT NULL DEFAULT '{}';
  `,
  // 7: structure v2 (design/structure.md): topics, the common space as a built-in workspace, tasks with exactly one
  // workspace and at most one topic, sessions owned by a task or a topic. Tasks from the old cross-workspace area keep
  // a NULL workspace here; the Host resolves them at start-up, where it knows the common space's folder.
  {
    foreignKeysOff: true,
    sql: `
  ALTER TABLE workspaces ADD COLUMN builtin TEXT;

  CREATE TABLE topics (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    workspace_ids TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT
  );

  CREATE TABLE tasks_v7 (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    workspace_id TEXT REFERENCES workspaces(id),
    topic_id TEXT REFERENCES topics(id),
    column_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT
  );
  INSERT INTO tasks_v7 (id, title, workspace_id, topic_id, column_name, created_at, updated_at, archived_at)
    SELECT id, title, workspace_id, NULL, column_name, created_at, updated_at, NULL FROM tasks;
  DROP TABLE tasks;
  ALTER TABLE tasks_v7 RENAME TO tasks;
  CREATE INDEX tasks_topic ON tasks(topic_id);

  CREATE TABLE sessions_v7 (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES tasks(id),
    topic_id TEXT REFERENCES topics(id),
    parent_id TEXT REFERENCES sessions(id),
    kind TEXT NOT NULL,
    runtime TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    writer TEXT NOT NULL,
    runtime_ref TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT,
    options TEXT NOT NULL DEFAULT '{}',
    CHECK ((task_id IS NULL) <> (topic_id IS NULL))
  );
  INSERT INTO sessions_v7 (id, task_id, topic_id, parent_id, kind, runtime, profile_id, workspace_id, title, status, writer, runtime_ref, created_at, updated_at, archived_at, options)
    SELECT id, task_id, NULL, parent_id, kind, runtime, profile_id, workspace_id, title, status, writer, runtime_ref, created_at, updated_at, archived_at, options FROM sessions;
  DROP TABLE sessions;
  ALTER TABLE sessions_v7 RENAME TO sessions;
  CREATE INDEX sessions_task ON sessions(task_id);
  CREATE INDEX sessions_topic ON sessions(topic_id);
  CREATE UNIQUE INDEX sessions_runtime_ref ON sessions(runtime, runtime_ref) WHERE runtime_ref IS NOT NULL;

  CREATE TABLE decisions_v7 (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    task_id TEXT REFERENCES tasks(id),
    state TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  INSERT INTO decisions_v7 (id, session_id, task_id, state, body, created_at) SELECT id, session_id, task_id, state, body, created_at FROM decisions;
  DROP TABLE decisions;
  ALTER TABLE decisions_v7 RENAME TO decisions;
  CREATE INDEX decisions_state ON decisions(state, created_at);

  ALTER TABLE mail ADD COLUMN to_topic TEXT;
  CREATE INDEX mail_to_topic ON mail(to_topic, created_at);
  `,
  },
  // 8: Git Review line comments (stage 11, S11-D), per project; the comment itself is the JSON body.
  `
  CREATE TABLE review_comments (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    path TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX review_comments_workspace ON review_comments(workspace_id, created_at);
  `,
  // 9: file marks (stage 12, S12-D): a marked file or folder with a note; workspace_id NULL for 其他 (outside every
  // project). The mark itself is the JSON body.
  `
  CREATE TABLE file_marks (
    id TEXT PRIMARY KEY,
    workspace_id TEXT REFERENCES workspaces(id),
    path TEXT NOT NULL,
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX file_marks_workspace ON file_marks(workspace_id, position);
  `,
  // 10: archived projects (2026-10-14): hidden from every list until restored; permanent deletion only once archived.
  `
  ALTER TABLE workspaces ADD COLUMN archived_at TEXT;
  `,
  // 11: a project's own note (2026-10-14): what it is, for the person and for agents (project_context).
  `
  ALTER TABLE workspaces ADD COLUMN description TEXT;
  `,
  // 12: a topic's own note (2026-10-15), like a project's: what it is about, for the person and for agents.
  `
  ALTER TABLE topics ADD COLUMN description TEXT;
  `,
  // 13: what wakes a Claude session by itself (2026-10-16, stage 15): its /loop and a usage limit. JSON, NULL = nothing.
  `
  ALTER TABLE sessions ADD COLUMN wake TEXT;
  `,
  // 14: a task's own description (2026-10-17, stage 16): on its canvas card and task page; NULL = none.
  `
  ALTER TABLE tasks ADD COLUMN description TEXT;
  `,
  // 15: 主控 (stage 16): the task the person marks as coordinating its topic; and the topics' own documents.
  `
  ALTER TABLE tasks ADD COLUMN lead INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE topic_docs (
    id TEXT PRIMARY KEY,
    topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX topic_docs_topic ON topic_docs(topic_id, created_at);
  `,
  // 16: 主控's proposals to split work into tasks (stage 16); JSON like the other documents.
  `
  CREATE TABLE task_plans (
    id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX task_plans_state ON task_plans(state, created_at);
  `,
  // 17: 传话 (stage 16): a 主控's messages to other tasks' sessions, and the tasks that take them without asking.
  `
  ALTER TABLE tasks ADD COLUMN relay_auto INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE relays (
    id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX relays_state ON relays(state, created_at);
  `,
  // 18: 书签 (2026-10-19): file marks are kept under a topic (NULL: 未归专题), and passages of conversations are
  // bookmarked too (the mark is the JSON body, as for files).
  `
  ALTER TABLE file_marks ADD COLUMN topic_id TEXT;
  CREATE TABLE chat_marks (
    id TEXT PRIMARY KEY,
    topic_id TEXT,
    session_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX chat_marks_topic ON chat_marks(topic_id, position);
  `,
  // 19: 委派 (2026-10-22): the session that started this one with session_start; the session list shows it under that one.
  `
  ALTER TABLE sessions ADD COLUMN started_by TEXT;
  `,
  // 20: session_start's report (2026-10-22): the session its turns are reported to, kept across restarts.
  `
  ALTER TABLE sessions ADD COLUMN report_to TEXT;
  `,
  // 21: 查看包 (2026-10-23): what agents hand the person to look at (view_open); JSON like the other documents.
  `
  CREATE TABLE view_packs (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    workspace_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX view_packs_session ON view_packs(session_id, updated_at);
  `,
  // 22: 画布审阅 (2026-10-27): agents' remarks and questions on a topic's canvas cards, beside the canvas document.
  `
  CREATE TABLE canvas_callouts (
    id TEXT PRIMARY KEY,
    topic_id TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX canvas_callouts_topic ON canvas_callouts(topic_id, state, created_at);
  `,
  // 23: 远程 step 2 (2026-10-29): this computer's copy of a task a paired device granted it (JSON: where it runs, whether
  // it is still granted, what new sessions may run on); NULL for every task of its own.
  `
  ALTER TABLE tasks ADD COLUMN remote TEXT;
  `,
  // 24: when a session's last turn ended (2026-11-04): Focus's 完成待审核 follows it instead of updated_at, which
  // renaming, settings, archiving and restoring move too. Sessions already ended take updated_at, as Focus read before.
  `
  ALTER TABLE sessions ADD COLUMN ended_at TEXT;
  UPDATE sessions SET ended_at = updated_at WHERE status IN ('idle', 'completed', 'interrupted', 'error');
  `,
  // 25: 放进待办 keeps its first sentence (2026-11-05): it was cut to the title and the rest dropped.
  `
  ALTER TABLE tasks ADD COLUMN first_message TEXT;
  `,
  // 26: 分支 (2026-11-10): the session and turn a fork or a peer fork came from (JSON {sessionId, turn}); NULL otherwise.
  `
  ALTER TABLE sessions ADD COLUMN fork_of TEXT;
  `,
  // 27: 拖拽排序 (2026-11-17): a session's place among those beside it in the list (Session.rank); NULL: never moved.
  `
  ALTER TABLE sessions ADD COLUMN rank REAL;
  `,
  // 28: a session may have no task (R3-25, 2026-12-07, plans/squad-view.md): its owner is a task, a topic, a 小队
  // (squad_id; the 小队 are kv records, so nothing to reference) or none — at most one, where migration 7 had exactly
  // one of task and topic. SQLite changes a CHECK only by building the table again. task_notes: a note may be a
  // session's without a task, and knows its session as a column (a session's last handoff).
  {
    foreignKeysOff: true,
    sql: `
  ALTER TABLE tasks ADD COLUMN lead_session TEXT;
  CREATE TABLE sessions_v28 (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES tasks(id),
    topic_id TEXT REFERENCES topics(id),
    squad_id TEXT,
    parent_id TEXT REFERENCES sessions(id),
    kind TEXT NOT NULL,
    runtime TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    writer TEXT NOT NULL,
    runtime_ref TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT,
    options TEXT NOT NULL DEFAULT '{}',
    wake TEXT,
    started_by TEXT,
    report_to TEXT,
    ended_at TEXT,
    fork_of TEXT,
    rank REAL,
    CHECK ((task_id IS NOT NULL) + (topic_id IS NOT NULL) + (squad_id IS NOT NULL) <= 1)
  );
  INSERT INTO sessions_v28 (id, task_id, topic_id, parent_id, kind, runtime, profile_id, workspace_id, title, status, writer, runtime_ref, created_at, updated_at, archived_at, options, wake, started_by, report_to, ended_at, fork_of, rank)
    SELECT id, task_id, topic_id, parent_id, kind, runtime, profile_id, workspace_id, title, status, writer, runtime_ref, created_at, updated_at, archived_at, options, wake, started_by, report_to, ended_at, fork_of, rank FROM sessions;
  DROP TABLE sessions;
  ALTER TABLE sessions_v28 RENAME TO sessions;
  CREATE INDEX sessions_task ON sessions(task_id);
  CREATE INDEX sessions_topic ON sessions(topic_id);
  CREATE INDEX sessions_squad ON sessions(squad_id) WHERE squad_id IS NOT NULL;
  CREATE UNIQUE INDEX sessions_runtime_ref ON sessions(runtime, runtime_ref) WHERE runtime_ref IS NOT NULL;

  CREATE TABLE task_notes_v28 (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES tasks(id),
    session_id TEXT,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  INSERT INTO task_notes_v28 (id, task_id, session_id, body, created_at)
    SELECT id, task_id, json_extract(body, '$.sessionId'), body, created_at FROM task_notes;
  DROP TABLE task_notes;
  ALTER TABLE task_notes_v28 RENAME TO task_notes;
  CREATE INDEX task_notes_task ON task_notes(task_id, created_at);
  CREATE INDEX task_notes_session ON task_notes(session_id, created_at);
  `,
  },
  // Approval rules and the recent decision log (upstream R5-3).
  `
  CREATE TABLE IF NOT EXISTS permission_rules (id TEXT PRIMARY KEY, body TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS permission_log (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS permission_log_at ON permission_log(at);
  CREATE INDEX IF NOT EXISTS permission_log_session ON permission_log(session_id);
  `,
  // Earlier desk approvals cannot prove which code the person approved.
  `DELETE FROM kv WHERE key GLOB 'desk:service-ok:*' OR key GLOB 'desk:service-command-ok:*';`,
  // 31: logical sessions retain every runtime binding and handoff attempt.
  `
  ALTER TABLE sessions ADD COLUMN active_binding_id TEXT;
  ALTER TABLE sessions ADD COLUMN generation INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE sessions ADD COLUMN pending_handoff TEXT;
  DROP INDEX IF EXISTS sessions_runtime_ref;
  CREATE INDEX sessions_runtime_ref ON sessions(runtime, runtime_ref) WHERE runtime_ref IS NOT NULL;
  CREATE TABLE session_bindings (
    binding_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, profile_id TEXT NOT NULL,
    runtime TEXT NOT NULL, runtime_ref TEXT, generation INTEGER NOT NULL, namespace_fingerprint TEXT,
    status TEXT NOT NULL, scanned_seq INTEGER NOT NULL DEFAULT 0,
    covered_item_versions_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX session_bindings_session ON session_bindings(session_id, created_at);
  CREATE UNIQUE INDEX session_bindings_active_ref ON session_bindings(profile_id, runtime, COALESCE(namespace_fingerprint, ''), runtime_ref)
    WHERE status = 'active' AND runtime_ref IS NOT NULL;
  CREATE TABLE session_handoffs (
    handoff_id TEXT PRIMARY KEY, request_id TEXT NOT NULL, session_id TEXT NOT NULL,
    source_binding_id TEXT, target_binding_id TEXT, generation INTEGER NOT NULL, input_item_id TEXT,
    strategy TEXT NOT NULL, delivery_mode TEXT NOT NULL, phase TEXT NOT NULL,
    included_item_ids_json TEXT NOT NULL DEFAULT '[]', omitted_item_ids_json TEXT NOT NULL DEFAULT '[]',
    payload_hash TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX session_handoffs_session ON session_handoffs(session_id, created_at);
  CREATE INDEX session_handoffs_phase ON session_handoffs(phase);
  INSERT INTO session_bindings(binding_id, session_id, profile_id, runtime, runtime_ref, generation, status, created_at, updated_at)
    SELECT 'binding-' || id, id, profile_id, runtime, runtime_ref, 1, 'active', created_at, updated_at FROM sessions;
  UPDATE sessions SET active_binding_id = 'binding-' || id;
  UPDATE items SET body = json_set(body,
    '$.bindingId', COALESCE(json_extract(body, '$.bindingId'), (SELECT active_binding_id FROM sessions WHERE id = items.session_id)),
    '$.profileId', COALESCE(json_extract(body, '$.profileId'), (SELECT profile_id FROM sessions WHERE id = items.session_id)),
    '$.runtime', COALESCE(json_extract(body, '$.runtime'), (SELECT runtime FROM sessions WHERE id = items.session_id)))
    WHERE type = 'turn';
  `,
  // 32-33: experimental delegation recovery and per-response Claude usage.
  `CREATE TABLE delegation_requests (caller_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, request_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(caller_id, request_id));`,
  `CREATE TABLE claude_call_usage (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, turn_id TEXT NOT NULL, message_id TEXT NOT NULL, model TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(session_id,turn_id,message_id));`,
];
