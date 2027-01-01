/**
 * PostgreSQL 표 정의 — NCH 전용(nch_*). lib/db.ts 가 접속 대상마다 처음 한 번 실행한다.
 * 모두 CREATE … IF NOT EXISTS 라 여러 번 실행해도 안전하고, 기존 데이터를 건드리지 않는다.
 * 열을 더할 때는 아래에 ALTER TABLE … ADD COLUMN IF NOT EXISTS 를 덧붙인다(PostgreSQL 9.6+).
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS nch_users (
  username      VARCHAR(64)  PRIMARY KEY,
  password_hash TEXT         NOT NULL,
  role          VARCHAR(10)  NOT NULL DEFAULT 'normal',
  must_change   BOOLEAN      NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS nch_runs (
  id            VARCHAR(20)  PRIMARY KEY,
  created_at    TIMESTAMPTZ  NOT NULL,
  started_at    TIMESTAMPTZ  NULL,
  ended_at      TIMESTAMPTZ  NULL,
  status        VARCHAR(16)  NOT NULL,
  exit_code     INT          NULL,
  task          TEXT         NOT NULL,
  target        VARCHAR(255) NOT NULL,
  mode          VARCHAR(8)   NOT NULL,
  ladder        JSONB        NOT NULL,
  max_iters     INT          NOT NULL,
  dry_run       BOOLEAN      NOT NULL DEFAULT FALSE,
  edit_format   VARCHAR(8)   NULL,
  aider_timeout INT          NULL,
  source        VARCHAR(255) NULL,
  image         VARCHAR(255) NULL,
  initial       VARCHAR(255) NULL,
  rerun_of      VARCHAR(20)  NULL,
  batch_id      VARCHAR(24)  NULL,
  continue_of   VARCHAR(20)  NULL,
  edit_round    INT          NULL,
  temperature   NUMERIC(4,2) NULL,
  created_by    VARCHAR(255) NULL
);
CREATE INDEX IF NOT EXISTS idx_nch_runs_batch ON nch_runs (batch_id);

CREATE TABLE IF NOT EXISTS nch_batches (
  id            VARCHAR(24)  PRIMARY KEY,
  created_at    TIMESTAMPTZ  NOT NULL,
  task          TEXT         NOT NULL,
  target        VARCHAR(255) NOT NULL,
  mode          VARCHAR(8)   NOT NULL,
  max_iters     INT          NOT NULL,
  edit_format   VARCHAR(8)   NULL,
  aider_timeout INT          NULL,
  source        VARCHAR(255) NULL,
  dry_run       BOOLEAN      NOT NULL DEFAULT FALSE,
  models        JSONB        NOT NULL,
  repeats       INT          NOT NULL,
  cell_order    VARCHAR(16)  NOT NULL,
  cells         JSONB        NOT NULL,
  created_by    VARCHAR(255) NULL
);

-- 실행이 만든 파일 내용(단일 html·SPA 여러 파일·zip 등 바이너리 모두 원본 바이트 그대로)
CREATE TABLE IF NOT EXISTS nch_run_files (
  run_id        VARCHAR(20)  NOT NULL,
  rel_path      VARCHAR(500) NOT NULL,
  content       BYTEA        NOT NULL,
  size          INT          NOT NULL,
  updated_at    TIMESTAMPTZ  NOT NULL,
  PRIMARY KEY (run_id, rel_path)
);

CREATE TABLE IF NOT EXISTS nch_templates (
  id            VARCHAR(16)  PRIMARY KEY,
  name          VARCHAR(60)  NOT NULL,
  mode          VARCHAR(10)  NOT NULL,
  spa_framework VARCHAR(10)  NULL,
  multi_page    BOOLEAN      NOT NULL DEFAULT FALSE,
  task          TEXT         NOT NULL,
  created_by    VARCHAR(100) NOT NULL,
  created_at    TIMESTAMPTZ  NOT NULL,
  updated_at    TIMESTAMPTZ  NULL,
  use_count     INT          NOT NULL DEFAULT 0,
  last_used_at  TIMESTAMPTZ  NULL
);

-- 코드 어시스턴트 대화 사본(다른 PC 에서 보기) — 원본은 assist/<id>/chats/*.json
CREATE TABLE IF NOT EXISTS nch_assist_chats (
  project_id    VARCHAR(24)  NOT NULL,
  chat_id       VARCHAR(16)  NOT NULL,
  project_name  VARCHAR(200) NOT NULL,
  title         VARCHAR(200) NOT NULL,
  created_by    VARCHAR(100) NOT NULL,
  updated_at    VARCHAR(30)  NOT NULL,
  msg_count     INT          NOT NULL,
  device_id     VARCHAR(32)  NOT NULL,
  device_name   VARCHAR(100) NOT NULL,
  hash          CHAR(40)     NOT NULL,
  content       TEXT         NOT NULL,
  PRIMARY KEY (project_id, chat_id)
);
CREATE INDEX IF NOT EXISTS idx_nch_assist_chats_by ON nch_assist_chats (created_by, updated_at);
`;
