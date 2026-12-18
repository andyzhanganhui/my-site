-- 英语补差 D1 表结构（SQLite 方言）
-- 设计约束：任何表都没有分数、扣分类字段；作答只记录用到几级提示、是否展示了答案。
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS guardian (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,          -- 来自 Cloudflare Access，小写
  display_name TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS student (
  id TEXT PRIMARY KEY,
  nickname TEXT NOT NULL,              -- 只收昵称，不收真实姓名
  grade INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS guardian_student (
  guardian_id TEXT NOT NULL REFERENCES guardian(id),
  student_id TEXT NOT NULL REFERENCES student(id),
  role TEXT NOT NULL CHECK (role IN ('owner','companion')),
  PRIMARY KEY (guardian_id, student_id)
);

CREATE TABLE IF NOT EXISTS word_group (
  id INTEGER PRIMARY KEY,
  theme TEXT NOT NULL,
  level TEXT NOT NULL,                 -- primary / g7 / g8a / g8b / exam
  unit INTEGER,
  seq INTEGER NOT NULL                 -- 学习顺序
);

CREATE TABLE IF NOT EXISTS word (
  id INTEGER PRIMARY KEY,
  word TEXT NOT NULL,
  phonetic TEXT,
  meaning TEXT NOT NULL,
  level TEXT NOT NULL,
  unit INTEGER,
  is_phrase INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  group_id INTEGER REFERENCES word_group(id)
);
CREATE INDEX IF NOT EXISTS idx_word_lower ON word(lower(word));

CREATE TABLE IF NOT EXISTS word_state (
  student_id TEXT NOT NULL REFERENCES student(id),
  word_id INTEGER NOT NULL REFERENCES word(id),
  skill TEXT NOT NULL CHECK (skill IN ('listen','write','read')),
  box INTEGER NOT NULL DEFAULT 1 CHECK (box BETWEEN 1 AND 5),   -- Leitner 档位
  next_due TEXT NOT NULL,              -- YYYY-MM-DD（北京时间）
  status TEXT NOT NULL CHECK (status IN ('todo','learning','known')),
  first_seen TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (student_id, word_id, skill)
);
CREATE INDEX IF NOT EXISTS idx_ws_due ON word_state(student_id, next_due);

CREATE TABLE IF NOT EXISTS study_session (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES student(id),
  segment TEXT NOT NULL CHECK (segment IN ('A','B','C')),   -- A 学习 / B 阅读或写作 / C 复习
  started_at INTEGER NOT NULL,         -- 毫秒时间戳
  ended_at INTEGER,
  seconds INTEGER,
  closed_reason TEXT,                  -- done / time_limit
  local_date TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attempt (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES study_session(id),
  student_id TEXT NOT NULL REFERENCES student(id),
  word_id INTEGER REFERENCES word(id),
  skill TEXT NOT NULL,
  hint_level INTEGER NOT NULL CHECK (hint_level BETWEEN 0 AND 3),
  answer_shown INTEGER NOT NULL CHECK (answer_shown IN (0,1)),
  outcome TEXT NOT NULL CHECK (outcome IN ('first_try','after_hint','shown')),
  at INTEGER NOT NULL,
  local_date TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS passage (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  level TEXT NOT NULL,
  questions TEXT NOT NULL,             -- JSON 数组
  source_note TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS passage_read (
  student_id TEXT NOT NULL REFERENCES student(id),
  passage_id INTEGER NOT NULL REFERENCES passage(id),
  session_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (student_id, passage_id)
);

CREATE TABLE IF NOT EXISTS lookup (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES student(id),
  passage_id INTEGER REFERENCES passage(id),
  token TEXT NOT NULL,
  word_id INTEGER REFERENCES word(id),
  at INTEGER NOT NULL,
  local_date TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS writing_sample (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES student(id),
  session_id TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('sentence','frame','essay')),
  prompt TEXT NOT NULL,
  body TEXT NOT NULL,
  words INTEGER NOT NULL,
  seconds INTEGER NOT NULL,
  at INTEGER NOT NULL,
  local_date TEXT NOT NULL
);
